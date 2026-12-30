import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultOnboardingPreferences, mergePreferences, PICK_PLAN } from '@dusk/shared';
import { createApp } from '../index.js';
import { Store } from '../db.js';
import { coercePreferences } from '../onboarding/store.js';
import { AutomationService, PICK_CARD_ID, PLAN_CARD_ID } from '../services/automation.js';
import { MaintenancePlanner } from '../services/maintenance-plans.js';
import { ProviderCatalogService } from '../services/provider-catalog.js';

// Consent from setup names the plan and the T3 profile that were on screen when Import was pressed.
// Finishing setup records the pick only while both still hold. Nothing real is read: the T3 folder,
// settings and database are throwaway, and the provider CLIs never run.
let root: string;
const file = (...parts: string[]) => path.join(root, ...parts);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-consent-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A T3 folder for profile `id` with two plans whose CLI does not exist. */
function t3Folder(dir: string, id: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'environment-id'), id);
  const instances: Record<string, unknown> = {};
  for (const name of ['first', 'second']) {
    fs.mkdirSync(path.join(dir, 'homes', name), { recursive: true });
    instances[name] = { driver: 'claudeAgent', config: { homePath: path.join(dir, 'homes', name), binaryPath: path.join(dir, 'provider-cli') } };
  }
  // Present so the plans count as runnable. Leave a marker if anything asks a model.
  fs.writeFileSync(path.join(dir, 'provider-cli'), '#!/bin/sh\ntouch "$0.asked"\nexit 1\n', { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ providerInstances: instances }));
}

async function app(dbPath = ':memory:') {
  t3Folder(file('t3'), 'A');
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  const built = await createApp({
    dbPath, uploadsDir: file('uploads'), disableTimer: true, webDistDir: file('not-built'),
    configOverride: {
      host: '127.0.0.1', apiToken: null, t3DataDir: file('t3'), t3CliBin: file('no-cli'), t3HistoryBin: file('no-history'),
      vaultDir: '', wattsonDir: '', t3WatchEntry: '', linearEnvFile: '', planeEnvFile: '',
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32), env: {} },
  });
  vi.spyOn(built.environments, 'registerLocal').mockResolvedValue(undefined);
  return built;
}

const first = { providerInstanceId: 'first', model: 'm', effort: null };
const second = { providerInstanceId: 'second', model: 'm', effort: null };

describe('consent names the plan and the T3 profile on screen', () => {
  it('the scan names the T3 profile its plans were read under', async () => {
    const { app: server } = await app();
    try {
      const scan = await server.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: {} });
      expect(scan.statusCode).toBe(200);
      expect(scan.json().preview.maintenance.profile).toBe('A');
    } finally {
      await server.close();
    }
  });

  it('records the pick when the plan and the profile still match at finish', async () => {
    const { app: server, store } = await app();
    try {
      const save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        maintenanceModel: first, maintenanceConsent: { plan: first, profile: 'A' }, currentStep: 4 } });
      expect(save.statusCode).toBe(200);
      expect(save.json().state.preferences.maintenanceConsent).toEqual({ plan: first, profile: 'A' });
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: save.json().state.version } });
      expect(finish.statusCode).toBe(200);
      expect(JSON.parse(store.getMeta('automation_plan_chosen')!)).toMatchObject({ provider: 'first', model: 'm', profile: 'A' });
    } finally {
      await server.close();
    }
  });

  it('records nothing when the T3 profile was replaced between Import and finishing', async () => {
    const { app: server, store } = await app();
    try {
      const save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        maintenanceModel: first, maintenanceConsent: { plan: first, profile: 'A' }, currentStep: 4 } });
      fs.renameSync(file('t3'), file('retired'));
      t3Folder(file('t3'), 'B');
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: {
        expectedVersion: save.json().state.version, preferences: save.json().state.preferences } });
      expect(finish.statusCode).toBe(200);
      expect(store.getMeta('automation_plan_chosen')).toBeFalsy();
      expect(JSON.parse(store.getMeta('automation_settings')!).provider).toBe('');
    } finally {
      await server.close();
    }
  });

  it('records nothing when another window changed the plan after this one agreed', async () => {
    const { app: server, store } = await app();
    try {
      // Window two picks the second plan; window one's retry carries consent to the first plan only.
      let save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { maintenanceModel: second } });
      save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        maintenanceConsent: { plan: first, profile: 'A' }, currentStep: 4, expectedVersion: save.json().state.version } });
      expect(save.statusCode).toBe(200);
      expect(save.json().state.preferences.maintenanceModel).toEqual(second);
      expect(save.json().state.preferences.maintenanceConsent).toBeNull();
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: save.json().state.version } });
      expect(finish.statusCode).toBe(200);
      expect(store.getMeta('automation_plan_chosen')).toBeFalsy();
    } finally {
      await server.close();
    }
  });

  it('reads a bare true or false, stored or sent by an older page, as no consent', async () => {
    expect(coercePreferences({ maintenanceModel: first, maintenanceConsent: true }).maintenanceConsent).toBeNull();
    expect(coercePreferences({ maintenanceModel: first, maintenanceConsent: { plan: first, profile: 'A' } }).maintenanceConsent)
      .toEqual({ plan: first, profile: 'A' });
    const { app: server, store } = await app();
    try {
      const save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        maintenanceModel: first, maintenanceConsent: true, currentStep: 4 } });
      expect(save.statusCode).toBe(200);
      expect(save.json().state.preferences.maintenanceConsent).toBeNull();
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: save.json().state.version } });
      expect(finish.statusCode).toBe(200);
      // Nothing is picked, so the next tidying pass raises the Needs You card that asks.
      expect(store.getMeta('automation_plan_chosen')).toBeFalsy();
      expect(JSON.parse(store.getMeta('automation_settings')!).provider).toBe('');
    } finally {
      await server.close();
    }
  });

  it('drops consent that names a plan other than the one saved', () => {
    const base = { ...defaultOnboardingPreferences(), maintenanceModel: second };
    expect(mergePreferences(base, { maintenanceConsent: { plan: first, profile: 'A' } }).maintenanceConsent).toBeNull();
    expect(mergePreferences(base, { maintenanceConsent: { plan: second, profile: 'A' } }).maintenanceConsent).toEqual({ plan: second, profile: 'A' });
    const agreed = mergePreferences(base, { maintenanceConsent: { plan: second, profile: 'A' } });
    expect(mergePreferences(agreed, { maintenanceModel: { ...second, effort: 'high' } }).maintenanceConsent).toBeNull();
  });

  it.each([false, true])('remembers a deliberate no through restart and scheduled tidying, earlier agreement %s', async (agreed) => {
    const db = file('inbox.sqlite');
    const chosen = vi.spyOn(AutomationService.prototype, 'choosePlan');
    let built = await app(db);
    const quiet = () => {
      expect(built.store.getMeta('automation_plan_chosen')).toBeFalsy();
      expect(built.store.getCardById(PICK_CARD_ID)).toBeFalsy();
      expect(built.store.getCardById(PLAN_CARD_ID)).toBeFalsy();
      expect(fs.existsSync(file('t3', 'provider-cli.asked'))).toBe(false);
    };
    try {
      const scan = await built.app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: {} });
      expect(scan.json().preview.maintenance.candidates).toHaveLength(2);
      if (agreed) {
        const save = await built.app.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
          maintenanceModel: first, maintenanceConsent: { plan: first, profile: 'A' }, currentStep: 4 } });
        expect(save.statusCode).toBe(200);
      }
      const answer = { maintenanceModel: null, maintenanceConsent: null, declinedPlan: true };
      const draft = await built.app.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        ...answer, currentStep: 4, expectedVersion: agreed ? 1 : 0 } });
      expect(draft.statusCode).toBe(200);
      const finish = await built.app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: {
        expectedVersion: draft.json().state.version } });
      expect(finish.json().state).toMatchObject({ status: 'completed', committedPreferences: answer });
      await Promise.all(chosen.mock.results.map(r => r.value));
      quiet();
      await built.app.close();
      built = await app(db);
      const restored = await built.app.inject({ method: 'GET', url: '/api/onboarding/state' });
      expect(restored.json().state).toMatchObject({ status: 'completed', committedPreferences: answer });
      const runs = vi.spyOn(AutomationService.prototype, 'run');
      await built.app.inject({ method: 'POST', url: '/api/automation/run', payload: {} });
      await (runs.mock.contexts[0] as AutomationService).run(undefined, true);
      quiet();
      const settings = await built.app.inject({ method: 'PATCH', url: '/api/automation/settings', payload: {
        provider: 'first', model: 'm', profile: 'A' } });
      expect(settings.json().settings.provider).toBe('first');
      const reset = await built.app.inject({ method: 'POST', url: '/api/onboarding/reset', payload: {} });
      const keep = await built.app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: {
        preferences: { maintenanceModel: null, maintenanceConsent: null }, expectedVersion: reset.json().state.version } });
      expect(keep.json().state.status).toBe('completed');
      const active = await built.app.inject({ method: 'GET', url: '/api/automation/settings' });
      expect(active.json().settings).toMatchObject({ provider: 'first', model: 'm' });
    } finally {
      await built.app.close();
    }
  });

  it.each(['Settings', 'finished setup'])('keeps a pick made in %s when the other window clears its draft', async (where) => {
    const { app: server } = await app();
    try {
      const started = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { currentStep: 4 } });
      const version = started.json().state.version;
      const picked = where === 'Settings'
        ? await server.inject({ method: 'PATCH', url: '/api/automation/settings', payload: { provider: 'first', model: 'm', profile: 'A' } })
        : await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version,
          preferences: { maintenanceModel: first, maintenanceConsent: { plan: first, profile: 'A' } } } });
      expect(picked.statusCode).toBe(200);
      const clear = { maintenanceModel: null, maintenanceConsent: null };
      const stale = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        ...clear, declinedPlan: true, expectedVersion: version } });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().state.preferences.maintenanceModel).toEqual(first);
      const keep = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: {
        preferences: clear, expectedVersion: stale.json().state.version } });
      expect(keep.json().state.committedPreferences).not.toHaveProperty('declinedPlan');
      const active = await server.inject({ method: 'GET', url: '/api/automation/settings' });
      expect(active.json().settings).toMatchObject({ provider: 'first', model: 'm' });
    } finally {
      await server.close();
    }
  });

  it('removes a plan put to use by a finish whose response was lost when the person goes back and says no', async () => {
    const db = file('inbox.sqlite');
    let built = await app(db);
    const settings = async () => (await built.app.inject({ method: 'GET', url: '/api/automation/settings' })).json().settings;
    try {
      const agreed = await built.app.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        maintenanceModel: first, maintenanceConsent: { plan: first, profile: 'A', sorting: true }, currentStep: 6 } });
      const version = agreed.json().state.version;
      await built.app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version } });
      expect((await settings()).provider).toBe('first');
      const answer = { maintenanceModel: null, maintenanceConsent: null, declinedPlan: true };
      const retry = await built.app.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { ...answer, expectedVersion: version } });
      expect(retry.statusCode).toBe(409);
      const finish = await built.app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: {
        preferences: answer, expectedVersion: retry.json().state.version } });
      expect(finish.json()).toMatchObject({ applied: true, state: { status: 'completed', committedPreferences: answer } });
      expect(await settings()).toMatchObject({ provider: '', model: '', sorting: false });
      await built.app.close();
      built = await app(db);
      expect(await settings()).toMatchObject({ provider: '', model: '' });
      await built.app.inject({ method: 'POST', url: '/api/automation/run', payload: {} });
      expect(fs.existsSync(file('t3', 'provider-cli.asked'))).toBe(false);
      expect(built.store.getCardById(PICK_CARD_ID)?.status).not.toBe('open');
    } finally {
      await built.app.close();
    }
  });

  it('keeps a no after Skip, a scheduled run and a restart without committing other choices', async () => {
    const db = file('inbox.sqlite');
    let built = await app(db);
    const runs = vi.spyOn(AutomationService.prototype, 'run');
    const check = async () => {
      await built.app.inject({ method: 'POST', url: '/api/automation/run', payload: {} });
      await (runs.mock.contexts.at(-1) as AutomationService).run(undefined, true);
      expect(built.store.getCardById(PICK_CARD_ID)?.status).not.toBe('open');
      expect(built.store.getCardById(PLAN_CARD_ID)?.status).not.toBe('open');
      expect(fs.existsSync(file('t3', 'provider-cli.asked'))).toBe(false);
    };
    try {
      const answer = { maintenanceModel: null, maintenanceConsent: null, declinedPlan: true };
      const draft = await built.app.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: {
        ...answer, currentStep: 5, alerts: { urgentFailures: false } } });
      expect(draft.statusCode).toBe(200);
      const skip = await built.app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { skipped: true } });
      expect(skip.json().state).toMatchObject({ status: 'skipped', preferences: answer, committedPreferences: null });
      await check();
      await built.app.close();
      built = await app(db);
      await check();
    } finally {
      await built.app.close();
    }
  });

  it('still asks when T3 had no plan to offer and one arrives later', async () => {
    const { app: server, store } = await app();
    try {
      const settings = file('t3', 'settings.json');
      fs.renameSync(settings, file('plans'));
      const scan = await server.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: {} });
      expect(scan.json().preview.maintenance.candidates).toEqual([]);
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: {
        preferences: { maintenanceModel: null, maintenanceConsent: null } } });
      expect(finish.json().state.status).toBe('completed');
      fs.renameSync(file('plans'), settings);
      await server.inject({ method: 'GET', url: '/api/automation/plans?fresh=1' });
      await server.inject({ method: 'POST', url: '/api/automation/run', payload: {} });
      expect(store.getCardById(PICK_CARD_ID)?.status).toBe('open');
      expect(fs.existsSync(file('t3', 'provider-cli.asked'))).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('asks in Needs You as soon as setup finishes without a pick, not at the next scheduled run', async () => {
    const { app: server, store } = await app();
    try {
      // The person left step 3 before the plans loaded, so nothing was agreed to.
      const save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { maintenanceModel: first, currentStep: 4 } });
      expect(store.getCardById('auto-health:pick-tidying-plan')).toBeFalsy();
      const finish = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: save.json().state.version } });
      expect(finish.statusCode).toBe(200);
      await vi.waitFor(() => expect(store.getCardById('auto-health:pick-tidying-plan')?.status).toBe('open'), { timeout: 3000 });
      expect(store.getMeta('automation_plan_chosen')).toBeFalsy();
    } finally {
      await server.close();
    }
  });

  it('gives the card a button to the place that holds the picker', async () => {
    const { app: server, store } = await app();
    try {
      const save = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { currentStep: 4 } });
      await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: save.json().state.version } });
      await vi.waitFor(() => expect(store.getCardById('auto-health:pick-tidying-plan')).toBeTruthy(), { timeout: 3000 });
      const card = store.getCardById('auto-health:pick-tidying-plan')!;
      expect(card.metadata.alert).toMatchObject({ fix: PICK_PLAN });
      expect(PICK_PLAN.to).toBe('tidying-plan');
      expect(card.body).not.toContain('Open Settings');
    } finally {
      await server.close();
    }
  });

  it('reads T3 again when the folder names another profile, rather than reuse the old one\'s answers', async () => {
    let profile = 'A';
    let limitReads = 0;
    const planner = new MaintenancePlanner({
      getCatalog: async () => ({ live: true, providers: [] }), listSubscriptions: () => [], problem: () => null,
      t3Limits: async () => {
        limitReads++;
        return [{ instanceId: 'first', driver: 'claudeAgent', enabled: true, status: 'ready', auth: 'authenticated', limits: null }];
      },
      profile: () => profile,
    });
    await planner.candidates();
    await planner.candidates();
    expect(limitReads).toBe(1);
    profile = 'B';
    await planner.candidates();
    expect(limitReads).toBe(2);

    t3Folder(file('t3'), 'A');
    let liveReads = 0;
    const client = { callTool: async () => {
      liveReads++;
      return { ok: true, data: { providers: [{ providerInstanceId: 'first', driverKind: 'claudeAgent', models: ['m'] }] } };
    } };
    const catalog = new ProviderCatalogService({ t3DataDir: file('t3') }, client as never, 60_000);
    const store = new Store(':memory:');
    await catalog.getCatalog(store);
    await catalog.getCatalog(store);
    expect(liveReads).toBe(1);
    fs.writeFileSync(file('t3', 'environment-id'), 'B');
    await catalog.getCatalog(store);
    expect(liveReads).toBe(2);
  });
});
