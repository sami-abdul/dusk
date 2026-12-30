import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { loadConfig, t3ProfileOnDisk } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { OnboardingStore } from '../onboarding/store.js';
import { AutomationService, NONE_NOTE, PICK_CARD_ID, PLAN_CARD_ID, WAITING_NOTE } from '../services/automation.js';
import { buildMaintenanceCandidates, listTidyingPlans, MaintenancePlanner, tidyingFault } from '../services/maintenance-plans.js';
import type { ProviderCatalogEntry } from '../services/provider-catalog.js';
import { parseProviderLimits, type T3ProviderLimits } from '../t3-host/provider-limits.js';
import type { AutomationTaskConfig, MaintenanceModelConfig, RuntimeConfig, SubscriptionStatus } from '../types.js';

let directory: string;
const file = (name: string) => path.join(directory, name);

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-plans-'));
  fs.writeFileSync(file('fixture.json'), JSON.stringify({ t3EnvironmentId: 'fixture' }));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('fixture.json'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

function config(): RuntimeConfig {
  return { ...loadConfig(), t3DataDir: directory, t3HistoryBin: file('missing-reader'), t3CliBin: file('missing-cli') };
}

function entry(id: string, driver: string, model: string): ProviderCatalogEntry {
  return {
    providerInstanceId: id, driver, displayName: id === 'claude-main' ? 'Claude' : 'Codex', shortBadge: id.slice(0, 2),
    accentColor: null, enabled: true, status: 'unknown', models: [{ id: model, label: model, options: [] }],
  };
}

function limits(id: string, usedPercent: number | null, extra: Partial<T3ProviderLimits> = {}): T3ProviderLimits {
  return {
    instanceId: id, driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated',
    limits: { windows: usedPercent === null ? [] : [{ kind: 'weekly', label: 'Week', usedPercent, resetsAt: null }], needsUsageAccess: false, unavailable: null },
    ...extra,
  };
}

function setup(t3: () => T3ProviderLimits[] | null, store = new Store(':memory:')) {
  const planner = new MaintenancePlanner({
    getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku'), entry('codex-main', 'codex', 'gpt-mini')] }),
    t3Limits: async () => t3(),
    listSubscriptions: () => [],
    problem: () => null,
    t3TtlMs: 0,
  });
  const automation = new AutomationService(store, config(), () => ({}) as never, planner);
  return { store, automation, planner };
}

describe('plans that may be billed by use', () => {
  const read = (driver: string, auth: object, windows: object[] = []) => parseProviderLimits({ providers: [{
    instanceId: 'codex-main', driver, status: 'ready', auth: { status: 'authenticated', ...auth }, usageLimits: { windows },
  }] })[0];
  const weekly = { kind: 'weekly', usedPercent: 15 };
  const candidate = (plan: T3ProviderLimits, subscriptions: SubscriptionStatus[] = []) => buildMaintenanceCandidates({
    providers: [entry(plan.instanceId, plan.driver, 'small')], t3: [plan], subscriptions, problem: () => null,
  }).candidates[0];
  const kit = [{ providerId: 'codex-main', fiveHourPct: 0 }] as SubscriptionStatus[];

  it.each([
    ['claudeAgent', ['Free', 'Pro', 'Max', 'Ultra'].map((tier) => 'Claude ' + tier + ' Subscription'),
      ['Claude Team Subscription', 'Claude Enterprise Subscription', 'Claude Other Subscription']],
    ['codex', ['Free', 'Go', 'Plus', 'Pro', 'Pro 100', 'Pro 200', 'Pro 500'].map((tier) => 'ChatGPT ' + tier + ' Subscription'),
      ['ChatGPT Business Subscription', 'ChatGPT Business Premium Subscription', 'ChatGPT Enterprise Subscription', 'ChatGPT Edu Subscription', 'ChatGPT Subscription']],
    ['antigravity', ['Google account'], ['Gemini Enterprise']],
  ] as const)('uses only clear %s labels or whole-plan windows, without keeping account details', (driver, fixed, unclear) => {
    for (const label of fixed) {
      const plan = read(driver, { label, type: 'subscription', email: 'dana@example.test' });
      expect(plan, label).toMatchObject({ fixedPrice: true, auth: 'authenticated' });
      expect(JSON.stringify(plan)).not.toMatch(/Subscription|Google account|subscription|dana/);
      expect(candidate(plan).fixedPrice).toBe(true);
    }
    for (const label of [...unclear, undefined]) {
      expect(read(driver, { label }).fixedPrice).toBeUndefined();
      expect(candidate(read(driver, { label })).fixedPrice).toBe(false);
      expect(candidate(read(driver, { label }, [weekly])).fixedPrice).toBe(true);
      expect(candidate(read(driver, { label }, [{ kind: 'session', usedPercent: 0 }])).fixedPrice).toBe(true);
      expect(candidate(read(driver, { label }), kit).fixedPrice).toBe(true);
      expect(candidate(read(driver, { label }, [{ ...weekly, modelIds: ['small'] }, { kind: 'monthly', usedPercent: 5 }])).fixedPrice).toBe(false);
    }
  });

  it.each([
    ['claudeAgent', { type: 'apiKey' }], ['claude', { type: 'bedrock' }], ['claudeAgent', { type: 'cloudProvider' }],
    ['claudeAgent', { type: 'customEndpoint', label: 'Claude Max Subscription' }],
    ['codex', { label: 'OpenAI API Key' }], ['codex', { label: 'Amazon Bedrock' }], ['codex', { label: 'Google Cloud Vertex AI' }],
    ['antigravity', { label: 'Gemini API key' }], ['antigravity', { label: 'Agent Platform' }],
  ] as const)('keeps %s %j manual even with usage readings', (driver, auth) => {
    const plan = read(driver, auth, [weekly]);
    expect(plan.fixedPrice).toBe(false);
    expect(candidate(plan, kit).fixedPrice).toBe(false);
    expect(JSON.stringify(plan)).not.toMatch(/apiKey|bedrock|cloudProvider|customEndpoint|API [Kk]ey|Bedrock|Vertex|Agent Platform/);
  });

  it.each([
    ['claudeAgent', 'Claude Max Subscription'], ['codex', 'ChatGPT Plus Subscription'], ['antigravity', 'Google account'],
  ])('never moves to a custom or unverified destination on %s, even with weekly limits', (driver, label) => {
    const custom = read(driver, { label, endpoint: 'https://studio.example.test' }, [weekly]);
    const unknown = read(driver, { label, endpointUnknown: true }, [weekly]);
    expect(candidate(custom, kit).fixedPrice).toBe(false);
    expect(candidate(unknown, kit)).not.toHaveProperty('fixedPrice');
    expect(JSON.stringify([custom, unknown])).not.toMatch(/studio\.example|endpoint|Subscription|Google account/);
  });

  it.each(['unauthenticated', 'unknown'])('leaves the price unknown when sign-in is %s', (status) => {
    expect(candidate(read('claudeAgent', { status }))).not.toHaveProperty('fixedPrice');
  });

  const cloud = read('codex', { label: 'Amazon Bedrock' });
  const full = limits('claude-main', 100);
  const pick = { provider: 'claude-main', model: 'small-haiku' };
  it.each([null, '2026-01-01T00:00:30Z'])('keeps the price when T3 goes offline and a window expires or has no reset time: %s', async (resetsAt) => {
    let now = Date.parse('2026-01-01T00:00:00Z');
    const business = read('codex', { label: 'ChatGPT Business Subscription' }, [{ ...weekly, resetsAt }]);
    let sent: T3ProviderLimits[] | null = [limits('claude-main', null, { auth: 'unauthenticated' }), business];
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: !!sent, providers: [entry('claude-main', 'claudeAgent', 'small-haiku'), entry('codex-main', 'codex', 'gpt-mini')] }),
      t3Sent: () => sent, now: () => now, listSubscriptions: () => [], problem: () => null,
    });
    const automation = new AutomationService(new Store(':memory:'), config(), () => ({}) as never, planner);
    automation.update(pick, { profile: t3ProfileOnDisk(config()) });
    expect((await automation.choosePlan()).provider).toBe('codex-main');
    sent = null;
    now += 61_000;
    expect((await planner.candidates()).candidates[1]).toMatchObject({ fixedPrice: true, quota: { headroomPct: null } });
    expect((await automation.choosePlan()).provider).toBe('codex-main');
  });

  it('keeps an existing move while T3 checks the sign-in again, unless it reports a reason to stop', () => {
    let sent = [full, limits('codex-main', 10)];
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => sent, listSubscriptions: () => [], problem: () => null,
    });
    const allowed = () => planner.stillCanStandIn('codex-main', 'gpt-mini');
    expect(allowed()).toBe(true);
    sent = [full, limits('codex-main', null, { status: 'warning', auth: 'unknown' })];
    expect(allowed()).toBe(true);
    sent = [full, limits('codex-main', null, { status: 'warning', installed: true, auth: 'unknown' })];
    expect(allowed()).toBe(true);
    for (const plan of [cloud, limits('codex-main', 100), limits('codex-main', null, { auth: 'unauthenticated' }),
      limits('codex-main', null, { auth: 'unknown', fixedPrice: false }), limits('codex-main', null, { auth: 'unknown', fixedPrice: null })]) {
      sent = [full, plan];
      expect(allowed()).toBe(false);
    }
    sent = [full];
    expect(allowed()).toBe(false);
  });

  it('runs only the rules with Amazon left and closes the card when a fixed-price plan can run', async () => {
    let other = cloud;
    const { automation, store } = setup(() => [full, other]);
    automation.update(pick, { profile: t3ProfileOnDisk(config()) });
    expect((await automation.choosePlan(true)).provider).toBe('');
    expect(store.getCardById(PLAN_CARD_ID)).toBeNull();
    expect((await automation.run('reconcile_cards')).run).toMatchObject({ status: 'ok', provider: null });
    expect(store.getCardById(PLAN_CARD_ID)).toMatchObject({
      title: 'Give tidying a plan', status: 'open', metadata: { alert: { fix: { text: 'See your plans', to: 'tidying-plan' } } },
      summary: expect.stringContaining(`Codex may be billed by use, so ${BRAND.name} waits for your pick`),
    });
    expect(store.getCardById(PLAN_CARD_ID)?.summary).toContain('Claude is out of room');
    other = read('codex', { label: 'ChatGPT Business Subscription' });
    expect((await automation.choosePlan()).provider).toBe('');
    other = read('codex', { label: 'ChatGPT Business Subscription' }, [weekly]);
    expect((await automation.choosePlan()).provider).toBe('codex-main');
    expect(store.getCardById(PLAN_CARD_ID)?.status).toBe('done');
  });

  it('offers and moves to the fixed-price plan even with little room', async () => {
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [
        entry('claude-main', 'claudeAgent', 'small-haiku'), entry('codex-main', 'codex', 'gpt-mini'),
        { ...entry('low', 'claudeAgent', 'small'), displayName: 'Studio' },
      ] }),
      t3Limits: async () => [full, cloud, limits('low', 99)], listSubscriptions: () => [], problem: () => null,
    });
    const store = new Store(':memory:');
    const automation = new AutomationService(store, config(), () => ({}) as never, planner);
    await automation.choosePlan();
    expect(store.getCardById(PICK_CARD_ID)?.body).toContain('Studio');
    const list = await listTidyingPlans(planner, { profile: () => 'A', inUse: () => null });
    expect(list.candidates.map((p) => p.providerInstanceId)).toEqual(['low', 'codex-main', 'claude-main']);
    automation.update(pick, { profile: t3ProfileOnDisk(config()) });
    expect((await automation.choosePlan()).provider).toBe('low');
  });

  it('uses a manual Amazon pick without a warning and moves only to a fixed-price plan if it fails', async () => {
    let other = cloud;
    let backup = limits('claude-main', null);
    const { automation, store } = setup(() => [backup, other]);
    automation.update({ provider: 'codex-main', model: 'gpt-mini' }, { profile: t3ProfileOnDisk(config()) });
    expect((await automation.choosePlan()).provider).toBe('codex-main');
    expect(automation.settings.providerNote).toBeNull();
    expect(store.getCardById(PLAN_CARD_ID)).toBeNull();
    other = { ...cloud, status: 'error' };
    expect((await automation.choosePlan()).provider).toBe('');
    backup = limits('claude-main', 90);
    expect((await automation.choosePlan()).provider).toBe('claude-main');
    expect(automation.settings.provider).toBe('codex-main');
  });

  it.each([
    [PICK_CARD_ID, [limits('claude-main', 10), cloud]],
    [PLAN_CARD_ID, [full, cloud]],
  ] as const)('closes %s after an explicit no, even while T3 checks another plan', async (id, available) => {
    fs.writeFileSync(file('environment-id'), 'fixture');
    let plans = [...available];
    const { automation, store } = setup(() => plans);
    await automation.choosePlan();
    expect(store.getCardById(id)?.status).toBe('open');
    automation.declinedPlan = () => true;
    plans = [full, limits('codex-main', null, { status: 'warning', auth: 'unknown' })];
    expect((await automation.run()).hold).toBe('pick');
    expect(store.getCardById(id)?.status).toBe('done');
    for (const next of [[full, cloud], [limits('claude-main', 10), cloud], [cloud]]) {
      plans = next;
      expect((await automation.choosePlan()).provider).toBe('');
      expect(automation.settings.suggestedPlan).toBeNull();
      expect(store.getCardById(PICK_CARD_ID)?.status).not.toBe('open');
      expect(store.getCardById(PLAN_CARD_ID)?.status).not.toBe('open');
    }
  });

  it('never suggests an automatic choice when only Amazon can run', async () => {
    const { automation, store } = setup(() => [full, cloud]);
    await automation.choosePlan();
    expect(automation.settings.suggestedPlan).toBeNull();
    expect(store.getCardById(PLAN_CARD_ID)?.summary).toContain('Codex may be billed by use');
  });

  it('asks for a first pick without suggesting a plan when T3 omits one and the other may charge by use', async () => {
    const { automation, planner, store } = setup(() => [cloud]);
    expect((await automation.choosePlan()).provider).toBe('');
    expect(automation.settings).toMatchObject({ suggestedPlan: null, providerNote: WAITING_NOTE });
    const card = store.getCardById(PICK_CARD_ID);
    expect(card).toMatchObject({ status: 'open', title: 'Pick a plan for tidying' });
    expect(card?.body).toContain('Settings shows your plans.');
    expect(card?.body).not.toContain('offers it first');
    expect(store.getCardById(PLAN_CARD_ID)).toBeNull();
    const { candidates } = await planner.candidates();
    expect(candidates[0]).not.toHaveProperty('fixedPrice');
    expect(candidates[1].fixedPrice).toBe(false);
  });

  it('requires a kit window to move to an unknown plan when T3 is not connected', async () => {
    const readings = [{ providerId: 'claude-main', sevenDayPct: 100 }] as SubscriptionStatus[];
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: false, providers: [entry('claude-main', 'claudeAgent', 'small-haiku'), entry('codex-main', 'codex', 'gpt-mini')] }),
      t3Connected: () => false, t3Limits: async () => null, listSubscriptions: () => readings, problem: () => null,
    });
    const store = new Store(':memory:');
    const automation = new AutomationService(store, config(), () => ({}) as never, planner);
    automation.update(pick, { profile: t3ProfileOnDisk(config()) });
    expect((await automation.choosePlan()).provider).toBe('');
    const card = store.getCardById(PLAN_CARD_ID);
    expect(card?.summary).toContain('Codex cannot be checked while T3 is not connected');
    expect(card?.body).not.toContain('may be billed by use');
    expect((await planner.candidates()).candidates[1]).not.toHaveProperty('fixedPrice');
    readings.push(...kit);
    expect((await automation.choosePlan()).provider).toBe('codex-main');
  });

  it('still uses a manual pick while T3 checks it at startup', async () => {
    const { automation, store } = setup(() => [
      limits('claude-main', null, { status: 'warning', auth: 'unknown' }), limits('codex-main', 2),
    ]);
    automation.update(pick, { profile: t3ProfileOnDisk(config()) });
    expect(await automation.choosePlan()).toMatchObject(pick);
    expect(await automation.planAtOnce(null)).toMatchObject({ plan: pick });
    expect((await automation.run('reconcile_cards')).hold).toBeNull();
    expect(store.getCardById(PLAN_CARD_ID)).toBeNull();
  });

  it('waits quietly while T3 checks the only alternative', async () => {
    fs.writeFileSync(file('environment-id'), 'fixture');
    const { automation, store } = setup(() => [full, limits('codex-main', null, { status: 'warning', auth: 'unknown' })]);
    automation.update(pick, { profile: t3ProfileOnDisk(config()) });
    expect((await automation.choosePlan()).provider).toBe('');
    expect(store.getCardById(PLAN_CARD_ID)).toBeNull();
    expect(automation.settings.providerNote).toBeNull();
    expect((await automation.run()).hold).toBe('room');
  });

  it('promises cover only for a fixed-price plan, in both Health and the maintenance agent', () => {
    const settings = { ...pick, enabled: true, intervalMinutes: 15, tasks: [{ enabled: true }] as AutomationTaskConfig[] };
    for (const [other, covered] of [[cloud, false], [read('codex', {}, [weekly]), true]] as const) {
      const t3 = [full, other];
      const deps = { getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => t3, t3Limits: async () => t3,
        listSubscriptions: () => [], problem: () => null };
      expect(new MaintenancePlanner(deps).hasFallback(pick.provider, [])).toBe(covered);
      expect(tidyingFault({ settings, t3, subscriptions: [], problem: () => null })?.covered).toBe(covered);
    }
  });
});

describe('tidying plan at run time', () => {
  it('offers the plan with the most room on upgrade, and saves only the operator\'s pick', async () => {
    const { automation, store } = setup(() => [limits('claude-main', 70), limits('codex-main', 20)]);
    expect(automation.settings).toMatchObject({ provider: '', providerNote: null });
    expect(await automation.choosePlan()).toEqual({ provider: '', model: '', effort: null });
    expect(automation.settings).toMatchObject({ provider: '', suggestedPlan: { provider: 'codex-main', model: 'gpt-mini' } });
    expect(automation.settings.providerNote).toBe(WAITING_NOTE);
    expect(store.getCardById(PICK_CARD_ID)?.body).toMatch(/Codex has the most room \(80% left\)/);
    // The operator's own pick clears the note.
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    expect(automation.settings.providerNote).toBeNull();
  });

  it('loads a plan an earlier build saved by itself as no plan', () => {
    const store = new Store(':memory:');
    store.setMeta('automation_settings', JSON.stringify({
      provider: 'codex-main', model: 'gpt-mini', providerNote: `${BRAND.name} picked Codex for tidying because it had the most room left (80%). Pick another plan here at any time.`,
    }));
    const automation = new AutomationService(store, config(), () => ({}) as never);
    expect(automation.settings).toMatchObject({ provider: '', model: '', providerNote: WAITING_NOTE });
    // The same plan after a failover and recovery cleared the note: still not the person's pick.
    store.setMeta('automation_settings', JSON.stringify({ provider: 'codex-main', model: 'gpt-mini', providerNote: null }));
    expect(new AutomationService(store, config(), () => ({}) as never).settings).toMatchObject({ provider: '' });
    // A plan the person picked loads as it is, after a restart too.
    new AutomationService(store, config(), () => ({}) as never).update({ provider: 'codex-main', model: 'gpt-mini' }, { profile: t3ProfileOnDisk(config()) });
    expect(new AutomationService(store, config(), () => ({}) as never).settings).toMatchObject({ provider: 'codex-main', model: 'gpt-mini' });
  });

  it('moves to another plan when the saved one runs out, and goes back when it has room', async () => {
    let claude = 100;
    const { automation } = setup(() => [limits('claude-main', claude), limits('codex-main', 50)]);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    expect(await automation.choosePlan()).toMatchObject({ provider: 'codex-main' });
    // The saved plan stays the operator's; only this run moves.
    expect(automation.settings.provider).toBe('claude-main');
    expect(automation.settings.providerNote).toMatch(/Claude is out of room, so tidying used Codex this time/);
    claude = 30;
    expect(await automation.choosePlan()).toMatchObject({ provider: 'claude-main' });
    expect(automation.settings.providerNote).toBeNull();
  });

  it('runs the fixed rules only and raises one Needs You card when no plan can serve', async () => {
    let state: T3ProviderLimits[] = [
      limits('claude-main', 100),
      limits('codex-main', 10, { auth: 'unauthenticated' }),
    ];
    const { automation, store } = setup(() => state);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    expect(await automation.choosePlan()).toEqual({ provider: '', model: '', effort: null });
    const card = store.getCardById(PLAN_CARD_ID);
    expect(card).toMatchObject({ status: 'open', title: 'Give tidying a plan' });
    expect(card?.summary).toMatch(/Codex is signed out in T3; Claude is out of room/);
    await automation.choosePlan();
    expect(store.listCards('open').filter((c) => c.id === PLAN_CARD_ID)).toHaveLength(1);
    const run = await automation.run('reconcile_cards');
    expect(run.run).toMatchObject({ status: 'ok', provider: null });

    state = [limits('claude-main', 40), limits('codex-main', 10)];
    await automation.choosePlan();
    expect(store.getCardById(PLAN_CARD_ID)).toMatchObject({ status: 'done', resolutionNote: 'recovered_automatically' });
  });

  it('raises that card again for the next outage, also when the person was done with the one before', async () => {
    let room = false;
    const { automation, store } = setup(() => [limits('claude-main', room ? 40 : 100), limits('codex-main', 100)]);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    await automation.choosePlan();
    store.updateCardStatus(PLAN_CARD_ID, 'done', { resolutionNote: 'marked_done_in_inbox' });
    await automation.choosePlan();
    expect(store.getCardById(PLAN_CARD_ID)?.status).toBe('done');
    for (room of [true, false]) await automation.choosePlan();
    expect(store.getCardById(PLAN_CARD_ID)?.status).toBe('open');
  });

  it('speaks of plans only, never of the rules that run without one', async () => {
    let state = [limits('claude-main', 70), limits('codex-main', 20)];
    const { automation, store } = setup(() => state);
    const card = (id: string) => {
      const { title, summary, body } = store.getCardById(id)!;
      return { title, summary, body };
    };
    await automation.choosePlan();
    const waiting = card(PICK_CARD_ID);
    expect(automation.settings.providerNote).toBe('Tidying waits for you to pick a plan. It sends nothing until you do.');
    expect(waiting.summary).toBe(automation.settings.providerNote);

    state = [limits('claude-main', 100), limits('codex-main', 10, { auth: 'unauthenticated' })];
    await automation.choosePlan();
    const none = card(PLAN_CARD_ID);
    expect(automation.settings.providerNote).toBe(`None of your plans can tidy right now. ${BRAND.name} shows a card in Needs You until one can.`);
    expect(none.summary).toBe('None of your plans can tidy right now: Codex is signed out in T3; Claude is out of room.');

    // What a run says that finds no picked plan when it is about to ask.
    const run = automation as unknown as { permit(basis: null, plan: typeof automation.settings, signal: AbortSignal): string | null };
    const refused = run.permit(null, automation.settings, new AbortController().signal);
    expect(refused).toBe('The plan was no longer picked, so nothing more was sent to a model.');
    expect(run.permit(null, automation.settings, AbortSignal.abort())).toBe('Tidying was stopped before it was done.');

    for (const text of [...Object.values(waiting), ...Object.values(none), automation.settings.providerNote, refused]) {
      expect(text).not.toMatch(/\brules? (?:still |only )?r[ua]n|fixed rules|subscription/i);
    }

    // With room again the card closes and the note goes, also for a plan that was picked before.
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    await automation.choosePlan();
    expect(automation.settings.providerNote).toBe(NONE_NOTE);
    state = [limits('claude-main', 40)];
    await automation.choosePlan();
    expect(automation.settings.providerNote).toBeNull();
    expect(store.getCardById(PLAN_CARD_ID)?.status).toBe('done');
  });

  it('gives the reason of every plan, also of the fifth', async () => {
    const names = ['One', 'Two', 'Three', 'Four', 'Five'];
    const store = new Store(':memory:');
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: names.map((name) => ({ ...entry(name, 'codex', 'gpt-mini'), displayName: name })) }),
      t3Limits: async () => names.map((name) => limits(name, 100)), listSubscriptions: () => [], problem: () => null, t3TtlMs: 0,
    });
    await new AutomationService(store, config(), () => ({}) as never, planner).choosePlan();
    for (const name of names) expect(store.getCardById(PLAN_CARD_ID)?.summary).toContain(`${name} is out of room`);
  });

  it('puts what an earlier version stored into today\'s words, and leaves a closed card closed', async () => {
    const plans = () => [limits('claude-main', 100), limits('codex-main', 10, { auth: 'unauthenticated' })];
    const { automation, store } = setup(plans);
    await automation.choosePlan();
    // As the earlier version left them: both cards, the note, a run and what the task says of its last one.
    const title = 'Give tidying a subscription';
    const none = 'No T3 subscription can run background tidying: Codex is signed out in T3; Claude is out of room. The fixed rules still run.';
    store.rewordCard(PLAN_CARD_ID, (text) => (text === 'Give tidying a plan' ? title : text.includes('\n')
      ? `${none}\n\nSign in to a subscription in T3 or wait for its room to come back. Settings shows the plan ${BRAND.name} uses.` : none));
    expect(store.getCardById(PLAN_CARD_ID)).toMatchObject({ title, summary: none, items: [{ ask: title }] });
    store.updateCardStatus(PLAN_CARD_ID, 'done', { resolutionNote: 'marked_done_in_inbox' });
    const waits = 'Tidying waits for you to pick a T3 plan. Until you do, only the fixed rules run and nothing is sent to a model.';
    const waitsSince = 'Tidying waits for you to pick a plan. Nothing is sent to a model until you do.';
    store.upsertCard({ ...store.getCardById(PLAN_CARD_ID)!, id: PICK_CARD_ID, fingerprint: PICK_CARD_ID, status: 'open', title: 'Pick a plan for tidying', summary: waits, body: `${waitsSince}\n\nOpen Settings.` });
    const ran = 'Closed 2 superseded or resolved cards. No plan is picked for this T3 profile, so only the fixed rules ran.';
    const saved = JSON.parse(store.getMeta('automation_settings')!);
    store.setMeta('automation_settings', JSON.stringify({
      ...saved, tasks: saved.tasks.map((task: object) => ({ ...task, lastSummary: ran })),
      recentRuns: [
        { taskId: 'reconcile_cards', taskLabel: 'Reconcile open cards', summary: ran },
        { taskId: 'reconcile_cards', taskLabel: 'Reconcile open cards', summary: null },
        { taskId: 'reconcile_cards', taskLabel: 'Reconcile open cards', summary: 'Closed 1 superseded or resolved cards.' },
        { taskId: 'reconcile_comms', taskLabel: 'Reconcile comms waiting list', summary: 'Cleared 0 conversations from the reply queue.' },
        { taskId: 'triage_degraded_health', taskLabel: 'Triage degraded health checks', summary: 'Filed 0 urgent alerts. Resolved 0 recovered alerts.' },
        { taskId: 'triage_degraded_health', taskLabel: 'Triage degraded health checks', summary: 'Filed 1 urgent alerts. Resolved 2 recovered alerts.' },
        { taskId: 'summarize_comms', taskLabel: 'Summarize who waits', summary: 'Wrote 1 summary of who waits.' },
        { taskId: 'reconcile_cards', taskLabel: 'Reconcile open cards', summary: 'Reconcile open cards is already running.' },
        { taskId: 'summarize_comms', taskLabel: 'Summarize who waits', summary: 'Summarize who waits failed.' },
        // Two that stopped early, so that nothing was found says nothing.
        { taskId: 'reconcile_cards', taskLabel: 'Reconcile open cards', summary: 'Closed 0 superseded or resolved cards.', error: 'The automation provider failed or timed out.' },
        { taskId: 'reconcile_comms', taskLabel: 'Reconcile comms waiting list', summary: 'Cleared 0 conversations from the reply queue. No plan is picked for this T3 profile, so only the fixed rules ran.' },
      ],
      providerNote: `No T3 subscription can tidy right now, so only the fixed rules run. ${BRAND.name} shows a card in Needs You until a plan can.`,
    }));

    const next = setup(plans, store).automation;
    const { providerNote, recentRuns, tasks } = next.settings;
    expect(providerNote).toBe(NONE_NOTE);
    const today = 'Cleared 2 old asks. The plan was no longer picked, so nothing more was sent to a model.';
    expect(recentRuns.map(({ taskLabel, summary }) => [taskLabel, summary])).toEqual([
      ['Clear old asks', today],
      ['Clear old asks', null],
      ['Clear old asks', 'Cleared 1 old ask.'],
      ['Clear answered conversations', 'No answered conversations to clear.'],
      ['Watch tools and sign-ins', 'Nothing new with your tools and sign-ins.'],
      ['Watch tools and sign-ins', 'Added 1 card about your tools and sign-ins. Closed 2 cards about what works again.'],
      ['Summarize who waits', 'Wrote 1 summary of who waits.'],
      ['Clear old asks', '“Clear old asks” is running already.'],
      ['Summarize who waits', '“Summarize who waits” did not finish.'],
      ['Clear old asks', null],
      ['Clear answered conversations', 'The plan was no longer picked, so nothing more was sent to a model.'],
    ]);
    expect(tasks[0].lastSummary).toBe(today);
    expect(store.getCardById(PICK_CARD_ID)).toMatchObject({ status: 'open', summary: WAITING_NOTE, body: `${WAITING_NOTE}\n\nOpen Settings.` });
    const closed = store.getCardById(PLAN_CARD_ID)!;
    expect(closed).toMatchObject({
      status: 'done', title: 'Give tidying a plan', items: [{ ask: 'Give tidying a plan' }],
      summary: 'None of your plans can tidy right now: Codex is signed out in T3; Claude is out of room.',
    });
    // The words are the ones a pass writes, so the next one asks nothing new.
    await next.choosePlan();
    expect(store.getCardById(PLAN_CARD_ID)).toMatchObject({ status: 'done', body: closed.body });
    expect(next.settings.providerNote).toBe(NONE_NOTE);
    // The same card from a day when T3 had no plan at all.
    store.rewordCard(PLAN_CARD_ID, () => 'No T3 subscription on this machine can run background tidying. The fixed rules still run.');
    setup(plans, store);
    expect(store.getCardById(PLAN_CARD_ID)?.summary).toBe('None of your plans can tidy right now.');
  });

  it('says of the summaries what they wait for, and keeps no record of a run that could do nothing', async () => {
    let state = [limits('claude-main', 40), limits('codex-main', 100)];
    const { automation } = setup(() => state);
    const summaries = () => automation.settings.tasks.find(({ id }) => id === 'summarize_comms')!;
    const ids = (records: readonly { taskId: string }[]) => records.map(({ taskId }) => taskId);
    const others = ['reconcile_cards', 'reconcile_comms', 'triage_degraded_health'];
    const doesNothing = async (waitsFor: string) => {
      expect(summaries()).toMatchObject({ waitsFor, lastStatus: 'idle', lastRunAt: null, lastSummary: null });
      const all = await automation.run();
      expect(ids(all.runs)).toEqual(others);
      expect(all.summary).not.toContain('summaries');
      // As an older window asks, whose row still has the button.
      expect(await automation.run('summarize_comms')).toMatchObject({ ok: true, summary: waitsFor, run: { status: 'skipped', summary: waitsFor } });
      expect(ids(automation.settings.recentRuns)).not.toContain('summarize_comms');
      for (const { waitsFor: none, id } of automation.settings.tasks) if (id !== 'summarize_comms') expect(none).toBeUndefined();
    };
    // No T3 has written anything into this folder yet.
    await doesNothing('This starts once T3 runs on this computer and you pick one of its plans.');
    fs.writeFileSync(file('environment-id'), 'fixture');
    await doesNothing('Pick a plan to get summaries.');
    // With nothing else to do either, that is what a run says.
    automation.update({ tasks: Object.fromEntries(others.map((id) => [id, false])) });
    expect(await automation.run()).toMatchObject({ ok: true, runs: [], summary: 'Pick a plan to get summaries.' });
    automation.update({ tasks: Object.fromEntries(others.map((id) => [id, true])) });

    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    automation.update({ enabled: false });
    await doesNothing('Turn tidying on to get summaries.');
    automation.update({ enabled: true });
    state = [limits('claude-main', 100), limits('codex-main', 100)];
    await automation.choosePlan();
    await doesNothing('None of your plans can write summaries right now.');

    // The next run finds that a plan has room again.
    state = [limits('claude-main', 40)];
    expect(ids((await automation.run()).runs)).toEqual([...others, 'summarize_comms']);
    expect(summaries()).toMatchObject({ lastStatus: 'ok', lastRunAt: expect.any(String) });
    expect(summaries().waitsFor).toBeUndefined();
    expect(automation.settings.recentRuns[0].taskId).toBe('summarize_comms');
  });

  it('forgets what an earlier version kept of summaries that had only waited', () => {
    const { store } = setup(() => null);
    const saved = JSON.parse(store.getMeta('automation_settings')!);
    const ran = { lastRunAt: '2026-12-23T08:00:00.000Z', lastStatus: 'ok', lastDurationMs: 3 };
    for (const waited of ['Pick a plan to get summaries.', 'Tidying is off, so no summary was written.']) {
      store.setMeta('automation_settings', JSON.stringify({
        ...saved, tasks: saved.tasks.map((task: { id: string }) =>
          ({ ...task, ...ran, enabled: false, lastSummary: task.id === 'summarize_comms' ? waited : 'No old asks to clear.' })),
        recentRuns: [{ id: 'waited', taskId: 'summarize_comms', summary: waited }, { id: 'ran', taskId: 'reconcile_cards', summary: 'No old asks to clear.' }],
      }));
      const { tasks, recentRuns } = setup(() => null, store).automation.settings;
      expect(tasks.at(-1)).toMatchObject({ id: 'summarize_comms', enabled: false, lastStatus: 'idle', lastRunAt: null, lastSummary: null, lastDurationMs: null });
      expect(tasks[0]).toMatchObject({ ...ran, lastSummary: 'No old asks to clear.' });
      expect(recentRuns.map(({ id }) => id)).toEqual(['ran']);
    }
  });

  it('says in today\'s words why an earlier version\'s run failed, and passes over what is no run', () => {
    const { store } = setup(() => null);
    const said = [
      ['The automation provider failed or timed out.', 'The plan gave no answer in time, or its program stopped with an error.'],
      ['The model returned an invalid structured response.', 'The answer of the plan could not be read.'],
      ['The selected automation provider is unavailable or unsupported.', 'Tidying could not start this plan. Check it in T3, or pick another plan.'],
      ['Automation was interrupted.', 'Tidying was stopped before it was done.'],
      ['The task could not finish.', 'It stopped with an error. The next run tries again.'],
      ['This Codex uses a model provider or address that tidying cannot use. Pick another subscription.',
        'This Codex uses a model provider or address that tidying cannot use. Pick another plan.'],
    ];
    const saved = JSON.parse(store.getMeta('automation_settings')!);
    store.setMeta('automation_settings', JSON.stringify({
      ...saved, tasks: saved.tasks.map((task: object, i: number) => ({ ...task, lastSummary: 7, lastError: said[i][0] })),
      recentRuns: [null, 'a run', ...said.map(([error], i) => ({ id: String(i), summary: 7, error })),
        { id: 'stopped', summary: 'No tidying needed. Tidying was interrupted.' }],
      providerNote: 'Tidying waits for you to pick a plan. Until then only the fixed rules run, and nothing is sent to a model.',
    }));

    const { tasks, recentRuns, providerNote } = setup(() => null, store).automation.settings;
    expect(providerNote).toBe(WAITING_NOTE);
    const now = said.map(([, words]) => [null, words]);
    expect(recentRuns.map((run) => [run.summary, run.error])).toEqual([...now, ['No tidying needed. Tidying was stopped before it was done.', null]]);
    expect(tasks.map((task) => [task.lastSummary, task.lastError])).toEqual(now.slice(0, tasks.length));
  });

  it('lets go of the note that no plan can serve, also one written while the product had another name', async () => {
    const plans = () => [limits('claude-main', 40)];
    const { automation, store } = setup(plans);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    store.setMeta('automation_settings', JSON.stringify({
      ...JSON.parse(store.getMeta('automation_settings')!),
      providerNote: 'No T3 subscription can tidy right now, so only the fixed rules run. Oldname shows a card in Needs You until a plan can.',
    }));

    const next = setup(plans, store).automation;
    expect(next.settings.providerNote).toBe('None of your plans can tidy right now. Oldname shows a card in Needs You until one can.');
    await next.choosePlan();
    expect(next.settings.providerNote).toBeNull();
  });

  it('keeps a plan the operator picks while T3 is still answering', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const store = new Store(':memory:');
    const planner = new MaintenancePlanner({
      getCatalog: async () => {
        await gate;
        return { live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku'), entry('codex-main', 'codex', 'gpt-mini')] };
      },
      t3Limits: async () => [limits('claude-main', 70), limits('codex-main', 20)],
      listSubscriptions: () => [],
      problem: () => null,
      t3TtlMs: 0,
    });
    const automation = new AutomationService(store, config(), () => ({}) as never, planner);
    const pending = automation.choosePlan();
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    release();
    expect(await pending).toMatchObject({ provider: 'claude-main' });
    expect(automation.settings).toMatchObject({ provider: 'claude-main', model: 'small-haiku', providerNote: null });
  });

  it('still offers a known fixed price when it cannot see the numbers', async () => {
    const { automation, store } = setup(() => [limits('claude-main', null, { fixedPrice: true })]);
    expect((await automation.choosePlan()).provider).toBe('');
    expect(automation.settings.providerNote).toBe(WAITING_NOTE);
    expect(store.getCardById(PICK_CARD_ID)?.body).toMatch(/Claude is signed in and ready/);
    expect(store.getCardById(PLAN_CARD_ID)).toBeNull();
  });
});

describe('the list of plans setup and Settings show', () => {
  it('puts the best plan first, names the one in use and picks none', async () => {
    const { automation, planner } = setup(() => [limits('claude-main', 70), limits('codex-main', 20)]);
    const list = () => listTidyingPlans(planner, { profile: () => t3ProfileOnDisk(config()), inUse: () => automation.planInUse() });
    const before = await list();
    expect(before.candidates.map((c) => c.providerInstanceId)).toEqual(['codex-main', 'claude-main']);
    expect(before).toMatchObject({ inUse: null, notes: [], profile: t3ProfileOnDisk(config()) });
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    expect((await list()).inUse).toEqual({ providerInstanceId: 'claude-main', model: 'small-haiku', effort: null });
  });

  it('is empty without T3 on this computer, says so, and asks nobody', async () => {
    let without = true;
    const getCatalog = vi.fn(async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }));
    const planner = new MaintenancePlanner({
      getCatalog, t3Limits: async () => [limits('claude-main', 40)], listSubscriptions: () => [], problem: () => null, withoutT3: () => without, t3TtlMs: 0,
    });
    const list = () => listTidyingPlans(planner, { profile: () => 'local', inUse: () => null }, { fresh: true });
    expect(await list()).toEqual({ candidates: [], leftOut: [], inUse: null, profile: 'local', notes: [], noT3: true });
    expect(await planner.plans({ fresh: true })).toEqual({ plans: [], live: false });
    expect(getCatalog).not.toHaveBeenCalled();
    // T3 turns up, and the next look finds its plans.
    without = false;
    const found = await list();
    expect(found.candidates.map((c) => c.providerInstanceId)).toEqual(['claude-main']);
    expect(found).not.toHaveProperty('noT3');
    expect((await planner.plans({ fresh: true })).live).toBe(true);
  });

  it('asks the programs of the plans that are on before it judges them, and goes on when that fails', async () => {
    const looked: [ids: string[], fresh: boolean][] = [];
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [
        ...['claude-main', 'codex-main', 'resting', 'off'].map((id) => ({ ...entry(id, 'codex', 'gpt-mini'), enabled: id !== 'off' })),
        { ...entry('missing', 'codex', 'gpt-mini'), unused: true },
      ] }),
      t3Limits: async () => [limits('claude-main', 40), limits('codex-main', 20), limits('resting', 10, { enabled: false })],
      listSubscriptions: () => [],
      problem: (id) => (id === 'codex-main' && looked.length ? { reason: 'Its program is too old.', advice: null } : null),
      look: async (...asked) => {
        await Promise.resolve();
        looked.push(asked);
        throw new Error('made-up');
      },
    });
    const { candidates, leftOut } = await planner.candidates();
    await planner.candidates({ fresh: true });
    expect([candidates.map((c) => c.providerInstanceId), leftOut.map((p) => [p.providerInstanceId, p.reason])]).toEqual([
      ['claude-main'], [['codex-main', 'Its program is too old.']]]);
    expect(looked).toEqual([[['claude-main', 'codex-main'], false], [['claude-main', 'codex-main'], true]]);
  });

  it('asks T3 again when told to, though its last answer is seconds old', async () => {
    let now = 0;
    let signedIn = false;
    const catalogReads: boolean[] = [];
    const planner = new MaintenancePlanner({
      getCatalog: async (fresh) => { catalogReads.push(fresh); return { live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }; },
      t3Limits: async () => [limits('claude-main', 30, signedIn ? {} : { auth: 'unauthenticated' })],
      listSubscriptions: () => [], problem: () => null, now: () => now,
    });
    const note = async (fresh: boolean) => (await planner.candidates({ fresh })).candidates[0].quota.note;
    expect(await note(false)).toBe('Signed out in T3');
    signedIn = true;
    now = 5_000;
    expect(await note(false)).toBe('Signed out in T3');
    expect(await note(true)).toBeNull();
    expect(catalogReads).toEqual([false, false, true]);
    // The new answer is the one reused from then on.
    expect(await note(false)).toBeNull();
  });

  it('keeps the last answer when T3 does not answer a new read', async () => {
    let answers = true;
    let now = 0;
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }),
      t3Limits: async () => answers ? [limits('claude-main', 30)] : null,
      listSubscriptions: () => [], problem: () => null, now: () => now,
    });
    const room = async () => (await planner.candidates({ fresh: true })).candidates[0].quota.headroomPct;
    expect(await room()).toBe(70);
    answers = false;
    now = 10_000;
    expect(await room()).toBe(70);
    // An answer over a minute old says nothing about now.
    now = 90_000;
    expect(await room()).toBeNull();
  });
});

const TEN = Date.parse('2026-12-20T10:00:00.000Z');
/** What T3 says of one plan at that time: how much of each of its limits is used, all of them until the 24th. */
const saidOf = (driver: string, used: Record<string, number>, instanceId = 'plan') => parseProviderLimits({ providers: [{
  instanceId, driver, enabled: true, installed: true, status: 'ready',
  auth: { status: 'authenticated', label: driver === 'antigravity' ? 'Google account' : undefined },
  usageLimits: { windows: Object.entries(used).map(([id, usedPercent]) => ({ id, kind: 'weekly', label: id, usedPercent, resetsAt: '2026-12-24T09:00:00.000Z' })) },
}] });

/** The card of that plan: its models in T3's order, with `*` behind the one T3 marks as its default. */
function planOf(driver: string, models: string[], used: Record<string, number> = {}, inUse: MaintenanceModelConfig | null = null) {
  const t3 = saidOf(driver, used);
  const options = [{ id: 'effort', label: 'Effort', defaultValue: 'high', values: ['low', 'medium', 'high'].map((value) => ({ value, label: value })) }];
  const providers = [{ ...entry('plan', driver, ''), models: models.map((name) => {
    const id = name.replace('*', '');
    return { id, label: id, options, ...(id === name ? {} : { isDefault: true as const }) };
  }) }];
  return buildMaintenanceCandidates({ providers, t3, subscriptions: [], problem: () => null, inUse, now: TEN }).candidates[0];
}
const CLAUDE = ['claude-fable-5-2', 'claude-opus-5-6*', 'claude-sonnet-5-6', 'claude-haiku-5-5'];

describe('the model a plan starts with', () => {
  it.each<[string, string, string[], string]>([
    ['Opus 5.6 on Claude', 'claudeAgent', CLAUDE, 'claude-opus-5-6'],
    ['GPT-6.3-Astra on Codex, though T3 marks another', 'codex', ['gpt-6.2-sol*', 'gpt-6.3-astra'], 'gpt-6.3-astra'],
    ['Gemini 4 Neon on Antigravity, though T3 marks another', 'antigravity', ['gemini-4-carbon*', 'gemini-4-neon', 'claude-opus-5-5'], 'gemini-4-neon'],
    ['a newer Neon without it, not a smaller kind', 'antigravity', ['gemini-4-carbon*', 'gemini-4.6-neon-lite', 'gemini-4.5-neon'], 'gemini-4.5-neon'],
    ['that very model, though a newer one of the family is there', 'claudeAgent', ['claude-opus-6-0*', 'claude-opus-5-6'], 'claude-opus-5-6'],
    ['the newest of the family without it', 'codex', ['gpt-6.2-sol*', 'gpt-6.2-astra', 'gpt-6.10-astra', 'gpt-6.9-astra'], 'gpt-6.10-astra'],
    ['the family itself, not a newer kind of it', 'codex', ['gpt-6.4-astra-mini', 'gpt-6.2-astra', 'gpt-6.2-astra-mini', 'gpt-6.1-astra'], 'gpt-6.2-astra'],
    ['the newest by its version, not by the date in a name', 'claudeAgent', ['claude-opus-4-20250514', 'claude-opus-4-5', 'claude-3-opus-20240229'], 'claude-opus-4-5'],
    ['the newest also when its name has a date', 'codex', ['gpt-6.2-astra', 'gpt-6.4-astra-2026-11-01', 'gpt-6.4-astra-mini'], 'gpt-6.4-astra-2026-11-01'],
    ['one with a version, not a short name the person added', 'claudeAgent', ['opus', 'opus[1m]', 'claude-opus-5-5[1m]', 'claude-opus-5-5'], 'claude-opus-5-5'],
    ['the default of the plan without the family', 'codex', ['gpt-6-luna', 'gpt-6.2-sol*'], 'gpt-6.2-sol'],
    ['the first one listed where T3 marks none', 'claudeAgent', ['claude-sonnet-5-6', 'claude-haiku-5-5'], 'claude-sonnet-5-6'],
  ])('is %s', (_, driver, models, first) => {
    expect(planOf(driver, models)).toMatchObject({ recommendedModel: first, recommendedEffort: 'medium' });
  });

  it('is the next one T3 lists while it has no room of its own, and the first again when none has any', () => {
    expect(planOf('claudeAgent', CLAUDE, { seven_day: 45, seven_day_opus: 100 })).toMatchObject({
      recommendedModel: 'claude-sonnet-5-6', quota: { headroomPct: 55, healthy: true },
    });
    expect(planOf('claudeAgent', CLAUDE, { seven_day: 45, seven_day_opus: 100, seven_day_sonnet: 100, seven_day_haiku: 100 }).recommendedModel).toBe('claude-fable-5-2');
    const full = planOf('claudeAgent', CLAUDE, { seven_day: 100, seven_day_opus: 100 });
    expect(full).toMatchObject({ recommendedModel: 'claude-opus-5-6', quota: { headroomPct: 0, exhausted: true, healthy: false } });
    expect(full.quota.oneModel).toBeUndefined();
  });
});

describe('the room of the model tidying would run', () => {
  const picked = (model: string): MaintenanceModelConfig => ({ providerInstanceId: 'plan', model, effort: 'high' });
  const own = (plan: ReturnType<typeof planOf>) => Object.fromEntries(plan.models.map((m) => [m.id, m.quota?.headroomPct ?? null]));

  it('leaves out the full week of another model, which only that model says of itself', () => {
    const plan = planOf('claudeAgent', CLAUDE, { five_hour: 12, seven_day: 45, seven_day_fable: 100 });
    expect(plan).toMatchObject({ status: 'ok', quota: { headroomPct: 55, exhausted: false, healthy: true, resetsAt: null } });
    expect(own(plan)).toEqual({ 'claude-fable-5-2': 0, 'claude-opus-5-6': null, 'claude-sonnet-5-6': null, 'claude-haiku-5-5': null });
    expect(plan.models[0].quota).toMatchObject({ exhausted: true, healthy: false, oneModel: true, resetsAt: '2026-12-24T09:00:00.000Z' });
  });

  it('counts the week of the model that was picked, and gives the others theirs', () => {
    const plan = planOf('claudeAgent', CLAUDE, { seven_day: 45, seven_day_fable: 100 }, picked('claude-fable-5-2'));
    expect(plan).toMatchObject({ status: 'limited', recommendedModel: 'claude-opus-5-6', quota: { headroomPct: 0, healthy: false, oneModel: true } });
    expect(own(plan)).toEqual({ 'claude-fable-5-2': null, 'claude-opus-5-6': 55, 'claude-sonnet-5-6': 55, 'claude-haiku-5-5': 55 });
    // A model the plan has no more is not what would run.
    expect(planOf('claudeAgent', CLAUDE, { seven_day: 45 }, picked('claude-opus-4-1')).quota).toMatchObject({ headroomPct: 55 });
    // Less room, but some, is no reason to call it full.
    expect(planOf('claudeAgent', CLAUDE, { seven_day: 45, seven_day_opus: 80 }, picked('claude-opus-5-6')).quota).toEqual(
      planOf('claudeAgent', CLAUDE, { seven_day: 45, seven_day_opus: 80 }).quota);
    expect(planOf('claudeAgent', CLAUDE, { seven_day: 45, seven_day_opus: 80 }).quota).toMatchObject({ headroomPct: 20, exhausted: false, healthy: true });
  });

  it('is that of the whole plan once that is full, for every model', () => {
    const plan = planOf('claudeAgent', CLAUDE, { five_hour: 100, seven_day: 45, seven_day_fable: 100 }, picked('claude-fable-5-2'));
    expect(plan.quota).toMatchObject({ headroomPct: 0, exhausted: true });
    expect(plan.quota.oneModel).toBeUndefined();
    expect(own(plan)).toEqual({ 'claude-fable-5-2': null, 'claude-opus-5-6': null, 'claude-sonnet-5-6': null, 'claude-haiku-5-5': null });
  });

  it('is that of its kind on Antigravity, which counts its Gemini models apart from the others', () => {
    const models = ['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-5'];
    const plan = planOf('antigravity', models, { 'gemini-5h': 10, 'gemini-weekly': 40, '3p-weekly': 100 });
    expect(plan).toMatchObject({ recommendedModel: 'gemini-4-neon', quota: { headroomPct: 60, healthy: true } });
    expect(own(plan)).toEqual({ 'gemini-4-neon': null, 'gemini-4-carbon': null, 'claude-opus-5-5': 0 });
    expect(plan.models[2].quota).toMatchObject({ exhausted: true, healthy: false, oneModel: true });
    // The other way round it starts with the first one that has room, and says so of a pick that has none.
    const other = { 'gemini-weekly': 100, '3p-weekly': 20 };
    expect(planOf('antigravity', models, other)).toMatchObject({ recommendedModel: 'claude-opus-5-5', quota: { headroomPct: 80, healthy: true } });
    expect(planOf('antigravity', models, other, picked('gemini-4-neon')).quota).toMatchObject({ exhausted: true, oneModel: true });
    // Nothing is known of a kind that T3 gave no numbers for, and a plan that is full as a whole says nothing of one model.
    expect(planOf('antigravity', models, { '3p-weekly': 100 }).quota).toMatchObject({ headroomPct: null, healthy: true });
    const full: Record<string, number>[] = [{ 'gemini-weekly': 100, '3p-weekly': 100 }, { 'gemini-weekly': 20, weekly: 100 }];
    for (const used of full) {
      const { quota } = planOf('antigravity', models, used);
      expect([quota.exhausted, quota.oneModel]).toEqual([true, undefined]);
    }
  });

  it('leaves out a used-up limit on spending beside the plan', () => {
    expect(planOf('claudeAgent', CLAUDE, { five_hour: 12, seven_day: 45, monthly_spend: 100 }).quota).toMatchObject({ headroomPct: 55, healthy: true });
    expect(planOf('codex', ['gpt-6.3-astra'], { primary: 30, secondary: 38, individual: 100 }).quota).toMatchObject({ headroomPct: 62, healthy: true });
  });

  it('decides where a run goes, and says that only the picked model is full', async () => {
    let [fable, opus] = [100, 0];
    const said = (): T3ProviderLimits[] => parseProviderLimits({ providers: [
      { instanceId: 'claude-main', driver: 'claudeAgent', enabled: true, status: 'ready', auth: { status: 'authenticated' }, usageLimits: { windows: [
        { id: 'seven_day', kind: 'weekly', label: 'Weekly', usedPercent: 20 }, { id: 'seven_day_fable', kind: 'weekly', label: 'Fable', usedPercent: fable },
        { id: 'seven_day_opus', kind: 'weekly', label: 'Opus', usedPercent: opus }] } },
      { instanceId: 'codex-main', driver: 'codex', enabled: true, status: 'ready', auth: { status: codexAuth, label: 'ChatGPT Plus Subscription' }, usageLimits: { windows: [] } },
    ] });
    let codexAuth = 'authenticated';
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [
        { ...entry('claude-main', 'claudeAgent', ''), models: ['claude-fable-5-2', 'claude-opus-5-6'].map((id) => ({ id, label: id, options: [] })) },
        entry('codex-main', 'codex', 'gpt-6.3-astra')] }),
      t3Limits: async () => said(), listSubscriptions: () => [], problem: () => null, t3TtlMs: 0,
    });
    const store = new Store(':memory:');
    const automation = new AutomationService(store, config(), () => ({}) as never, planner);
    automation.update({ provider: 'claude-main', model: 'claude-fable-5-2' }, { profile: t3ProfileOnDisk(config()) });
    expect(await automation.choosePlan()).toMatchObject({ provider: 'codex-main' });
    expect(automation.settings.providerNote).toMatch(/^Claude is out of room for the model you picked, so tidying used Codex this time\./);
    codexAuth = 'unauthenticated';
    expect(await automation.choosePlan()).toMatchObject({ provider: '' });
    expect(store.getCardById(PLAN_CARD_ID)?.summary).toContain('Claude is out of room for the model you picked');
    expect(store.getCardById(PLAN_CARD_ID)).toMatchObject({
      body: expect.stringMatching(/Another model of Claude has room\.$/),
      metadata: { alert: { fix: { text: 'Pick another model', to: 'tidying-plan' } } },
    });
    // Nobody picked a model on a plan that tidying does not run on.
    automation.update({ provider: 'codex-main', model: 'gpt-6.3-astra' }, { profile: t3ProfileOnDisk(config()) });
    opus = 100;
    expect(await automation.choosePlan()).toMatchObject({ provider: '' });
    expect(store.getCardById(PLAN_CARD_ID)?.summary).toContain('Claude is out of room; Codex is signed out in T3.');
    expect(store.getCardById(PLAN_CARD_ID)?.body).toContain('Fix one of them in T3, or wait until one has room again.');
    expect(store.getCardById(PLAN_CARD_ID)?.metadata.alert).toMatchObject({ fix: { text: 'See your plans' } });
    opus = 0;
    // The full week of a model that is not picked stops nothing, and the pick closes the card at once.
    automation.update({ provider: 'claude-main', model: 'claude-opus-5-6' }, { profile: t3ProfileOnDisk(config()) });
    expect(store.getCardById(PLAN_CARD_ID)?.status).toBe('done');
    expect(await automation.choosePlan()).toMatchObject({ provider: 'claude-main', model: 'claude-opus-5-6' });
    fable = 0;
    automation.update({ provider: 'claude-main', model: 'claude-fable-5-2' }, { profile: t3ProfileOnDisk(config()) });
    expect(await automation.choosePlan()).toMatchObject({ provider: 'claude-main', model: 'claude-fable-5-2' });
  });
});

describe('the plans Health shows', () => {
  it('lists every plan that is on in T3, in its order, with those tidying cannot run on', async () => {
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [
        entry('cursor-main', 'cursor', 'any'), entry('claude-main', 'claudeAgent', 'small-haiku'),
        { ...entry('codex-main', 'codex', 'gpt-mini'), unused: true }, entry('off-main', 'codex', 'gpt-mini'),
      ] }),
      t3Limits: async () => [
        limits('cursor-main', null, { driver: 'cursor' }), limits('claude-main', 70), limits('codex-main', 5),
        limits('off-main', 5, { enabled: false }),
      ],
      listSubscriptions: () => [], problem: () => null,
    });
    const { plans, live } = await planner.plans();
    expect(live).toBe(true);
    expect(plans.map((plan) => [plan.providerInstanceId, plan.quota.headroomPct, plan.quota.healthy])).toEqual([
      ['cursor-main', null, true], ['claude-main', 30, true],
    ]);
    // Only what the page shows: no list of models, and nothing about tidying.
    expect(Object.keys(plans[0]).sort()).toEqual(['accentColor', 'displayName', 'driver', 'providerInstanceId', 'quota', 'shortBadge']);
  });

  it('promises no number for an agent whose usage T3 never asks for', async () => {
    const note = async (driver: string) => {
      const planner = new MaintenancePlanner({
        getCatalog: async () => ({ live: true, providers: [entry('agent', driver, 'any')] }),
        t3Limits: async () => [limits('agent', null, { driver, limits: null })], listSubscriptions: () => [], problem: () => null,
      });
      return (await planner.plans()).plans[0].quota.note;
    };
    expect(await note('acpRegistry')).toBe('T3 does not say how much is left.');
    // T3 reads this one's shortly after it starts.
    expect(await note('codex')).toBe('No usage reading yet');
  });

  it('says that a plan ran out, or is signed out, as the tidying cards do', async () => {
    const { planner } = setup(() => [limits('claude-main', 100), limits('codex-main', 20, { auth: 'unauthenticated' })]);
    const { plans } = await planner.plans();
    const { candidates } = await planner.candidates();
    expect(plans.map((plan) => plan.quota)).toMatchObject([{ exhausted: true }, { healthy: false }]);
    for (const plan of plans) {
      expect(plan.quota).toEqual({ ...candidates.find((c) => c.providerInstanceId === plan.providerInstanceId)?.quota, someLess: false });
    }
  });

  it('go by the limits of the plan as a whole, and say when some of its models have less', async () => {
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'claude-fable-5-2'), entry('cursor-main', 'cursor', 'any')] }),
      t3Limits: async () => [
        ...saidOf('claudeAgent', { seven_day: 45, seven_day_fable: 100 }, 'claude-main'),
        ...saidOf('cursor', { autoPercentUsed: 100, apiPercentUsed: 100 }, 'cursor-main'),
      ],
      listSubscriptions: () => [], problem: () => null, now: () => at,
    });
    let at = TEN;
    const rooms = async () => (await planner.plans()).plans.map(({ quota }) => [quota.headroomPct, quota.exhausted, quota.someLess]);
    expect(await rooms()).toEqual([[55, false, true], [0, true, false]]);
    // Both have reset, though T3 has not read them again.
    at = Date.parse('2026-12-24T09:00:00.000Z');
    expect(await rooms()).toEqual([[100, false, false], [100, false, false]]);
  });

  it('takes the list T3 sent by itself, and asks T3 only for a fresh one', async () => {
    let sent: T3ProviderLimits[] | null = [limits('claude-main', 70)];
    const ask = vi.fn(async () => [limits('claude-main', 10)]);
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }),
      t3Limits: ask, t3Sent: () => sent, listSubscriptions: () => [], problem: () => null,
    });
    const room = async (fresh = false) => (await planner.plans({ fresh })).plans[0].quota.headroomPct;
    expect(await room()).toBe(30);
    // A change shows at once, not after the minute an answer is kept.
    sent = [limits('claude-main', 60)];
    expect(await room()).toBe(40);
    expect(ask).not.toHaveBeenCalled();
    expect(await room(true)).toBe(90);
    // That answer is newer than the list from before it, and holds until T3 sends another one.
    expect(await room()).toBe(90);
    sent = [limits('claude-main', 20)];
    expect(await room()).toBe(80);
    expect(await room(true)).toBe(90);
    // The link went away a moment ago, so what came over it last still holds.
    sent = null;
    ask.mockRejectedValue(new Error('offline'));
    expect(await room()).toBe(90);
  });

  it('gives no plans for a T3 of another profile, and says when T3 did not answer', async () => {
    const deps = {
      getCatalog: async () => ({ live: false, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }),
      t3Limits: async () => null, listSubscriptions: () => [], problem: () => null,
    };
    expect(await new MaintenancePlanner(deps).plans()).toMatchObject({ live: false, plans: [{ providerInstanceId: 'claude-main' }] });
    expect(await new MaintenancePlanner({ ...deps, profileProblem: () => 'another profile' }).plans()).toEqual({ plans: [], live: false });
  });

  it('are read over the server, with and without a fresh question to T3', async () => {
    const asked = vi.spyOn(MaintenancePlanner.prototype, 'plans');
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config() });
    try {
      for (const [url, fresh] of [['/api/plans', false], ['/api/plans?fresh=1', true]] as const) {
        const res = await app.inject({ method: 'GET', url });
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('private, no-store');
        expect(res.json()).toEqual({ plans: expect.any(Array), live: expect.any(Boolean) });
        expect(asked).toHaveBeenLastCalledWith({ fresh });
      }
    } finally {
      asked.mockRestore();
      await app.close();
    }
  });
});

describe('the plan picked for tidying, on Health', () => {
  const picked = { enabled: true, intervalMinutes: 15, provider: 'claude-main', model: 'small-haiku', tasks: [{ enabled: true }] as AutomationTaskConfig[] };
  const cannot = { reason: 'It cannot.', advice: null };
  const fault = (t3: T3ProviderLimits[] | null, { settings = {}, problem = null }: { settings?: Partial<typeof picked>; problem?: typeof cannot | null } = {}) =>
    tidyingFault({ settings: { ...picked, ...settings }, t3, subscriptions: [], problem: () => problem, now: TEN });
  const full = limits('claude-main', 100, { displayName: 'Work' });
  const codex = (extra: Partial<T3ProviderLimits> = {}) => limits('codex-main', 20, { driver: 'codex', ...extra });

  it('is a fault while T3 says that it cannot run, with the reason and whether another plan can', () => {
    expect(fault([full, codex()])).toMatchObject({ plan: { providerInstanceId: 'claude-main', displayName: 'Work', driver: 'claudeAgent', quota: { exhausted: true } }, covered: true });
    for (const [extra, note] of [
      [{ auth: 'unauthenticated' }, 'Signed out in T3'], [{ enabled: false }, 'Turned off in T3'], [{ status: 'error' }, 'T3 reports an error'],
    ] as const) {
      expect(fault([limits('claude-main', 10, extra)])).toMatchObject({ plan: { quota: { note, healthy: false } }, covered: false });
    }
    expect(fault([codex()])).toEqual({ plan: null, covered: true });
  });

  it('goes by the model picked, whose week may be full while the plan has room', () => {
    const claude = saidOf('claudeAgent', { seven_day: 45, seven_day_fable: 100 }, 'claude-main');
    expect(fault(claude, { settings: { model: 'claude-opus-5-6' } })).toBeNull();
    expect(fault(claude, { settings: { model: 'claude-fable-5-2' } })).toMatchObject({ plan: { quota: { exhausted: true, oneModel: true } }, covered: false });
    // What the plan has left serves another pick, and any model of it does.
    const other = saidOf('claudeAgent', { seven_day: 45, seven_day_fable: 100 }, 'claude-other')[0];
    const named = (...ids: string[]) => ({ ...other, models: ids.map((id) => ({ id, label: id, options: [] })) });
    for (const [plan, covered] of [[other, true], [named('claude-fable-5-2', 'claude-opus-5-6'), true], [named('claude-fable-5-2'), false]] as const) {
      expect(fault([full, plan]), JSON.stringify(plan.models)).toMatchObject({ covered });
    }
  });

  it('is covered by a plan that T3 names no models for while the plan as a whole has room', () => {
    for (const [driver, used, covered] of [
      ['antigravity', { 'gemini-weekly': 40, '3p-weekly': 100 }, true], ['antigravity', { 'gemini-weekly': 100, '3p-weekly': 100 }, false],
      // The week of one of its models is full, and it has others.
      ['claudeAgent', { seven_day: 20, seven_day_opus: 100 }, true], ['claudeAgent', { seven_day: 100 }, false],
    ] as const) {
      expect(fault([full, ...saidOf(driver, used)]), JSON.stringify(used)).toMatchObject({ covered });
    }
  });

  it('is covered only by a plan that tidying can run on now', () => {
    expect(fault([full, codex({ auth: 'unauthenticated' })])).toMatchObject({ covered: false });
    expect(fault([full, limits('cursor-main', 20, { driver: 'cursor' })])).toMatchObject({ covered: false });
    expect(fault([full, codex()], { problem: cannot })).toMatchObject({ covered: false });
  });

  it('is no fault while it can run, while T3 is not there to say, or while nothing runs on a schedule', () => {
    expect(fault([limits('claude-main', 99), codex()])).toBeNull();
    // Nobody knows its room, and that is no reason.
    expect(fault([limits('claude-main', null)])).toBeNull();
    expect(fault(null)).toBeNull();
    expect(fault([])).toBeNull();
    for (const settings of [{ enabled: false }, { intervalMinutes: 0 }, { provider: '', model: '' }, { tasks: [{ enabled: false }] as AutomationTaskConfig[] }]) {
      expect(fault([full], { settings }), JSON.stringify(settings)).toBeNull();
    }
  });

  it('is worked out again only once T3 or the person changed something, because every state for a page asks', () => {
    let t3 = [full, codex()];
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => t3, listSubscriptions: () => [], problem: () => null,
    });
    const automation = new AutomationService(new Store(':memory:'), config(), () => {}, planner);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()) });
    const settings = vi.spyOn(automation, 'settings', 'get');
    const now = () => planner.fault(automation, []);
    expect(now()).toMatchObject({ plan: { displayName: 'Work' }, covered: true });
    expect(now()).toEqual(now());
    expect(settings).toHaveBeenCalledTimes(1);
    t3 = [limits('claude-main', 10), codex()];
    expect(now()).toBeNull();
    t3 = [full];
    expect(now()).toMatchObject({ covered: false });
    automation.update({ enabled: false });
    expect(now()).toBeNull();
  });

  it('is looked at again after a minute, since what keeps another plan from starting is on the disk', () => {
    let at = TEN;
    let problem: typeof cannot | null = null;
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => t3, listSubscriptions: () => [], problem: () => problem, now: () => at,
    });
    const t3 = [full, codex()];
    const now = () => planner.fault({ settings: picked, changes: 0 }, []);
    expect(now()).toMatchObject({ covered: true });
    problem = cannot;
    at += 59_000;
    expect(now()).toMatchObject({ covered: true });
    at += 1000;
    expect(now()).toMatchObject({ covered: false });
  });

  it('asks the programs of the other plans what speaks against them, and goes by that from the next time on', () => {
    let at = TEN;
    const looked: unknown[] = [];
    const t3 = [full, codex(), limits('resting', 10, { enabled: false })];
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => t3, listSubscriptions: () => [], now: () => at,
      problem: () => (looked.length ? cannot : null), look: async (...asked) => { looked.push(asked); throw new Error('made-up'); },
    });
    const now = () => planner.fault({ settings: picked, changes: 0 }, []);
    expect([now(), now()]).toMatchObject([{ covered: true }, { covered: true }]);
    at += 60_000;
    expect(now()).toMatchObject({ covered: false });
    // Once, for the plans that are on. Nobody is asked about plans that cannot help.
    expect(looked).toEqual([[['claude-main', 'codex-main'], false]]);
  });

  it('ends by itself once the limit has reset, before T3 says so', () => {
    let at = TEN;
    const t3 = saidOf('claudeAgent', { seven_day: 100 }, 'claude-main');
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => t3, listSubscriptions: () => [], problem: () => null, now: () => at,
    });
    const now = () => planner.fault({ settings: picked, changes: 0 }, []);
    expect(now()).toMatchObject({ plan: { quota: { exhausted: true, resetsAt: '2026-12-24T09:00:00.000Z' } } });
    at = Date.parse('2026-12-24T08:59:59.000Z');
    expect(now()).not.toBeNull();
    at += 1000;
    expect(now()).toBeNull();
  });

  it('says by itself once another plan has room again', () => {
    let at = TEN;
    const t3 = [limits('claude-main', 10, { auth: 'unauthenticated' }), ...saidOf('codex', { secondary: 100 }, 'codex-main')];
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => t3, listSubscriptions: () => [], problem: () => null, now: () => at,
    });
    const now = () => planner.fault({ settings: picked, changes: 0 }, []);
    expect(now()).toMatchObject({ covered: false });
    at = Date.parse('2026-12-24T09:00:00.000Z');
    expect(now()).toMatchObject({ plan: { quota: { note: 'Signed out in T3' } }, covered: true });
    // A limit that reset long ago is no reason to work it out for every state.
    const first = now();
    at += 1000;
    expect(now()).toBe(first);
  });

  it('is no fault while another T3 profile is on disk, because tidying is paused then', () => {
    let problem: string | null = null;
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), t3Sent: () => t3, listSubscriptions: () => [], problem: () => null,
      profileProblem: () => problem,
    });
    const t3 = [full, codex()];
    const now = () => planner.fault({ settings: picked, changes: 0 }, []);
    expect(now()).toMatchObject({ plan: { displayName: 'Work' } });
    problem = 'another profile';
    expect(now()).toBeNull();
  });
});

describe('a plan that cannot be checked', () => {
  it('stands in the list with a reason, and is no card to pick', async () => {
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }),
      t3Limits: async () => [limits('claude-main', 30)], listSubscriptions: () => [], problem: () => { throw new Error('made-up'); },
    });
    expect(await planner.candidates()).toMatchObject({
      candidates: [], leftOut: [{ providerInstanceId: 'claude-main', reason: "T3's settings do not say how it starts." }],
    });
  });
});

describe('the room in every plan', () => {
  const rooms = (t3Limits: () => Promise<T3ProviderLimits[] | null>, extra: object = {}) => new MaintenancePlanner({
    getCatalog: async () => ({ live: false, providers: [] }), problem: () => ({ reason: 'It cannot.', advice: null }), t3Limits,
    listSubscriptions: () => [{ providerId: 'opencode', fiveHourPct: 100, sevenDayPct: 40, quotaExhausted: true } as SubscriptionStatus],
    ...extra,
  });

  it('is what T3 says of each, those tidying cannot run on too, and nothing the kit read', async () => {
    const planner = rooms(async () => [
      limits('claude-main', 30),
      limits('antigravity', 100, { driver: 'antigravity' }),
      limits('cursor', null, { driver: 'cursor', auth: 'unauthenticated' }),
      limits('opencode', null, { driver: 'opencode' }),
    ]);
    expect(await planner.rooms()).toMatchObject({
      'claude-main': { headroomPct: 70, healthy: true, source: 't3' },
      antigravity: { headroomPct: 0, exhausted: true, healthy: false },
      cursor: { healthy: false, note: 'Signed out in T3' },
      opencode: { headroomPct: null, exhausted: false, healthy: true, source: null },
    });
  });

  /** One plan at 10:00 with the windows T3 gives it: their names, how much is used, and when they reset. */
  const plan = async (driver: string, windows: Record<string, [number, string?] | [number, string | undefined, object]>) => {
    const answer = parseProviderLimits({ providers: [{ instanceId: 'plan', driver, enabled: true, installed: true, status: 'ready', auth: { status: 'authenticated' }, usageLimits: {
      windows: Object.entries(windows).map(([id, [usedPercent, at, more]]) => ({ id, kind: 'other', label: id, usedPercent, ...(at ? { resetsAt: `2026-08-01T${at}:00.000Z` } : {}), ...more })),
    } }] });
    const { headroomPct, someLess, resetsAt } = (await rooms(async () => answer, { now: () => Date.parse('2026-08-01T10:00:00.000Z') }).rooms()).plan;
    return [headroomPct, someLess, resetsAt?.slice(11, 16) ?? null];
  };
  const models = { modelIds: ['one/model'] };

  it.each<[string, string, Parameters<typeof plan>[1], [number | null, boolean, string | null]]>([
    ['goes by the fullest window', 'claudeAgent', { five_hour: [20], seven_day: [30] }, [70, false, null]],
    ['leaves out the week for one model, and says that some have less', 'claudeAgent', { five_hour: [20], seven_day: [30], seven_day_opus: [100, '18:00'] }, [70, true, null]],
    ['says nothing of a model that has as much or more', 'claudeAgent', { seven_day: [30], seven_day_opus: [30.2], seven_day_haiku: [5] }, [70, false, null]],
    ['leaves out a used-up limit for spending beside the plan', 'claudeAgent', { five_hour: [20], monthly_spend: [100] }, [80, false, null]],
    ['goes by that limit where the plan has nothing else', 'claudeAgent', { monthly_spend: [100] }, [0, false, null]],
    ['leaves out what one person of a workspace may spend', 'codex', { primary: [10], secondary: [25], individual: [100] }, [75, false, null]],
    ['has the room of the kind of models with more of it', 'cursor', { totalPercentUsed: [60], autoPercentUsed: [5], apiPercentUsed: [100] }, [95, true, null]],
    ['goes by the whole where Cursor counts one kind', 'cursor', { totalPercentUsed: [60], autoPercentUsed: [60] }, [40, false, null]],
    ['has the room of the family of models with more of it', 'antigravity', { 'gemini-5h': [10], 'gemini-weekly': [40], '3p-5h': [100, '14:00'] }, [60, true, null]],
    ['is full once both families are, until the first has room', 'antigravity', { 'gemini-5h': [100, '12:00'], 'gemini-weekly': [100, '16:00'], '3p-5h': [100, '14:00'] }, [0, false, '14:00']],
    ['is full until a family has room, though the first does not say when', 'antigravity', { 'gemini-weekly': [100], '3p-5h': [100, '14:00'] }, [0, false, '14:00']],
    ['is full until a family has room, though the second does not say when', 'antigravity', { 'gemini-weekly': [100, '16:00'], '3p-5h': [100] }, [0, false, '16:00']],
    ['leaves out a budget for chosen models', 'opencode', { go_weekly: [20], budget_a: [100, undefined, models], budget_b: [90, undefined, { providerIds: ['one'] }] }, [80, true, null]],
    ['leaves out a budget whose list of models is empty, as T3 does', 'opencode', { go_weekly: [20], budget_a: [100, undefined, { modelIds: [] }] }, [80, true, null]],
    ['is not known where only such budgets are', 'opencode', { budget_a: [100, undefined, models] }, [null, false, null]],
    ['counts a window whose name or list T3 sends in another shape', 'opencode', { go_5h: [20], go_weekly: [90, undefined, { id: 7, modelIds: null, providerIds: 'one' }] }, [10, false, null]],
    ['counts a window that has reset since T3 read it as unused', 'codex', { primary: [100, '09:59'], secondary: [35, '18:00'] }, [65, false, null]],
    ['is all there once every window has', 'claudeAgent', { five_hour: [100, '09:00'], seven_day: [80, '10:00'], monthly_spend: [100] }, [100, false, null]],
    ['is all there for one family once its windows have, though the other is full', 'antigravity', { 'gemini-weekly': [100, '16:00'], '3p-5h': [100, '09:00'] }, [100, true, null]],
  ])('%s, on %s', async (_, driver, windows, room) => {
    expect(await plan(driver, windows)).toEqual(room);
  });

  it('asks T3 once for lists that open while it is slow to answer', async () => {
    const waiting: ((answer: T3ProviderLimits[] | null) => void)[] = [];
    const planner = rooms(() => new Promise((resolve) => { waiting.push(resolve); }));
    const both = Promise.all([planner.rooms(), planner.rooms()]);
    expect(waiting).toHaveLength(1);
    waiting[0](null);
    expect(await both).toEqual([{}, {}]);
    const next = planner.rooms();
    expect(waiting).toHaveLength(2);
    waiting[1]([limits('claude-main', 30)]);
    expect(await next).toHaveProperty('claude-main');
  });

  it('is an answer of the last minute, and nothing once T3 is silent, though tidying still lists the plans', async () => {
    let now = 0;
    const t3Limits = vi.fn(async (): Promise<T3ProviderLimits[] | null> => [limits('claude-main', 30)]);
    const planner = rooms(t3Limits, { now: () => now });
    expect(await planner.rooms()).toHaveProperty('claude-main');
    now = 50_000;
    expect(await planner.rooms()).toHaveProperty('claude-main');
    expect(t3Limits).toHaveBeenCalledOnce();
    now = 90_000;
    t3Limits.mockResolvedValue(null);
    expect(await planner.rooms()).toEqual({});
  });

  it('is nothing while T3 runs under another profile', async () => {
    const t3Limits = vi.fn(async () => [limits('claude-main', 30)]);
    expect(await rooms(t3Limits, { profileProblem: () => 'another profile' }).rooms()).toEqual({});
    expect(t3Limits).not.toHaveBeenCalled();
  });
});

describe('a rules-only record from an earlier build', () => {
  it('loads with no maintenance choice, so the person is asked', () => {
    const store = new Store(':memory:');
    const onboarding = new OnboardingStore(store);
    const draft = onboarding.patch({ currentStep: 3 });
    // An earlier build saved the rules-only choice straight into the record.
    const old = { ...draft.preferences, maintenanceModel: { rulesOnly: true } };
    const kept = { ...draft.preferences, maintenanceModel: { rulesOnly: false, providerInstanceId: 'slot', model: 'm', effort: null } };
    store.db.prepare('UPDATE onboarding_state SET draft_json = ?, committed_json = ?').run(JSON.stringify(old), JSON.stringify(kept));
    const record = onboarding.read();
    expect(record.preferences.maintenanceModel).toBeNull();
    expect(record.committedPreferences?.maintenanceModel).toEqual({ providerInstanceId: 'slot', model: 'm', effort: null });
  });
});
