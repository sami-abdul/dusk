import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { MaintenanceModelConfig } from '@dusk/shared/types';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { AutomationService, PICK_CARD_ID, PLAN_CARD_ID } from '../services/automation.js';
import { runStructuredLlm } from '../services/automation-llm.js';
import {
  buildMaintenanceCandidates, MaintenancePlanner, T3_NO_ANSWER, T3_NOT_CONNECTED, T3_SETTINGS_UNREAD,
} from '../services/maintenance-plans.js';
import { ProviderCatalogService, resolveProviderHomePath, type ProviderCatalogEntry } from '../services/provider-catalog.js';
import { parseProviderLimits, type T3ProviderLimits } from '../t3-host/provider-limits.js';

// A T3 that nobody changed has no settings file. Its Codex and Claude plans are only in its own answer,
// so these tests start from that answer, as T3 0.1.18 gave it, cut to what is read here.

let root: string;
const file = (...parts: string[]) => path.join(root, ...parts);
const config = () => ({ t3DataDir: file('t3') });
const settings = (value: unknown) =>
  fs.writeFileSync(file('t3', 'settings.json'), typeof value === 'string' ? value : JSON.stringify(value));

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-own-plans-')));
  fs.mkdirSync(file('t3'));
  fs.mkdirSync(file('home'));
  fs.writeFileSync(file('t3', 'environment-id'), 'A');
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
  vi.stubEnv('HOME', file('home'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

const levels = (id: string, ...options: string[]) => ({
  optionDescriptors: [
    { id, label: 'Reasoning', type: 'select', options: options.map((o) => ({ id: o, label: o[0].toUpperCase() + o.slice(1), ...(o === 'medium' ? { isDefault: true } : {}) })) },
    { id: 'ultracode', label: 'Ultracode', type: 'boolean' },
  ],
});
const codex = {
  instanceId: 'codex', driver: 'codex', displayName: 'Codex', enabled: true, installed: true, version: '0.161.0', status: 'ready',
  auth: { status: 'authenticated', type: 'chatgpt', label: 'ChatGPT Plus Subscription', email: 'dana@example.test' },
  usageLimits: { checkedAt: '2026-08-01T10:00:00.000Z', windows: [
    { id: 'primary', kind: 'session', label: 'Session', usedPercent: 20, resetsAt: '2026-08-01T12:00:00.000Z', windowDurationMins: 300 },
    { id: 'secondary', kind: 'weekly', label: 'Weekly', usedPercent: 35, resetsAt: '2026-08-04T12:00:00.000Z', windowDurationMins: 10080 },
  ] },
  models: [
    { slug: 'gpt-5.6', name: 'gpt-5.6', isCustom: false, isDefault: true, capabilities: levels('reasoningEffort', 'low', 'medium', 'high') },
    { slug: 'gpt-5.6-mini', name: 'GPT-5.6 Mini', isCustom: false, isDefault: false, capabilities: levels('reasoningEffort', 'low', 'medium', 'high') },
  ],
};
const claude = {
  instanceId: 'claudeAgent', driver: 'claudeAgent', displayName: 'Claude', enabled: true, installed: true, version: '2.4.0', status: 'ready',
  auth: { status: 'authenticated' },
  models: [
    { slug: 'claude-opus-5-6', name: 'Claude Opus 5.6', isDefault: true, capabilities: levels('effort', 'low', 'medium', 'high', 'ultrathink') },
    { slug: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', isLegacy: true, capabilities: {} },
    { slug: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', capabilities: levels('effort', 'low', 'medium', 'high', 'ultrathink') },
  ],
};
/** Any other driver, off until the person turns it on. */
const cursor = { instanceId: 'cursor', driver: 'cursor', displayName: 'Cursor', enabled: false, installed: false, status: 'disabled', auth: { status: 'unknown' }, models: [] };
/** What T3 says once it looked for the program and did not find it, and before it looked. */
const notFound = { installed: false, version: null, status: 'error', auth: { status: 'unknown' }, usageLimits: undefined };
const notLooked = { installed: false, version: null, status: 'warning', auth: { status: 'unknown' }, usageLimits: undefined };

const t3Says = (...providers: object[]) => parseProviderLimits({ environment: { environmentId: 'A' }, providers: [...providers, cursor] });
const noSubscriptions = { listSubscriptions: () => [] };
/** When T3 read the usage above. */
const AT = Date.parse(codex.usageLimits.checkedAt);
const catalog = () => new ProviderCatalogService(config(), null);
const canRun = (id: string) => Boolean(resolveProviderHomePath(config(), id)?.binaryPath);
/** The plans as setup lists them, with the server's own lookup deciding which can run. */
function plansWhile(inUse: MaintenanceModelConfig | null, ...providers: object[]) {
  const t3 = t3Says(...providers);
  return buildMaintenanceCandidates({ providers: catalog().fromT3(noSubscriptions, t3), t3, subscriptions: [], canRun, inUse, now: AT });
}
const plans = (...providers: object[]) => plansWhile(null, ...providers);
/** The catalog as the server reads it: from T3's answer, or from its files without one. */
const readCatalog = async (_fresh: boolean, answer: readonly T3ProviderLimits[] | null) => answer
  ? { providers: catalog().fromT3(noSubscriptions, answer), live: true }
  : { providers: (await catalog().getCatalog(noSubscriptions)).providers, live: false };
const studioSettings = (extra: object = {}) =>
  settings({ providerInstances: { studio: { driver: 'claudeAgent', displayName: 'Studio Max', config: { homePath: file('home', 'studio') }, ...extra } } });
/** A plan that is off or signed out in T3, as T3 answers for it. */
const off = { enabled: false, installed: false, status: 'disabled', auth: { status: 'unknown' }, usageLimits: undefined, models: [] };
const signedOut = { status: 'error', auth: { status: 'unauthenticated' }, usageLimits: undefined, models: [] };

describe('the plans T3 has by itself', () => {
  it('are listed with the name, models and room T3 reports, without the models T3 folds away', () => {
    const [first, second, ...more] = plans(codex, claude);
    expect(more).toEqual([]);
    expect(first).toMatchObject({
      providerInstanceId: 'codex', displayName: 'Codex', driver: 'codex', status: 'ok',
      recommendedModel: 'gpt-5.6', recommendedEffort: 'medium', quota: { headroomPct: 65, source: 't3', note: null },
    });
    expect(first.models.map((m) => m.label)).toEqual(['gpt-5.6', 'GPT-5.6 Mini']);
    expect(second).toMatchObject({ providerInstanceId: 'claudeAgent', displayName: 'Claude', recommendedModel: 'claude-opus-5-6', recommendedEffort: 'medium' });
    expect(second.models.map((m) => m.id)).toEqual(['claude-opus-5-6', 'claude-haiku-5-5']);
    // T3 writes this one into the prompt. Claude Code does not take it as a level, so no run could start.
    expect(second.models[0].efforts.map((e) => e.value)).toEqual(['low', 'medium', 'high']);
    expect(JSON.stringify(t3Says(codex))).not.toContain('example.test');
  });

  it('keep their place when a later T3 sends a name, a model or a choice in another shape', () => {
    const strange = { ...codex, displayName: { text: 'Codex' }, installed: 'yes', models: [
      { slug: 'gpt-5.6-mini', name: 7, capabilities: 'none' }, { model: 'no-slug' }, codex.models[0],
    ] };
    expect(plans(strange)).toMatchObject([{
      providerInstanceId: 'codex', displayName: 'codex', quota: { headroomPct: 65 }, recommendedModel: 'gpt-5.6',
      models: [{ id: 'gpt-5.6-mini', label: 'gpt-5.6-mini', efforts: [] }, { id: 'gpt-5.6', recommendedEffort: 'medium' }],
    }]);
    expect(plans({ ...strange, models: 'many' })).toMatchObject([{ providerInstanceId: 'codex', quota: { headroomPct: 65 } }]);
  });

  it('start with the model T3 marks as their default, in its answer and in its files, whatever the person put first', () => {
    settings({ providerModelPreferences: { codex: { modelOrder: ['gpt-5.6-mini'] } } });
    fs.writeFileSync(file('t3', 'model-manifest.json'), JSON.stringify({ manifest: { providers: { codex: { defaults: { chat: 'gpt-6.2-sol' }, models: [
      { slug: 'gpt-5.6-mini' }, { slug: 'gpt-6-luna' }, { slug: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' },
    ] } } } }));
    const [answered] = plans(codex);
    expect(answered.models.map((m) => m.id)).toEqual(['gpt-5.6-mini', 'gpt-5.6']);
    expect(answered.recommendedModel).toBe('gpt-5.6');
    // Signed out, T3 names no models, and its files do.
    const [guessed] = plans({ ...codex, ...signedOut });
    expect(guessed.models[0].id).toBe('gpt-5.6-mini');
    expect(guessed.recommendedModel).toBe('gpt-6.2-sol');
  });

  it('are left out when T3 looked for the program and it is not there', () => {
    expect(plans(codex, { ...claude, ...notFound }).map((p) => p.providerInstanceId)).toEqual(['codex']);
    // Before it has looked, T3 says the same with a warning only. That is no finding.
    expect(plans({ ...codex, ...notLooked }, { ...claude, ...notFound })).toMatchObject([{ providerInstanceId: 'codex', quota: { healthy: true } }]);
  });

  it('are listed while signed out, with a model to pick, though T3 then names none', () => {
    const [plan] = plans({ ...codex, ...signedOut });
    expect(plan).toMatchObject({ providerInstanceId: 'codex', status: 'signed_out', quota: { healthy: false, note: 'Signed out in T3' } });
    expect(plan.recommendedModel).toBeTruthy();
  });

  it('keep the model tidying runs on while they are off or signed out, when T3 names none', () => {
    const pick = { providerInstanceId: 'codex', model: 'gpt-5.6-mini', effort: 'low' };
    for (const away of [off, signedOut]) {
      const [plan] = plansWhile(pick, { ...codex, ...away });
      expect(plan.models.find((m) => m.id === pick.model)).toEqual({
        id: 'gpt-5.6-mini', label: 'gpt-5.6-mini', efforts: [{ value: 'low', label: 'Low' }], recommendedEffort: 'low',
      });
      // Picked without a level, and picked on another plan.
      expect(plansWhile({ ...pick, effort: null }, { ...codex, ...away })[0].models.at(-1)).toMatchObject({ id: 'gpt-5.6-mini', efforts: [] });
    }
    expect(JSON.stringify(plansWhile({ ...pick, providerInstanceId: 'claudeAgent' }, { ...codex, ...signedOut }))).not.toContain('gpt-5.6-mini');
    // A guessed model that only lacks the picked level keeps its name, its place and its other levels.
    const [guess] = plans({ ...codex, ...signedOut })[0].models;
    expect(guess.efforts.length).toBeGreaterThan(1);
    expect(plansWhile({ ...pick, model: guess.id, effort: 'minimal' }, { ...codex, ...signedOut })[0].models[0]).toEqual({
      ...guess, efforts: [...guess.efforts, { value: 'minimal', label: 'Minimal' }],
    });
    // A plan T3 names the models of has those and no other.
    expect(plansWhile({ ...pick, model: 'gpt-older' }, codex)[0].models.map((m) => m.id)).toEqual(['gpt-5.6', 'gpt-5.6-mini']);
    // Nor is it gone when the person hid every model there is to guess.
    settings({ providerModelPreferences: { codex: { hiddenModels: plans({ ...codex, ...signedOut })[0].models.map((m) => m.id) } } });
    expect(plans({ ...codex, ...signedOut })).toEqual([]);
    expect(plansWhile(pick, { ...codex, ...signedOut })).toMatchObject([
      { status: 'signed_out', recommendedModel: 'gpt-5.6-mini', models: [{ id: 'gpt-5.6-mini', efforts: [{ value: 'low', label: 'Low' }] }] },
    ]);
  });

  it('are left out by the list T3 gives after setup too, while one the person set up says why it cannot run', async () => {
    const constraints = ['Provider executable is not installed.', 'Claude Agent CLI (`claude`) was not found on PATH.'];
    const answer = { providers: [
      { providerInstanceId: 'codex', driverKind: 'codex', displayName: 'Codex', models: [{ id: 'gpt-5.6' }], constraints: [] },
      { providerInstanceId: 'claudeAgent', driverKind: 'claudeAgent', displayName: 'Claude', models: [{ id: 'claude-opus-5-6' }], constraints },
    ] };
    const ids = async (value = answer) => {
      const service = new ProviderCatalogService(config(), { callTool: async () => ({ ok: true, data: value }) } as never);
      const { providers } = await service.getCatalog(noSubscriptions);
      return buildMaintenanceCandidates({ providers, t3: null, subscriptions: [], canRun: () => true }).map((p) => p.providerInstanceId);
    };
    expect(await ids()).toEqual(['codex']);
    // Only the first of the two reasons: T3 has not looked yet.
    answer.providers[1].constraints = constraints.slice(0, 1);
    expect(await ids()).toEqual(['codex', 'claudeAgent']);

    studioSettings();
    const named = plans({ ...claude, instanceId: 'studio', ...notFound }, codex);
    expect(named).toMatchObject([
      { providerInstanceId: 'studio', displayName: 'Studio Max', quota: { healthy: false, note: 'T3 cannot find its program' } },
      { providerInstanceId: 'codex' },
    ]);
  });

  it('and the ones the person set up are left out while they are off in T3, as there, except the one tidying runs on', () => {
    // T3 keeps the switch in its settings file and says it in its answer. One of the two is enough.
    for (const [written, said] of [[{ enabled: false }, off], [{}, off], [{ enabled: false }, {}]]) {
      studioSettings(written);
      const answer = [{ ...claude, instanceId: 'studio', ...said }, { ...codex, ...off }];
      expect(plans(...answer)).toEqual([]);
      const [plan, ...more] = plansWhile({ providerInstanceId: 'studio', model: 'claude-haiku-5-5', effort: 'low' }, ...answer);
      expect(more).toEqual([]);
      expect(plan).toMatchObject({ displayName: 'Studio Max', status: 'limited', quota: { healthy: false, note: 'Turned off in T3' } });
      expect(plan.recommendedModel).toBeTruthy();
    }
  });
});

describe('where a run on such a plan starts', () => {
  const home = (id = 'codex') => resolveProviderHomePath(config(), id);

  it('is the program and the sign-in folder T3 uses, with and without a settings file', () => {
    expect(home()).toEqual({ driver: 'codex', homePath: file('home', '.codex'), namedHome: null, binaryPath: 'codex' });
    expect(home('claudeAgent')).toMatchObject({ homePath: file('home', '.claude'), namedHome: null, binaryPath: 'claude' });
    settings({ providerInstances: { studio: { driver: 'claudeAgent' } }, telemetryTier: 'off' });
    expect(home()).toMatchObject({ homePath: file('home', '.codex') });
    // The drivers T3 leaves off until the person turns them on are no plans of its own.
    expect(home('antigravity')).toBeNull();
    expect(home('studio-two')).toBeNull();
  });

  it('is nowhere when the settings may say something else, so no other account is used', () => {
    for (const unclear of [
      '{ "providerInstances": ', // cut off while it was written
      { providerInstances: { codex: { enabled: true } } }, // no driver
      { providerInstances: [] },
      { providers: { codex: { homePath: '~/elsewhere' } } }, // the layout T3 rewrites when it starts
      { providerInstances: { codex: { driver: 'codex', enabled: false } } },
    ]) {
      settings(unclear);
      expect(home(), JSON.stringify(unclear)).toBeNull();
    }
    fs.rmSync(file('t3', 'settings.json'));
    fs.symlinkSync(file('elsewhere.json'), file('t3', 'settings.json'));
    expect(home()).toBeNull();
    fs.unlinkSync(file('t3', 'settings.json')); // rmSync of Node.js 24.0 leaves a link to nothing.
    expect(home()).not.toBeNull();
    // A folder T3 has not started in says nothing about T3.
    fs.rmSync(file('t3', 'environment-id'));
    expect(home()).toBeNull();
  });

  it('starts Codex as the person\'s own, naming no folder', async () => {
    fs.mkdirSync(file('bin'));
    fs.writeFileSync(file('bin', 'codex'), [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "fs.readFileSync(0, 'utf8');",
      "fs.writeFileSync(__dirname + '/started.json', JSON.stringify({ home: process.env.HOME, named: process.env.CODEX_HOME ?? null }));",
      "process.stdout.write('{\"ids\":[]}');",
    ].join('\n'), { mode: 0o700 });
    vi.stubEnv('PATH', file('bin') + path.delimiter + process.env.PATH);
    const run = await runStructuredLlm(config(), { provider: 'codex', model: 'gpt-5.6-mini', effort: 'low' }, 'made-up text',
      { type: 'object' }, z.object({ ids: z.array(z.string()) }));
    expect(run).toEqual({ ok: true, data: { ids: [] } });
    expect(JSON.parse(fs.readFileSync(file('bin', 'started.json'), 'utf8'))).toEqual({ home: file('home'), named: null });
  });
});

describe('a first setup with a T3 that nobody changed', () => {
  async function setup(t3: ReturnType<typeof t3Says> | null, connected: boolean) {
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
    vi.spyOn(built.environments, 'localProviderLimits').mockResolvedValue(t3);
    vi.spyOn(built.environments, 'localConnected').mockReturnValue(connected);
    const plansOnScreen = async () =>
      (await built.app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh: true } })).json().preview.maintenance;
    return { ...built, plansOnScreen };
  }

  it('lists its Codex plan, and a pick of it becomes the plan tidying runs on', async () => {
    const { app, plansOnScreen } = await setup(t3Says(codex, { ...claude, ...notFound }), true);
    try {
      const listed = await plansOnScreen();
      expect(listed).toMatchObject({ notes: [], profile: 'A', candidates: [{ providerInstanceId: 'codex', displayName: 'Codex' }] });
      expect(listed.candidates).toHaveLength(1);
      const [plan] = listed.candidates;
      const pick = { providerInstanceId: plan.providerInstanceId, model: plan.recommendedModel, effort: plan.recommendedEffort };
      const saved = await app.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        maintenanceModel: pick, maintenanceConsent: { plan: pick, profile: listed.profile }, currentStep: 5 } });
      const done = await app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: saved.json().state.version } });
      expect(done.statusCode).toBe(200);
      const { settings: saves } = (await app.inject({ method: 'GET', url: '/api/automation/settings' })).json();
      expect(saves).toMatchObject({ provider: 'codex', model: 'gpt-5.6', effort: 'medium', providerNote: null });
      expect((await plansOnScreen()).inUse).toEqual(pick);
    } finally {
      await app.close();
    }
  });

  it('gives Settings the same list, and asks T3 again only for Check again', async () => {
    const { app, environments, plansOnScreen } = await setup(t3Says(codex, { ...claude, ...notFound }), true);
    try {
      const read = async (query = '') => {
        const res = await app.inject({ method: 'GET', url: `/api/automation/plans${query}` });
        expect(res.headers['cache-control']).toBe('private, no-store');
        return res.json().plans;
      };
      const asked = vi.mocked(environments.localProviderLimits).mock.calls;
      const inSetup = await plansOnScreen();
      expect(inSetup.candidates).toHaveLength(1);
      expect(await read()).toEqual(inSetup);
      expect(asked).toHaveLength(1);
      await read('?fresh=1');
      expect(asked).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('gives the list where a person picks a plan the room in each, whatever program it runs', async () => {
    const usageLimits = { windows: [{ ...codex.usageLimits.windows[1], resetsAt: new Date(Date.now() + 3_600_000).toISOString() }] };
    const antigravity = { ...codex, instanceId: 'antigravity', driver: 'antigravity', displayName: 'Antigravity', usageLimits };
    const { app } = await setup(t3Says({ ...codex, usageLimits }, antigravity, { ...claude, ...notFound }), true);
    try {
      const res = await app.inject({ method: 'GET', url: '/api/providers/room' });
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.json().rooms).toMatchObject({
        codex: { headroomPct: 65, healthy: true }, antigravity: { headroomPct: 65, healthy: true },
        claudeAgent: { healthy: false, note: 'T3 cannot find its program' },
      });
    } finally {
      await app.close();
    }
  });

  const screens = async (cases: readonly (readonly [T3ProviderLimits[] | null, boolean, string[]])[], ids: string[]) => {
    for (const [answer, connected, notes] of cases) {
      const { app, plansOnScreen } = await setup(answer, connected);
      try {
        const listed = await plansOnScreen();
        expect(listed.notes).toEqual(notes);
        expect(listed.candidates.map((c: { providerInstanceId: string }) => c.providerInstanceId), JSON.stringify(notes)).toEqual(ids);
      } finally {
        await app.close();
      }
    }
  };

  it('never says there is no plan while T3 is not connected or does not answer', async () => {
    await screens([
      [null, false, [T3_NOT_CONNECTED.none]],
      [null, true, [T3_NO_ANSWER.none]],
      // T3 always names the drivers it knows, so nothing at all is an answer nobody could read.
      [[], true, [T3_NO_ANSWER.none]],
      [t3Says({ ...codex, ...notFound }), true, []],
    ], []);
  });

  it('says so above the plans its files name, which are not all it has', async () => {
    studioSettings();
    await screens([[null, false, [T3_NOT_CONNECTED.some]], [null, true, [T3_NO_ANSWER.some]]], ['studio']);
    await screens([[t3Says({ ...claude, instanceId: 'studio' }, codex), true, []]], ['codex', 'studio']);
  });

  it('says that T3\'s settings file could not be read when that is what keeps its plans from running', async () => {
    fs.symlinkSync(file('elsewhere.json'), file('t3', 'settings.json'));
    await screens([[t3Says(codex), true, [T3_SETTINGS_UNREAD]], [null, true, [T3_SETTINGS_UNREAD]]], []);
  });
});

describe('reading the plans', () => {
  const entry: ProviderCatalogEntry = {
    providerInstanceId: 'studio', driver: 'claudeAgent', displayName: 'Studio Max', shortBadge: 'SM', accentColor: null,
    enabled: true, status: 'unknown', models: [{ id: 'm', label: 'M', options: [] }],
  };

  it('gives T3\'s own answer to the list, and says out of room even with no numbers', async () => {
    const t3 = t3Says(codex);
    const asked: unknown[] = [];
    const planner = new MaintenancePlanner({
      getCatalog: async (fresh, answer) => { asked.push([fresh, answer]); return { live: true, providers: [entry] }; },
      t3Limits: async () => t3, canRun: () => true,
      listSubscriptions: () => [{ providerId: 'studio', quotaExhausted: true, fiveHourPct: null, sevenDayPct: null, state: 'limited' } as never],
    });
    const { candidates: [plan] } = await planner.candidates({ fresh: true });
    expect(asked).toEqual([[true, t3]]);
    expect(plan.quota).toMatchObject({ exhausted: true, healthy: false, headroomPct: null, note: null });
  });

  const [session, week] = codex.usageLimits.windows;
  /** Out of room until 12:00, and 35% of the week used until the 4th. */
  const fullUntilNoon = { ...codex, usageLimits: { windows: [{ ...session, usedPercent: 100 }, week] } };

  it('keeps the plans T3 named last while it does not answer, however long ago, and says that they may be out of date', async () => {
    studioSettings();
    let now = Date.parse('2026-08-01T10:00:00.000Z');
    let profile = 'A';
    let t3: T3ProviderLimits[] | null = t3Says(fullUntilNoon, { ...claude, instanceId: 'studio', auth: { status: 'unauthenticated' } });
    const planner = new MaintenancePlanner({
      getCatalog: readCatalog, t3Limits: async () => t3, t3Connected: () => true, canRun, listSubscriptions: () => [], now: () => now, profile: () => profile,
    });
    const read = async (at: string, fresh: boolean) => {
      now = Date.parse(at);
      const { candidates, notes, live } = await planner.candidates({ fresh });
      const rooms = Object.fromEntries(candidates.map((c) => [c.providerInstanceId, c.quota.note ?? c.quota.headroomPct]));
      return { rooms, notes, live };
    };
    const signedOut = { studio: 'Signed out in T3' };
    const asked = { rooms: { ...signedOut, codex: 0 }, notes: [], live: true };
    expect(await read('2026-08-01T10:00:00.000Z', false)).toEqual(asked);
    t3 = null;
    const silent = { notes: [T3_NO_ANSWER.some], live: false };
    expect(await read('2026-08-01T10:00:20.000Z', true)).toEqual({ ...asked, ...silent });
    // Nobody asked T3 again: its answer from just before still counts as its own.
    expect(await read('2026-08-01T10:00:40.000Z', false)).toEqual(asked);
    // An hour later T3's own Codex is still there, and still out of room. A window that has reset says nothing.
    expect(await read('2026-08-01T11:00:00.000Z', true)).toEqual({ ...asked, ...silent });
    expect(await read('2026-08-01T13:00:00.000Z', true)).toEqual({ rooms: { ...signedOut, codex: 65 }, ...silent });
    expect(await read('2026-08-05T10:00:00.000Z', false)).toEqual({ rooms: { ...signedOut, codex: 'No usage reading yet' }, ...silent });
    // Nor does T3 when it answers with nothing at all, and another profile's last word is not this one's.
    t3 = [];
    expect(await read('2026-08-05T10:00:00.000Z', true)).toMatchObject({ rooms: signedOut, live: false });
    profile = 'B';
    expect(await read('2026-08-05T10:00:00.000Z', true)).toEqual({ rooms: { studio: 'No usage reading yet' }, ...silent });
    t3 = t3Says({ ...claude, instanceId: 'studio' });
    expect(await read('2026-08-05T10:00:00.000Z', true)).toEqual({ rooms: { studio: 'No usage reading yet' }, notes: [], live: true });
  });

  it('asks T3 about a plan added to its settings since its last answer, and once about one it never names', async () => {
    let t3: T3ProviderLimits[] | null = t3Says(codex);
    let asked = 0;
    const start = () => new MaintenancePlanner({
      getCatalog: readCatalog, t3Limits: async () => { asked += 1; return t3; }, t3Connected: () => true, canRun, listSubscriptions: () => [], now: () => AT,
    });
    let planner = start();
    const rooms = async () => Object.fromEntries((await planner.candidates()).candidates.map((c) => [c.providerInstanceId, c.quota.note ?? c.quota.headroomPct]));
    expect(await rooms()).toEqual({ codex: 65 });
    studioSettings();
    t3 = t3Says({ ...claude, instanceId: 'studio', auth: { status: 'unauthenticated' } }, codex);
    expect(await rooms()).toEqual({ studio: 'Signed out in T3', codex: 65 });
    expect(await rooms()).toEqual({ studio: 'Signed out in T3', codex: 65 });
    expect(asked).toBe(2);
    const instance = { driver: 'claudeAgent', config: { homePath: file('home', 'studio') } };
    settings({ providerInstances: { studio: instance, side: instance } });
    for (let i = 0; i < 3; i += 1) expect(await rooms()).toMatchObject({ side: 'No usage reading yet' });
    expect(asked).toBe(3);
    // Not after a press of Check again that T3 left without an answer either.
    const named = t3;
    t3 = null;
    await planner.candidates({ fresh: true });
    await rooms();
    expect(asked).toBe(4);
    // An answer T3 gave in the same read needs no second one.
    [t3, planner] = [named, start()];
    await rooms();
    await rooms();
    expect(asked).toBe(5);
  });

  it('takes a list T3 gives another way over what it said last, once it is no longer connected', async () => {
    let t3: T3ProviderLimits[] | null = t3Says(codex);
    let another = true;
    const planner = new MaintenancePlanner({
      getCatalog: async (fresh, answer) => !answer && another ? { live: true, providers: [entry] } : readCatalog(fresh, answer),
      t3Limits: async () => t3, t3Connected: () => t3 !== null, canRun: () => true, listSubscriptions: () => [],
    });
    const read = async () => {
      const { candidates, notes, live } = await planner.candidates({ fresh: true });
      return { ids: candidates.map((c) => c.providerInstanceId), notes, live };
    };
    expect(await read()).toEqual({ ids: ['codex'], notes: [], live: true });
    t3 = null;
    expect(await read()).toEqual({ ids: ['studio'], notes: [], live: true });
    another = false;
    expect(await read()).toEqual({ ids: ['codex'], notes: [T3_NOT_CONNECTED.some], live: false });
  });

  it('"Check again" starts its own read, and an older answer that comes later does not replace it', async () => {
    const answers: ((models: string[]) => void)[] = [];
    const client = { callTool: () => new Promise((resolve) => {
      answers.push((models) => resolve({ ok: true, data: { providers: [{ providerInstanceId: 'studio', driverKind: 'claudeAgent', models }] } }));
    }) };
    const service = new ProviderCatalogService(config(), client as never, 60_000);
    const store = new Store(':memory:');
    const models = async (read: ReturnType<typeof service.getCatalog>) => (await read).providers[0]?.models.map((m) => m.id);
    const before = service.getCatalog(store);
    const joined = service.getCatalog(store);
    const again = service.getCatalog(store, { forceRefresh: true });
    expect(answers).toHaveLength(2);
    answers[1](['new']);
    expect(await models(again)).toEqual(['new']);
    answers[0](['old']);
    expect(await models(before)).toEqual(['new']);
    expect(await models(joined)).toEqual(['new']);
    expect(await models(service.getCatalog(store))).toEqual(['new']);
    expect(answers).toHaveLength(2);
  });
});

describe('a run while T3 is not there to name its plans', () => {
  const codexPick = { provider: 'codex', model: 'gpt-5.6-mini', effort: 'low' };
  /** Tidying as after a restart with T3 down: the plans come from T3's files, and `plan` is the person's pick. */
  function tidying(plan: { provider: string; model: string; effort: string | null } | null) {
    studioSettings();
    const store = new Store(':memory:');
    const runtime = { ...loadConfig(), t3DataDir: file('t3') };
    let t3: T3ProviderLimits[] | null = null;
    const planner = new MaintenancePlanner({
      getCatalog: readCatalog, t3Limits: async () => t3, t3TtlMs: 0, listSubscriptions: () => [], canRun,
      now: () => Date.parse('2026-08-01T10:00:00.000Z'),
    });
    const automation = new AutomationService(store, runtime, () => ({}) as never, planner);
    if (plan) automation.update(plan, { profile: 'A' });
    return { automation, store, answers: (next: T3ProviderLimits[] | null) => { t3 = next; } };
  }

  it('stays on the Codex plan T3 has by itself, though T3\'s files name only another plan', async () => {
    const { automation, store, answers } = tidying(codexPick);
    expect(await automation.choosePlan()).toEqual(codexPick);
    expect(automation.settings.providerNote).toBeNull();
    expect(store.getCardById(PLAN_CARD_ID)).toBeNull();
    // Once T3 answers, its word on the plan counts again.
    answers(t3Says({ ...claude, instanceId: 'studio' }, { ...codex, ...signedOut }));
    expect(await automation.choosePlan()).toMatchObject({ provider: 'studio' });
    expect(automation.settings.providerNote).toMatch(/^Codex is signed out in T3, so tidying used Studio Max this time\./);
  });

  it('moves on from a plan the person had named there and took out, which the files do show', async () => {
    const { automation } = tidying({ ...codexPick, provider: 'northwind' });
    expect(await automation.choosePlan()).toMatchObject({ provider: 'studio' });
    expect(automation.settings.providerNote).toMatch(/is no longer in T3/);
  });

  it('stays on the model picked on a plan its files name, though they do not name that model', async () => {
    const pick = { provider: 'studio', model: 'claude-next', effort: null };
    const { automation, answers } = tidying(pick);
    expect(await automation.choosePlan()).toEqual(pick);
    expect(automation.settings.providerNote).toBeNull();
    // T3 itself says which models the plan has.
    answers(t3Says({ ...claude, instanceId: 'studio' }, codex));
    expect(await automation.choosePlan()).toMatchObject({ provider: 'codex' });
    expect(automation.settings.providerNote).toMatch(/^Studio Max no longer offers the saved model, so tidying used Codex this time\./);
  });

  it('says that the picked plan is off in T3 when that is why another one is used', async () => {
    const { automation, answers } = tidying({ provider: 'studio', model: 'claude-haiku-5-5', effort: 'low' });
    studioSettings({ enabled: false });
    answers(t3Says({ ...claude, instanceId: 'studio', ...off }, codex));
    expect(await automation.choosePlan()).toMatchObject({ provider: 'codex' });
    expect(automation.settings.providerNote).toMatch(/^Studio Max is turned off in T3, so tidying used Codex this time\./);
    studioSettings();
    answers(t3Says({ ...claude, instanceId: 'studio' }, codex));
    expect(await automation.choosePlan()).toMatchObject({ provider: 'studio' });
    expect(automation.settings.providerNote).toBeNull();
  });

  it('offers the plan T3 named last, without telling how much was left on it then', async () => {
    const { automation, store, answers } = tidying(null);
    answers(t3Says(codex));
    await automation.choosePlan();
    expect(store.getCardById(PICK_CARD_ID)?.body).toContain('Codex has the most room (65% left)');
    answers(null);
    await automation.choosePlan();
    expect(automation.settings.suggestedPlan).toMatchObject({ provider: 'codex' });
    expect(store.getCardById(PICK_CARD_ID)?.body).toContain('Codex is signed in and ready');
  });
});
