import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { TIDYING_DISCLOSURE } from '@dusk/shared';
import { loadConfig, t3ProfileOnDisk, T3_PROFILE_MISMATCH, T3_PROFILE_UNREADABLE } from '../config.js';
import { Store } from '../db.js';
import * as llm from '../services/automation-llm.js';
import { PlanAtOnce } from '../services/ask-at-once.js';
import { AutomationService, PICK_CARD_ID, PLAN_CARD_ID } from '../services/automation.js';
import { MaintenancePlanner } from '../services/maintenance-plans.js';
import { resolveProviderHomePath, type ProviderCatalogEntry } from '../services/provider-catalog.js';
import type { T3ProviderLimits } from '../t3-host/provider-limits.js';
import type { RuntimeConfig } from '../types.js';

let directory: string;
const file = (name: string) => path.join(directory, name);

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-consent-'));
  fs.writeFileSync(file('fixture.json'), JSON.stringify({ t3EnvironmentId: 'fixture' }));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('fixture.json'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

function config(extra: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return { ...loadConfig(), t3DataDir: directory, t3HistoryBin: file('missing-reader'), t3CliBin: file('missing-cli'), ...extra };
}

function entry(id: string, driver: string, model: string): ProviderCatalogEntry {
  return {
    providerInstanceId: id, driver, displayName: id === 'claude-main' ? 'Claude' : 'Codex', shortBadge: id.slice(0, 2),
    accentColor: null, enabled: true, status: 'unknown', models: [{ id: model, label: model, options: [] }],
  };
}

function limits(id: string, usedPercent: number): T3ProviderLimits {
  return {
    instanceId: id, driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated',
    limits: { windows: [{ kind: 'weekly', label: 'Week', usedPercent, resetsAt: null }], needsUsageAccess: false, unavailable: null },
  };
}

/** A fake provider CLI that records each start in `invocation` and answers with an empty result. */
function fakeProvider() {
  const binaryPath = file('provider.cjs');
  fs.mkdirSync(file('profile'), { recursive: true });
  fs.writeFileSync(file('settings.json'), JSON.stringify({ providerInstances: {
    'claude-main': { driver: 'claudeAgent', config: { homePath: file('profile'), binaryPath } },
  } }));
  fs.writeFileSync(binaryPath, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    "fs.readFileSync(0, 'utf8');",
    "fs.writeFileSync(__dirname + '/invocation', 'started');",
    "process.stdout.write(JSON.stringify({ structured_output: { ids: [] } }));",
  ].join('\n'), { mode: 0o700 });
}

const profile = (id: string) => fs.writeFileSync(file('environment-id'), id);

describe('tidying waits for the person to pick a plan', () => {
  function setup() {
    const store = new Store(':memory:');
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku'), entry('codex-main', 'codex', 'gpt-mini')] }),
      t3Limits: async () => [limits('claude-main', 70), limits('codex-main', 20)],
      listSubscriptions: () => [],
      problem: () => null,
      t3TtlMs: 0,
    });
    const automation = new AutomationService(store, config(), () => ({}) as never, planner);
    return { store, automation };
  }

  it('leaves plan alerts alone when a finished run check finds no room', async () => {
    const store = new Store(':memory:');
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }),
      t3Limits: async () => [limits('claude-main', 100)], listSubscriptions: () => [], problem: () => null, t3TtlMs: 0,
    });
    const automation = new AutomationService(store, config(), () => {}, planner);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(config()), discovery: true });
    const run = vi.fn();
    const plan = new PlanAtOnce({ config: config(), store, automation, run });
    const ask = { key: 'ending', prompt: 'Checking.', workspace: 'general', schema: {}, validator: z.string(), quiet: true };
    expect(await plan.ask(ask)).toMatchObject({ none: 'no-room' });
    expect(run).not.toHaveBeenCalled();
    expect(store.getCardById(PLAN_CARD_ID)).toBeFalsy();
    await automation.choosePlan();
    expect(store.getCardById(PLAN_CARD_ID)?.status).toBe('open');
    store.close();
  });

  it('searches the connected tools only with the plan that the person agreed to for that', () => {
    const { store, automation } = setup();
    const profile = t3ProfileOnDisk(config());
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile, discovery: true });
    expect(automation.mayLook).toBe(false);
    // Nobody is asked about it while no tool can be searched.
    expect(automation.settings).not.toHaveProperty('looking');
    automation.canLook = () => true;
    expect(automation.settings.looking).toBe(false);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile, looking: true });
    expect([automation.mayLook, automation.settings.looking, automation.settings.discovery]).toEqual([true, true, true]);
    automation.update({ enabled: false });
    expect(automation.mayLook).toBe(false);
    automation.update({ enabled: true, provider: 'codex-main', model: 'gpt-mini' }, { profile });
    expect(automation.mayLook).toBe(false);
    store.close();
  });

  it('saves nothing, asks no model, and raises one card naming the roomiest plan', async () => {
    const { store, automation } = setup();
    const assist = vi.spyOn(llm, 'runStructuredLlm');
    expect(await automation.choosePlan()).toEqual({ provider: '', model: '', effort: null });
    expect(automation.settings).toMatchObject({ provider: '', model: '' });
    expect(automation.settings.suggestedPlan).toMatchObject({ provider: 'codex-main', model: 'gpt-mini', displayName: 'Codex' });
    const card = store.getCardById(PICK_CARD_ID);
    expect(card?.status).toBe('open');
    expect(card?.body).toMatch(/Codex/);
    expect(card?.body).toContain(TIDYING_DISCLOSURE);
    expect(store.getCardById(PLAN_CARD_ID)).toBeFalsy();
    await automation.run();
    expect(assist).not.toHaveBeenCalled();
    expect(automation.settings.provider).toBe('');
    // A second pass keeps one card.
    await automation.choosePlan();
    expect(store.listCards().filter((c) => c.id === PICK_CARD_ID)).toHaveLength(1);
  });

  it('says only a fixed-price plan can stand in, including on a saved pick card', async () => {
    const { store, automation } = setup();
    const sentence = "When it can't run, another of your plans gets them, but only one with a fixed price.";
    const previous = "When it can't run, another of your plans gets them.";
    await automation.choosePlan();
    const body = store.getCardById(PICK_CARD_ID)!.body;
    expect(body).toContain(sentence);

    store.rewordCard(PICK_CARD_ID, (text) => text.replace(sentence, previous));
    store.updateCardStatus(PICK_CARD_ID, 'done', { resolutionNote: 'marked_done_in_inbox' });
    expect(store.getCardById(PICK_CARD_ID)?.body).toContain(previous);
    new AutomationService(store, config(), () => ({}) as never);
    expect(store.getCardById(PICK_CARD_ID)).toMatchObject({ status: 'done', body });
    store.close();
  });

  it('closes the card and clears the suggestion once the person picks', async () => {
    const { store, automation } = setup();
    await automation.choosePlan();
    automation.update({ provider: 'codex-main', model: 'gpt-mini' }, { profile: t3ProfileOnDisk(config()) });
    expect(store.getCardById(PICK_CARD_ID)?.status).toBe('done');
    expect(automation.settings.suggestedPlan).toBeNull();
    expect(await automation.choosePlan()).toEqual({ provider: 'codex-main', model: 'gpt-mini', effort: null });
  });

  it('puts an easy question to the picked model at its low level, where it has one', async () => {
    const claude = entry('claude-main', 'claudeAgent', 'small-haiku');
    claude.models[0].options = [{ id: 'effort', label: 'Effort', defaultValue: 'medium', values: ['low', 'medium'].map((value) => ({ value, label: value })) }] as never;
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [claude, entry('codex-main', 'codex', 'gpt-mini')] }),
      t3Limits: async () => [limits('claude-main', 20), limits('codex-main', 20)], listSubscriptions: () => [], problem: () => null, t3TtlMs: 0,
    });
    const automation = new AutomationService(new Store(':memory:'), config(), () => ({}) as never, planner);
    const pick = (plan: object) => automation.update({ enabled: true, ...plan }, { profile: t3ProfileOnDisk(config()) });
    const effort = async (quick?: boolean) => ((await automation.planAtOnce({ workspace: 'general' }, undefined, quick)) as { plan?: { effort: string | null } }).plan?.effort;
    pick({ provider: 'claude-main', model: 'small-haiku', effort: 'medium' });
    expect([await effort(true), await effort()]).toEqual(['low', 'medium']);
    pick({ provider: 'codex-main', model: 'gpt-mini', effort: null });
    expect([await effort(true), await effort()]).toEqual([null, null]);
  });
});

describe('tidying keeps to the bound T3 profile', () => {
  const settings = { provider: 'claude-main', model: 'small-haiku', effort: null };
  const run = (cfg: RuntimeConfig) => llm.runStructuredLlm(cfg, settings, 'private message text', { type: 'object' },
    z.object({ ids: z.array(z.string()) }).strict());

  it('resolves no provider home or executable for another profile', () => {
    fakeProvider();
    const cfg = config({ t3BoundEnvironmentId: 'profile-a' });
    profile('profile-a');
    expect(resolveProviderHomePath(cfg, 'claude-main')).toMatchObject({ binaryPath: file('provider.cjs') });
    expect(llm.tidyingProblem(cfg, 'claude-main')).toBeNull();
    const refused = { reason: T3_PROFILE_MISMATCH, advice: null };
    profile('profile-b');
    expect(resolveProviderHomePath(cfg, 'claude-main')).toEqual(refused);
    expect(llm.tidyingProblem(cfg, 'claude-main')).toEqual(refused);
    fs.rmSync(file('environment-id'));
    expect(resolveProviderHomePath(cfg, 'claude-main')).toEqual({ reason: T3_PROFILE_UNREADABLE, advice: null });
  });

  it('checks again when the model is about to run, and starts no provider', async () => {
    fakeProvider();
    const cfg = config({ t3BoundEnvironmentId: 'profile-a' });
    profile('profile-a');
    expect(await run(cfg)).toEqual({ ok: true, data: { ids: [] } });
    fs.rmSync(file('invocation'));
    profile('profile-b');
    const refused = await run(cfg);
    expect(refused).toEqual({ ok: false, error: T3_PROFILE_MISMATCH, refused: true });
    expect(fs.existsSync(file('invocation'))).toBe(false);
  });

  it('pauses tidying with the profile message, offers no plan and raises no card', async () => {
    fakeProvider();
    const cfg = config({ t3BoundEnvironmentId: 'profile-a' });
    profile('profile-b');
    const store = new Store(':memory:');
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }),
      t3Limits: async () => [limits('claude-main', 10)],
      listSubscriptions: () => [],
      problem: (id) => llm.tidyingProblem(cfg, id),
      profileProblem: () => null,
      t3TtlMs: 0,
    });
    // The planner's own guard, even when nothing else speaks against the plan.
    const guarded = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [entry('claude-main', 'claudeAgent', 'small-haiku')] }),
      t3Limits: async () => [limits('claude-main', 10)],
      listSubscriptions: () => [],
      problem: () => null,
      profileProblem: () => T3_PROFILE_MISMATCH,
      t3TtlMs: 0,
    });
    expect(await guarded.candidates()).toMatchObject({ candidates: [], leftOut: [], notes: [T3_PROFILE_MISMATCH] });
    expect(await planner.candidates()).toMatchObject({ candidates: [], leftOut: [{ providerInstanceId: 'claude-main', reason: T3_PROFILE_MISMATCH }] });

    const automation = new AutomationService(store, cfg, () => ({}) as never, guarded);
    automation.update({ provider: 'claude-main', model: 'small-haiku' }, { profile: t3ProfileOnDisk(cfg) });
    const assist = vi.spyOn(llm, 'runStructuredLlm');
    expect(await automation.choosePlan()).toEqual({ provider: '', model: '', effort: null });
    expect(automation.settings.provider).toBe('claude-main');
    expect(automation.settings.providerNote).toBe(`Tidying is paused. ${T3_PROFILE_MISMATCH}`);
    // Settings shows the pause before any pass, and offers no plan while paused.
    const paused = new AutomationService(store, cfg, () => ({}) as never, guarded).settings;
    expect(paused).toMatchObject({ providerNote: `Tidying is paused. ${T3_PROFILE_MISMATCH}`, suggestedPlan: null });
    expect(paused.tasks.find((task) => task.id === 'summarize_comms')?.waitsFor)
      .toBe('Tidying is paused, so no summaries are written.');
    expect(store.getCardById(PLAN_CARD_ID)).toBeFalsy();
    expect(store.getCardById(PICK_CARD_ID)).toBeFalsy();
    await automation.run();
    expect(assist).not.toHaveBeenCalled();
    expect(fs.existsSync(file('invocation'))).toBe(false);
  });
});
