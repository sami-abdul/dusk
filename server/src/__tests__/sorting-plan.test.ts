import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { MaintenanceModelConfig } from '@dusk/shared';
import { createApp } from '../index.js';
import type { Store } from '../db.js';
import { OnboardingStore } from '../onboarding/store.js';
import { AutomationService } from '../services/automation.js';
import { sortingPlan } from '../services/sorting-plan.js';
import type { RuntimeConfig } from '../types.js';
import { FoundWorkstreams } from '../workstreams/found/service.js';

// Names of the person's work go to a plan only when the page said so beside the button that picked it.
// Each case goes through the routes setup and Settings use. Nothing real is read: the T3 folder and the
// database are throwaway, and the program of the plans only exits.
let root: string;
const file = (...parts: string[]) => path.join(root, ...parts);
const t3Names = (profile: string) => fs.writeFileSync(file('t3', 'environment-id'), profile);

const studio: MaintenanceModelConfig = { providerInstanceId: 'studio', model: 'm', effort: null };
const dana: MaintenanceModelConfig = { providerInstanceId: 'dana', model: 'm', effort: null };
/** What a page of this build saves with a plan, and what one of an earlier build saves. */
const agreed = (plan: MaintenanceModelConfig) => ({ maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A', sorting: true } });
const agreedEarlier = (plan: MaintenanceModelConfig) => ({ maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A' } });

let server: FastifyInstance;
let store: Store;
let config: RuntimeConfig;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-sorting-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  fs.mkdirSync(file('t3'));
  fs.writeFileSync(file('plan-cli'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const plan = (name: string) => {
    fs.mkdirSync(file('homes', name), { recursive: true });
    return { driver: 'claudeAgent', config: { homePath: file('homes', name), binaryPath: file('plan-cli') } };
  };
  fs.writeFileSync(file('t3', 'settings.json'), JSON.stringify({ providerInstances: { studio: plan('studio'), dana: plan('dana') } }));
  t3Names('A');
  const built = await createApp({
    dbPath: ':memory:', uploadsDir: file('uploads'), disableTimer: true, webDistDir: file('not-built'),
    configOverride: {
      host: '127.0.0.1', apiToken: null, t3DataDir: file('t3'), t3CliBin: file('no-cli'), t3HistoryBin: file('no-history'),
      vaultDir: '', wattsonDir: '', t3WatchEntry: '', linearEnvFile: '', planeEnvFile: '',
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32), env: {} },
  });
  vi.spyOn(built.environments, 'registerLocal').mockResolvedValue(undefined);
  ({ app: server, store, config } = built);
});

afterEach(async () => {
  await server.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

/** Read by services made anew, as after a restart, so only what was saved can answer. */
const mayPlanSort = (runtime = config) => sortingPlan({
  config: runtime, onboarding: new OnboardingStore(store), automation: new AutomationService(store, runtime, () => ({}) as never),
});

async function send(method: 'PATCH' | 'POST', url: string, payload: object) {
  const answer = await server.inject({ method, url, payload });
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json();
}

async function setup(patch: object) {
  const { version } = new OnboardingStore(store).read();
  return (await send('PATCH', '/api/onboarding/state', { ...patch, ...(version > 0 ? { expectedVersion: version } : {}) })).state;
}

const finish = (body: object = {}) =>
  send('POST', '/api/onboarding/complete', { expectedVersion: new OnboardingStore(store).read().version, ...body });
const settings = async (patch: object) => (await send('PATCH', '/api/automation/settings', patch)).settings;
const pickInSettings = ({ providerInstanceId, model, effort }: MaintenanceModelConfig, extra: object = {}) =>
  settings({ provider: providerInstanceId, model, effort, profile: 'A', ...extra });

describe('the plan that may sort the work', () => {
  it('is the one agreed to in setup, from the press on, and after setup', async () => {
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
    const state = await setup({ ...agreed(studio), currentStep: 5 });
    expect(state.preferences.maintenanceConsent).toEqual({ plan: studio, profile: 'A', sorting: true });
    expect(mayPlanSort()).toEqual({ plan: studio, profile: 'A' });
    // Back to the plan's step, where the person picks another one.
    await setup(agreed(dana));
    expect(mayPlanSort()).toEqual({ plan: dana, profile: 'A' });
    await finish();
    expect(mayPlanSort()).toEqual({ plan: dana, profile: 'A' });
  });

  it('is none once the person goes on without a plan in setup', async () => {
    await setup(agreed(studio));
    await setup({ maintenanceModel: null, maintenanceConsent: null });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
  });

  it('is none once the person skips the rest of setup, also when another window with setup finishes after that', async () => {
    const { version } = await setup(agreed(studio));
    await finish({ skipped: true });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
    // That window takes over what setup holds by now, and its next press finishes with that.
    const late = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version } });
    expect(late.statusCode).toBe(409);
    expect(late.json().state.preferences).toMatchObject({ maintenanceModel: null, maintenanceConsent: null });
    await finish();
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
  });

  it('is none on an agreement that did not say it, until one press in Settings', async () => {
    await setup(agreedEarlier(studio));
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
    await finish();
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
    // Tidying itself goes on with the plan as before.
    const inUse = (await server.inject({ method: 'GET', url: '/api/automation/settings' })).json().settings;
    expect(inUse).toMatchObject({ provider: 'studio', model: 'm', sorting: false });

    expect(await pickInSettings(studio, { sorting: true })).toMatchObject({ provider: 'studio', sorting: true });
    expect(mayPlanSort()).toEqual({ plan: studio, profile: 'A' });
  });

  it('is the one picked in Settings since, while setup with another one is still open, and after it', async () => {
    const { version } = await setup(agreed(studio));
    await pickInSettings(dana, { sorting: true });
    expect(mayPlanSort()).toEqual({ plan: dana, profile: 'A' });
    // The window with setup hears of it at its next save, and finishing does not bring the first plan back.
    const late = await server.inject({ method: 'PATCH', url: '/api/onboarding/state', payload: { currentStep: 5, expectedVersion: version } });
    expect(late.statusCode).toBe(409);
    expect(late.json().state.preferences).toMatchObject({ maintenanceModel: dana, maintenanceConsent: { plan: dana, profile: 'A', sorting: true } });
    await finish();
    expect(mayPlanSort()).toEqual({ plan: dana, profile: 'A' });
  });

  it('is none while setup is open and an earlier build\'s window saved another plan in Settings, or took it away', async () => {
    await setup(agreed(studio));
    await pickInSettings(dana);
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
    await setup(agreed(studio));
    await settings({ provider: '', model: '', effort: null, profile: 'A' });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
  });

  it('is the one picked in Settings since, also for a setup window that is open after another one skipped setup', async () => {
    await finish({ skipped: true });
    const { version } = await setup(agreed(studio));
    await pickInSettings(dana, { sorting: true });
    const late = await server.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version } });
    expect(late.statusCode).toBe(409);
    await finish();
    expect(mayPlanSort()).toEqual({ plan: dana, profile: 'A' });
  });

  it('stays agreed to in setup when a window of an earlier build saves the same plan in Settings', async () => {
    await setup(agreed(studio));
    expect(await pickInSettings({ ...studio, effort: 'high' })).toMatchObject({ provider: 'studio', effort: 'high', sorting: false });
    expect(mayPlanSort()).toEqual({ plan: { ...studio, effort: 'high' }, profile: 'A' });
    await finish();
    expect(mayPlanSort()).toEqual({ plan: { ...studio, effort: 'high' }, profile: 'A' });
  });

  it('is not agreed to under another T3 profile by what setup was told under the first', async () => {
    await setup(agreed(studio));
    t3Names('B');
    await pickInSettings(studio, { profile: 'B' });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
  });

  it('leaves an open setup window its version while Settings says nothing new', async () => {
    const { version } = await setup(agreed(studio));
    await pickInSettings(studio, { sorting: true });
    await settings({ intervalMinutes: 60 });
    expect(new OnboardingStore(store).read().version).toBe(version);
  });

  it('stays through a change of its level and of anything that is no plan', async () => {
    await pickInSettings(studio, { sorting: true });
    await settings({ intervalMinutes: 60 });
    expect(await settings({ effort: 'high', profile: 'A' })).toMatchObject({ effort: 'high', sorting: true });
    expect(mayPlanSort()).toEqual({ plan: { ...studio, effort: 'high' }, profile: 'A' });
  });

  it('is none after a window of an earlier build saved another plan, also when that one saves the first again', async () => {
    await pickInSettings(studio, { sorting: true });
    expect(await pickInSettings(dana)).toMatchObject({ provider: 'dana', sorting: false });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
    expect(await pickInSettings(studio)).toMatchObject({ provider: 'studio', sorting: false });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
  });

  /** What an earlier build, which knows nothing of the mark, leaves behind when a plan is picked there. */
  const pickInEarlierBuild = ({ providerInstanceId: provider, model, effort }: MaintenanceModelConfig) => {
    store.setMeta('automation_settings', JSON.stringify({ provider, model, effort }));
    store.setMeta('automation_plan_chosen', JSON.stringify({ provider, model, profile: 'A' }));
  };

  it('is none when an earlier build picked another plan since', async () => {
    await pickInSettings(studio, { sorting: true });
    pickInEarlierBuild(dana);
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
    // Nor when a window which that build left open saves the first plan again in this one.
    const again = new AutomationService(store, config, () => {});
    expect(again.update({ provider: 'studio', model: 'm', effort: null }, { profile: 'A' })).toMatchObject({ provider: 'studio', sorting: false });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
  });

  it('stays none when that build picks the first plan again, after this one had started in between', async () => {
    await pickInSettings(studio, { sorting: true });
    pickInEarlierBuild(dana);
    new AutomationService(store, config, () => {});
    pickInEarlierBuild(studio);
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
  });

  it('is none after the plan was cleared', async () => {
    await pickInSettings(studio, { sorting: true });
    await settings({ provider: '', model: '', effort: null, profile: 'A' });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
    await pickInSettings(studio);
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
  });

  it('is none while tidying is off or paused', async () => {
    await pickInSettings(studio, { sorting: true });
    await settings({ enabled: false });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'off' });
    await settings({ enabled: true });
    expect(mayPlanSort()).toEqual({ plan: studio, profile: 'A' });
    // This inbox belongs to another T3 profile than the one in the folder.
    expect(mayPlanSort({ ...config, t3BoundEnvironmentId: 'B' })).toEqual({ plan: null, why: 'off' });
  });

  it('is none where there is no T3, whatever tidying is set to, and is asked for once there is one', async () => {
    fs.rmSync(file('t3', 'environment-id'));
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_t3' });
    await settings({ enabled: false });
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_t3' });
    await settings({ enabled: true });
    t3Names('A');
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
    // Dusk was connected to it, and it is gone: that is not somebody who never had one.
    fs.rmSync(file('t3', 'environment-id'));
    expect(mayPlanSort({ ...config, t3BoundEnvironmentId: 'A' })).not.toHaveProperty('why', 'no_t3');
  });

  it('is asked for anew under another T3 profile', async () => {
    await setup(agreed(studio));
    t3Names('B');
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
    t3Names('A');
    await finish();
    t3Names('B');
    expect(mayPlanSort()).toEqual({ plan: null, why: 'no_plan' });
    t3Names('A');
    expect(mayPlanSort()).toEqual({ plan: studio, profile: 'A' });
  });

  it('goes with a pick made before T3 named its profile', async () => {
    fs.rmSync(file('t3', 'environment-id'));
    const local = { plan: studio, profile: 'local', sorting: true };
    await setup({ maintenanceModel: studio, maintenanceConsent: local });
    expect(mayPlanSort()).toEqual({ plan: studio, profile: 'local' });
    await finish();
    t3Names('A');
    expect(mayPlanSort()).toEqual({ plan: studio, profile: 'A' });
    expect(mayPlanSort()).toEqual({ plan: studio, profile: 'A' });
  });

  it('is none when a pick that did not say it was made while T3 had no name for the profile', async () => {
    await pickInSettings(studio, { sorting: true });
    fs.rmSync(file('t3', 'environment-id'));
    await pickInSettings(studio, { profile: 'local' });
    t3Names('A');
    expect(mayPlanSort()).toEqual({ plan: null, why: 'not_agreed' });
  });
});

describe('the messages about the work', () => {
  const named = (plan: MaintenanceModelConfig) => ({ maintenanceModel: plan, maintenanceConsent: { plan, profile: 'A', sorting: true, messages: true } });
  /** Read by a service made anew, as above. */
  const areRead = () => new AutomationService(store, config, () => ({}) as never).settings.tasks.find(({ id }) => id === 'read_messages')!.enabled;

  it('are read once a setup that named them is over', async () => {
    const state = await setup(named(studio));
    expect(state.preferences.maintenanceConsent).toEqual({ plan: studio, profile: 'A', sorting: true, messages: true });
    expect(areRead()).toBe(false);
    await finish();
    expect(areRead()).toBe(true);
  });

  it('are not read on an agreement that did not name them, nor on a pick in Settings, until their switch is turned on', async () => {
    await setup(agreed(studio));
    await finish();
    expect(areRead()).toBe(false);
    await pickInSettings(dana, { sorting: true });
    expect(areRead()).toBe(false);
    await settings({ tasks: { read_messages: true } });
    expect(areRead()).toBe(true);
    // The switch speaks of the picked plan, whichever that is.
    await pickInSettings(studio, { sorting: true });
    expect(areRead()).toBe(true);
  });

  it('stay unread for whoever turned them off, also after another setup', async () => {
    await setup(named(studio));
    await finish();
    await settings({ tasks: { read_messages: false } });
    await setup(named(dana));
    await finish();
    expect(mayPlanSort()).toEqual({ plan: dana, profile: 'A' });
    expect(areRead()).toBe(false);
  });

  it('are not read without a plan, whatever setup had named before', async () => {
    await setup(named(studio));
    await finish({ skipped: true });
    expect(areRead()).toBe(false);
  });
});

describe('the list of workstreams', () => {
  /** Which plan might sort each time that the list heard of a change. */
  let heard: (string | null)[];
  beforeEach(() => {
    heard = [];
    vi.spyOn(FoundWorkstreams.prototype, 'sorterChanged').mockImplementation(() => { heard.push(mayPlanSort().plan?.providerInstanceId ?? null); });
  });

  it('hears of the agreement in setup, once for each plan', async () => {
    await setup({ currentStep: 4 });
    expect(heard).toEqual([]);
    await setup({ ...agreed(studio), currentStep: 5 });
    expect(heard).toEqual(['studio']);
    // Nothing that follows is another pick: another choice, and the end of setup.
    await setup({ currentStep: 7 });
    await finish();
    expect(heard).toEqual(['studio']);
    await setup(agreed(dana));
    await finish();
    expect(heard).toEqual(['studio', 'dana']);
  });

  it('hears of another model or level of the plan, since the one before may be gone', async () => {
    await pickInSettings(studio, { sorting: true });
    await settings({ model: 'other', profile: 'A' });
    await settings({ effort: 'high', profile: 'A' });
    await settings({ intervalMinutes: 60 });
    expect(heard).toEqual(['studio', 'studio', 'studio']);
  });

  it('hears of the press in Settings, and when tidying is turned off and on again', async () => {
    // Until the press the plan may not sort, for another reason than before.
    await pickInSettings(studio);
    await pickInSettings(studio, { sorting: true });
    expect(heard).toEqual([null, 'studio']);
    await settings({ enabled: false });
    await settings({ enabled: true });
    expect(heard).toEqual([null, 'studio', null, 'studio']);
  });

  it('hears of an agreement under another T3 profile, also when the plan has the same ID there', async () => {
    await pickInSettings(studio, { sorting: true });
    t3Names('B');
    await pickInSettings(studio, { sorting: true, profile: 'B' });
    expect(heard).toEqual(['studio', 'studio']);
  });

  it('hears nothing when T3 names its profile', async () => {
    fs.rmSync(file('t3', 'environment-id'));
    await pickInSettings(studio, { sorting: true, profile: 'local' });
    t3Names('A');
    await settings({ intervalMinutes: 60 });
    expect(heard).toEqual(['studio']);
  });

  it('hears of no plan on an agreement that did not say it, or without one', async () => {
    await setup(agreedEarlier(studio));
    await setup({ maintenanceModel: null, maintenanceConsent: null });
    await finish();
    expect(heard).toEqual([null, null]);
  });
});
