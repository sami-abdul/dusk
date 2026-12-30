import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadConfig, t3ProfileOnDisk } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { linkedItemCard } from '../linked-accounts/cards.js';
import * as llm from '../services/automation-llm.js';
import { AutomationService } from '../services/automation.js';
import { MaintenancePlanner } from '../services/maintenance-plans.js';
import { parseProviderLimits } from '../t3-host/provider-limits.js';
import type { RuntimeConfig } from '../types.js';
import { WhatsAppIntake } from '../whatsapp/intake.js';
import type { WhatsAppMacAdapter } from '../adapters/whatsapp-mac.js';

// Every model call here starts a fake provider CLI that only records that it started. Nothing real
// is read: the T3 folder, settings and database are throwaway.
let root: string;
const file = (...parts: string[]) => path.join(root, ...parts);
const realRun = llm.runStructuredLlm;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-send-gate-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A T3 folder for profile `id` with two plans, both run by a fake CLI that logs each start. */
function t3Folder(dir: string, id: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'environment-id'), id);
  const binaryPath = path.join(dir, 'provider.cjs');
  const instances: Record<string, unknown> = {};
  for (const name of ['first', 'second']) {
    fs.mkdirSync(path.join(dir, 'homes', name), { recursive: true });
    instances[name] = { driver: 'claudeAgent', config: { homePath: path.join(dir, 'homes', name), binaryPath } };
  }
  instances.codexplan = { driver: 'codex', config: { homePath: path.join(dir, 'homes', 'first'), binaryPath } };
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ providerInstances: instances }));
  fs.writeFileSync(binaryPath, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const prompt = fs.readFileSync(0, 'utf8');",
    "const home = process.env.CLAUDE_CONFIG_DIR || process.env.CODEX_HOME;",
    "fs.appendFileSync(process.env.GATE_LOG || path.join(home, '..', '..', 'starts.log'), path.basename(home) + ' ' + JSON.stringify(prompt.length) + '\\n');",
    'const args = process.argv.slice(2);',
    "const i = args.indexOf('--json-schema');",
    "const schema = i >= 0 ? JSON.parse(args[i + 1]) : { properties: {} };",
    'const out = {};',
    'for (const key of Object.keys(schema.properties || {})) out[key] = [];',
    "process.stdout.write(JSON.stringify({ structured_output: out }));",
  ].join('\n'), { mode: 0o700 });
}

const starts = (dir: string) => {
  try {
    return fs.readFileSync(path.join(dir, 'starts.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ')[0]);
  } catch {
    return [];
  }
};

function config(extra: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    ...loadConfig(root), t3DataDir: file('t3'), t3HistoryBin: file('missing-reader'), t3CliBin: file('missing-cli'),
    vaultDir: '', wattsonDir: '', operatorNames: ['Operator'],
    workspaces: [{ id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [] } as never],
    ...extra,
  };
}

function waitingChat(store: Store, id: string) {
  store.db.prepare(`insert into comms_items(id, workspace, channel, direction, state, contact, subject, preview, full_text,
    created_at, updated_at, conversation_key, messages_json) values (?, 'tools', 'WhatsApp', 'inbound', 'needs_reply', 'Tester',
    'Job', 'Review this draft', 'Review this draft', '2026-12-20', '2026-12-20', ?, ?)`)
    .run(id, 'whatsapp-mac:' + id, JSON.stringify([
      { sender: 'Tester', isOperator: false, text: 'Could you review this draft?' },
      { sender: 'Peer', isOperator: false, text: 'Review this draft by tomorrow.' },
    ]));
}

function duplicateAsks(store: Store, threadId = 'thread') {
  for (const [i, title] of ['Choose the new name', 'Decide the delivery date'].entries()) {
    const card = linkedItemCard({ url: null, connectorId: 'gitlab', externalId: threadId + i, reason: 'Decide', title, where: null, from: null, updatedAt: new Date().toISOString() } as never, 'tools', new Date(Date.now() - (2 - i) * 1000).toISOString());
    store.upsertCard({ ...card, threadId, kind: 'decision', askMessageId: String(i) });
  }
}

/** Runs the real call, then `after` once the first model call returned. */
function afterFirstCall(after: () => void) {
  let n = 0;
  vi.spyOn(llm, 'runStructuredLlm').mockImplementation(async (...args) => {
    const result = await realRun(...args);
    if (++n === 1) after();
    return result;
  });
}

describe('one gate in front of every model call', () => {
  it('checks each send after a move, even when the person kept the same pick', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    const plans = (type: string) => parseProviderLimits({ providers: [
      { instanceId: 'first', driver: 'claudeAgent', status: 'error', auth: { status: 'unauthenticated' } },
      { instanceId: 'second', driver: 'claudeAgent', status: 'ready', auth: { status: 'authenticated', type, label: 'Claude Max Subscription' } },
    ] });
    let sent: ReturnType<typeof plans> | null = plans('subscription');
    const planner = new MaintenancePlanner({
      t3Sent: () => sent, listSubscriptions: () => [], problem: () => null,
      getCatalog: async () => ({ live: true, providers: ['first', 'second'].map((id) => ({
        providerInstanceId: id, displayName: id, shortBadge: id, driver: 'claudeAgent', enabled: true, accentColor: null,
        status: 'unknown' as const, models: [{ id: 'm', label: 'm', options: [] }],
      })) }),
    });
    const auto = new AutomationService(store, config(), () => ({}) as never, planner);
    auto.update({ provider: 'first', model: 'm' }, { profile: 'A' });
    const pending = await auto.planAtOnce(null);
    if (!('plan' in pending)) throw new Error('Expected a replacement plan');
    expect(pending.plan.provider).toBe('second');
    sent = null;
    expect(pending.allow()).toBeNull();
    sent = plans('subscription');
    duplicateAsks(store, 'one');
    duplicateAsks(store, 'two');
    afterFirstCall(() => { sent = plans('apiKey'); });
    const result = await auto.run('reconcile_cards');
    expect(starts(file('t3'))).toEqual(['second']);
    const stopped = "The plan that tidying had moved to can't be used any more, so nothing more was sent to it. The next run chooses again.";
    expect(result.run.summary).toContain(stopped);
    expect(pending.allow()).toBe(stopped);
  });

  it('stops the rest of a run when the person changes the plan during it', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    const auto = new AutomationService(store, config(), () => ({}) as never);
    auto.update({ provider: 'first', model: 'm' }, { profile: t3ProfileOnDisk(config()) });
    duplicateAsks(store);
    waitingChat(store, 'a');
    afterFirstCall(() => auto.update({ provider: 'second', model: 'm' }, { profile: t3ProfileOnDisk(config()) }));
    const result = await auto.run();
    // The asks went to the first plan; the conversation went nowhere, not to the old plan.
    expect(starts(file('t3'))).toEqual(['first']);
    // The change stops the task in flight, as before, and the next task ends quietly with the reason.
    expect(result.runs.find((r) => r.taskId === 'reconcile_comms')).toMatchObject({ status: 'ok', summary: expect.stringMatching(/plan changed/i) });
  });

  it('stops the rest of a run when T3 switches to a profile that has the same pick', async () => {
    t3Folder(file('t3'), 'B');
    const store = new Store(':memory:');
    const auto = new AutomationService(store, config(), () => ({}) as never);
    auto.update({ provider: 'first', model: 'm' }, { profile: 'B' });
    fs.writeFileSync(file('t3', 'environment-id'), 'A');
    auto.update({ provider: 'first', model: 'm' }, { profile: 'A' });
    for (let i = 0; i < 13; i++) waitingChat(store, 'chat' + i);
    afterFirstCall(() => fs.writeFileSync(file('t3', 'environment-id'), 'B'));
    const result = await auto.run('reconcile_comms');
    expect(starts(file('t3'))).toEqual(['first']);
    expect(result.run.summary).toMatch(/plan changed/i);
  });

  it('sends no batch whose conversations were deleted when WhatsApp was disconnected', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    const cfg = config();
    const intake = new WhatsAppIntake(store, cfg, { isMac: () => false } as unknown as WhatsAppMacAdapter);
    const auto = new AutomationService(store, cfg, () => ({}) as never);
    auto.update({ provider: 'first', model: 'm' }, { profile: t3ProfileOnDisk(cfg) });
    for (let i = 0; i < 13; i++) waitingChat(store, 'chat' + i);
    afterFirstCall(() => intake.disconnect());
    const result = await auto.run('reconcile_comms');
    expect(store.listComms()).toHaveLength(0);
    expect(starts(file('t3'))).toEqual(['first']);
    expect(result.run.status).toBe('ok');
  });

  it('starts nothing when the T3 folder is replaced by another profile while Codex prepares', async () => {
    const cfg = config({ t3BoundEnvironmentId: 'A' });
    t3Folder(file('t3'), 'A');
    const running = realRun(cfg, { provider: 'codexplan', model: 'model', effort: null }, 'synthetic', { type: 'object' }, z.object({}).passthrough());
    fs.renameSync(file('t3'), file('retired'));
    t3Folder(file('t3'), 'B');
    expect((await running).ok).toBe(false);
    expect(starts(file('t3'))).toEqual([]);
    expect(starts(file('retired'))).toEqual([]);
  });

  it('keeps a pick to the profile it was made under, also before Dusk is bound', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    const auto = new AutomationService(store, config(), () => ({}) as never);
    auto.update({ provider: 'first', model: 'm' }, { profile: t3ProfileOnDisk(config()) });
    // The T3 folder now names another profile, with the same plan names. Dusk is not bound yet.
    fs.writeFileSync(file('t3', 'environment-id'), 'B');
    waitingChat(store, 'a');
    await auto.run('reconcile_comms');
    expect(starts(file('t3'))).toEqual([]);
    expect(new AutomationService(store, config(), () => ({}) as never).settings.provider).toBe('');
    // Back on the profile it was made under, the pick counts again.
    fs.writeFileSync(file('t3', 'environment-id'), 'A');
    expect(new AutomationService(store, config(), () => ({}) as never).settings.provider).toBe('first');
  });
});

describe('review round 1', () => {
  it('lets a pick made before T3 named its profile follow the first profile it names', async () => {
    t3Folder(file('t3'), 'A');
    fs.rmSync(file('t3', 'environment-id'));
    const store = new Store(':memory:');
    new AutomationService(store, config(), () => ({}) as never).update({ provider: 'first', model: 'm' }, { profile: t3ProfileOnDisk(config()) });
    expect(JSON.parse(store.getMeta('automation_plan_chosen')!).profile).toBe('local');
    fs.writeFileSync(file('t3', 'environment-id'), 'A');
    expect(new AutomationService(store, config(), () => ({}) as never).settings.provider).toBe('first');
    expect(JSON.parse(store.getMeta('automation_plan_chosen')!).profile).toBe('A');
    // Adopted once: a later switch to another profile does not carry it.
    fs.writeFileSync(file('t3', 'environment-id'), 'B');
    expect(new AutomationService(store, config(), () => ({}) as never).settings.provider).toBe('');
  });

  it('does not adopt a profile other than the bound one', () => {
    t3Folder(file('t3'), 'B');
    const store = new Store(':memory:');
    store.setMeta('automation_settings', JSON.stringify({ provider: 'first', model: 'm' }));
    store.setMeta('automation_plan_chosen', JSON.stringify({ provider: 'first', model: 'm', profile: 'local' }));
    expect(new AutomationService(store, config({ t3BoundEnvironmentId: 'A' }), () => ({}) as never).settings.provider).toBe('');
  });

  it('without a planner, a pick from an earlier build is not run and not called a change', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    store.setMeta('automation_settings', JSON.stringify({ provider: 'first', model: 'm' }));
    store.setMeta('automation_plan_chosen', JSON.stringify({ provider: 'first', model: 'm' }));
    const auto = new AutomationService(store, config(), () => ({}) as never);
    expect(await auto.choosePlan()).toEqual({ provider: '', model: '', effort: null });
    waitingChat(store, 'a');
    const result = await auto.run('reconcile_comms');
    expect(starts(file('t3'))).toEqual([]);
    expect(result.run.summary).not.toMatch(/plan changed/);
  });

  it('starts a run with a plan picked while T3 was still answering', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    let auto!: AutomationService;
    const candidate = { providerInstanceId: 'first', recommendedModel: 'm', recommendedEffort: null, displayName: 'first', driver: 'claudeAgent',
      models: [{ id: 'm', label: 'm', options: [] }], quota: { healthy: true, headroomPct: 50, exhausted: false, note: null, source: 't3' } };
    auto = new AutomationService(store, config(), () => ({}) as never, { candidates: async () => {
      auto.update({ provider: 'first', model: 'm' }, { profile: t3ProfileOnDisk(config()) });
      return { candidates: [candidate], leftOut: [], notes: [] };
    } } as never);
    waitingChat(store, 'a');
    await auto.run('reconcile_comms');
    expect(starts(file('t3'))).toEqual(['first']);
  });

  it('sends no conversation whose text changed during the run', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    const auto = new AutomationService(store, config(), () => ({}) as never);
    auto.update({ provider: 'first', model: 'm' }, { profile: t3ProfileOnDisk(config()) });
    for (let i = 0; i < 13; i++) waitingChat(store, 'chat' + i);
    afterFirstCall(() => store.db.prepare("update comms_items set messages_json = ? where id = 'chat12'")
      .run(JSON.stringify([{ sender: 'Tester', isOperator: false, text: 'One more question about the draft?' }])));
    await auto.run('reconcile_comms');
    expect(starts(file('t3'))).toEqual(['first']);
  });
});

describe('offers that go out of date', () => {
  it('withdraws the offer and its card when no plan is in sight any more', async () => {
    t3Folder(file('t3'), 'A');
    const store = new Store(':memory:');
    const candidate = (id: string) => ({
      providerInstanceId: id, fixedPrice: true, recommendedModel: 'm', recommendedEffort: null, displayName: id, driver: 'claudeAgent',
      models: [{ id: 'm', label: 'm', options: [] }], quota: { healthy: true, headroomPct: 50, exhausted: false, note: null, source: 't3' },
    });
    let candidates = [candidate('first')];
    const auto = new AutomationService(store, config(), () => ({}) as never, { candidates: async () => ({ candidates, leftOut: [], notes: [] }) } as never);
    await auto.choosePlan();
    expect(auto.settings.suggestedPlan?.provider).toBe('first');
    candidates = [];
    await auto.choosePlan();
    expect(auto.settings.suggestedPlan).toBeNull();
    expect(store.getCardById('auto-health:pick-tidying-plan')?.status).toBe('done');
  });
});

describe('setup records a pick only with consent', () => {
  async function app() {
    t3Folder(file('t3'), 'A');
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    const built = await createApp({
      dbPath: ':memory:', uploadsDir: file('uploads'), disableTimer: true, webDistDir: file('not-built'),
      configOverride: {
        host: '127.0.0.1', apiToken: null, t3DataDir: file('t3'), t3CliBin: file('no-cli'), t3HistoryBin: file('no-history'),
        vaultDir: '', wattsonDir: '', t3WatchEntry: '', linearEnvFile: '', planeEnvFile: '',
      },
      connectors: { vaultDir: null, masterKey: crypto.randomBytes(32), env: {} },
    });
    vi.spyOn(built.environments, 'registerLocal').mockResolvedValue(undefined);
    return built;
  }
  const plan = { providerInstanceId: 'first', model: 'm', effort: null };

  it('treats a plan saved without consent as a suggestion, and finishing setup records nothing', async () => {
    const { app: server, store } = await app();
    try {
      const save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { currentStep: 4, maintenanceModel: plan } });
      expect(save.statusCode).toBe(200);
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: save.json().state.version } });
      expect(finish.statusCode).toBe(200);
      expect(store.getMeta('automation_plan_chosen')).toBeFalsy();
      expect(JSON.parse(store.getMeta('automation_settings')!).provider).toBe('');
    } finally {
      await server.close();
    }
  });

  it('records the pick when the person confirmed it, and a later plan change drops the consent', async () => {
    const { app: server, store } = await app();
    try {
      let save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' } } });
      expect(save.json().state.preferences.maintenanceConsent).toEqual({ plan, profile: 'A' });
      // A plan arriving later, such as a scan finishing after the person left step 3, is not agreed to.
      save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { maintenanceModel: { ...plan, providerInstanceId: 'second' }, expectedVersion: save.json().state.version } });
      expect(save.statusCode).toBe(200);
      expect(save.json().state.preferences.maintenanceConsent).toBeNull();
      save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' }, currentStep: 4, expectedVersion: save.json().state.version } });
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: save.json().state.version } });
      expect(finish.statusCode).toBe(200);
      expect(JSON.parse(store.getMeta('automation_plan_chosen')!)).toMatchObject({ provider: 'first', model: 'm', profile: 'A' });
    } finally {
      await server.close();
    }
  });
});
