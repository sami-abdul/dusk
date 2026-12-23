import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { AutomationService, WAITING_NOTE } from '../services/automation.js';
import type { RuntimeConfig } from '../types.js';

// Nothing real is read: the T3 folder is throwaway, and the plans come from a stub.
let root: string;
const file = (...parts: string[]) => path.join(root, ...parts);
const profile = (id: string) => fs.writeFileSync(file('userdata', 'environment-id'), id);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-pick-profile-'));
  fs.mkdirSync(file('userdata'));
  fs.writeFileSync(file('userdata', 'settings.json'), JSON.stringify({ providerInstances: { first: { driver: 'codex', enabled: true } } }));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
  vi.stubEnv('T3CODE_HOME', root);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function config(): RuntimeConfig {
  return {
    ...loadConfig(root), t3DataDir: file('userdata'), t3HistoryBin: file('missing-reader'), t3CliBin: file('missing-cli'),
    vaultDir: '', wattsonDir: '', operatorNames: ['Operator'],
    workspaces: [{ id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [] } as never],
  };
}

const candidate = {
  providerInstanceId: 'first', recommendedModel: 'm', recommendedEffort: null, displayName: 'First', driver: 'codex',
  models: [{ id: 'm', label: 'm', options: [] }], quota: { healthy: true, headroomPct: 50, exhausted: false, note: null, source: 't3' },
};

describe('a plan offered under one T3 profile is never picked under another', () => {
  it('the offer names its profile, and is withdrawn once the folder names another', async () => {
    profile('A');
    const store = new Store(':memory:');
    const auto = new AutomationService(store, config(), () => ({}) as never, { candidates: async () => ({ candidates: [candidate], notes: [] }) } as never);
    await auto.choosePlan();
    expect(auto.settings).toMatchObject({ profile: 'A', suggestedPlan: { provider: 'first', profile: 'A' } });
    profile('B');
    expect(auto.settings).toMatchObject({ profile: 'B', suggestedPlan: null });
  });

  it('records no pick without the profile the plan came from', () => {
    profile('A');
    const auto = new AutomationService(new Store(':memory:'), config(), () => ({}) as never);
    expect(() => auto.update({ provider: 'first', model: 'm' })).toThrow();
    expect(auto.settings.provider).toBe('');
  });

  it('Settings refuses a pick whose profile is not the one on disk now, and saves none', async () => {
    profile('A');
    const server = await createApp({
      disableTimer: true, dbPath: ':memory:', uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: file('userdata'), t3HistoryBin: file('missing-reader'), t3CliBin: file('missing-cli'),
        vaultDir: root, apiToken: null, operatorNames: ['Operator'], excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
        workspaces: [{ id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [] } as never],
      },
    });
    try {
      const read = async () => (await server.app.inject({ url: '/api/automation/settings' })).json().settings;
      const send = (payload: Record<string, unknown>) => server.app.inject({ url: '/api/automation/settings', method: 'PATCH', payload });
      expect((await read()).profile).toBe('A');
      const catalog = (await server.app.inject({ url: '/api/providers/catalog' })).json();
      expect(catalog.providers.every((entry: { profile?: string }) => entry.profile === 'A')).toBe(true);

      // The page was loaded under A, and the folder now names B.
      profile('B');
      const stale = await send({ provider: 'first', model: 'm', profile: 'A' });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error).toMatch(/profile/i);
      expect((await read()).provider).toBe('');

      // A request from the page without a profile is refused too: nothing falls back to the disk.
      expect((await send({ provider: 'first', model: 'm' })).statusCode).toBe(400);
      expect((await read()).provider).toBe('');

      // The profile the page read now is accepted, and other settings need none.
      const fresh = await send({ provider: 'first', model: 'm', profile: 'B' });
      expect(fresh.statusCode).toBe(200);
      expect(fresh.json().settings).toMatchObject({ provider: 'first', model: 'm', profile: 'B' });
      expect((await send({ intervalMinutes: 30 })).statusCode).toBe(200);
    } finally {
      await server.app.close();
    }
  });

  it('a page left open on A cannot change the plan after T3 moves to B, and A keeps its pick', async () => {
    profile('A');
    const server = await createApp({
      disableTimer: true, dbPath: ':memory:', uploadsDir: file('uploads'),
      configOverride: {
        t3DataDir: file('userdata'), t3HistoryBin: file('missing-reader'), t3CliBin: file('missing-cli'),
        vaultDir: root, apiToken: null, operatorNames: ['Operator'], excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [],
        workspaces: [{ id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [] } as never],
      },
    });
    try {
      const read = async () => (await server.app.inject({ url: '/api/automation/settings' })).json().settings;
      const send = (payload: Record<string, unknown>) => server.app.inject({ url: '/api/automation/settings', method: 'PATCH', payload });
      const chosen = () => JSON.parse(server.store.getMeta('automation_plan_chosen') ?? 'null');
      // The person picks a plan on A and leaves Automation & Rules open.
      expect((await send({ provider: 'first', model: 'm', profile: 'A' })).statusCode).toBe(200);
      expect(chosen()).toMatchObject({ provider: 'first', model: 'm', profile: 'A' });
      // T3 moves to B, which lists no providers, and the open page still lists A's model.
      profile('B');
      fs.writeFileSync(file('userdata', 'settings.json'), JSON.stringify({ providerInstances: {} }));
      expect((await server.app.inject({ url: '/api/providers/catalog' })).json().providers).toEqual([]);
      for (const stale of [
        { provider: 'first', model: 'm', profile: 'A' },
        { effort: 'high', profile: 'A' },
        { provider: '', model: '', profile: 'A' },
      ]) {
        expect((await send(stale)).statusCode).toBe(409);
      }
      // Nothing changed: A's pick stands, B has none, and back on A the pick is there.
      expect(chosen()).toMatchObject({ provider: 'first', model: 'm', profile: 'A' });
      expect((await read()).provider).toBe('');
      profile('A');
      expect(await read()).toMatchObject({ provider: 'first', model: 'm', effort: null, profile: 'A' });
    } finally {
      await server.app.close();
    }
  });
});

describe('two T3 profiles on one computer each keep their own plan', () => {
  const service = (store: Store, planner?: unknown) => new AutomationService(store, config(), () => ({}) as never, planner as never);
  const plan = (store: Store) => {
    const { provider, model, effort } = service(store).settings;
    return { provider, model, effort };
  };
  const none = { provider: '', model: '', effort: null };

  it('a pick under B does not replace the pick of A, with its effort and after a restart', () => {
    const store = new Store(':memory:');
    profile('A');
    const auto = service(store);
    auto.update({ provider: 'first', model: 'm', effort: 'high' }, { profile: 'A' });
    profile('B');
    expect(auto.settings).toMatchObject(none);
    auto.update({ provider: 'second', model: 'm2' }, { profile: 'B' });
    // The effort picked for A's plan is A's, not B's.
    expect(auto.settings).toMatchObject({ provider: 'second', model: 'm2', effort: null });
    profile('A');
    expect(auto.settings).toMatchObject({ provider: 'first', model: 'm', effort: 'high' });
    expect(plan(store)).toEqual({ provider: 'first', model: 'm', effort: 'high' });
    profile('B');
    expect(plan(store)).toEqual({ provider: 'second', model: 'm2', effort: null });
  });

  it('a change of effort or a cleared plan under B leaves A as it was', () => {
    const store = new Store(':memory:');
    profile('A');
    const auto = service(store);
    auto.update({ provider: 'first', model: 'm', effort: 'high' }, { profile: 'A' });
    profile('B');
    // An effort alone is no plan.
    auto.update({ effort: 'low' }, { profile: 'B' });
    expect(auto.settings).toMatchObject(none);
    auto.update({ provider: 'second', model: 'm2', effort: 'low' }, { profile: 'B' });
    auto.update({ provider: '', model: '', effort: null }, { profile: 'B' });
    expect(auto.settings).toMatchObject(none);
    expect(plan(store)).toEqual(none);
    profile('A');
    expect(auto.settings).toMatchObject({ provider: 'first', model: 'm', effort: 'high' });
    expect(plan(store)).toEqual({ provider: 'first', model: 'm', effort: 'high' });
  });

  it('back on A, the note that B waits for a pick is not shown', async () => {
    const store = new Store(':memory:');
    profile('A');
    const auto = service(store, { candidates: async () => ({ candidates: [candidate], notes: [] }) });
    auto.update({ provider: 'first', model: 'm' }, { profile: 'A' });
    profile('B');
    await auto.choosePlan();
    expect(auto.settings.providerNote).toBe(WAITING_NOTE);
    profile('A');
    expect(auto.settings).toMatchObject({ provider: 'first', providerNote: null });
    await auto.choosePlan();
    expect(auto.settings.providerNote).toBeNull();
  });

  it('takes the one pick an earlier build kept, and a later pick made on that build', () => {
    const store = new Store(':memory:');
    const earlierBuild = (provider: string, model: string, effort: string | null) => {
      store.setMeta('automation_settings', JSON.stringify({ provider, model, effort }));
      if (provider) store.setMeta('automation_plan_chosen', JSON.stringify({ provider, model, profile: 'A' }));
    };
    earlierBuild('first', 'm', 'high');
    profile('B');
    service(store).update({ provider: 'second', model: 'm2' }, { profile: 'B' });
    profile('A');
    expect(plan(store)).toEqual({ provider: 'first', model: 'm', effort: 'high' });
    // After going back to the earlier build, the person picks another plan there, then clears it.
    earlierBuild('third', 'm3', 'low');
    expect(plan(store)).toEqual({ provider: 'third', model: 'm3', effort: 'low' });
    earlierBuild('', '', null);
    expect(plan(store)).toEqual(none);
    profile('B');
    expect(plan(store)).toEqual({ provider: 'second', model: 'm2', effort: null });
  });

  it.each([
    ['changed', { provider: 'third', model: 'm3', effort: null }],
    ['cleared', none],
  ])('a pick from before T3 named its profile does not come back over one an earlier build %s', (_, later) => {
    const store = new Store(':memory:');
    const folder = config().t3DataDir;
    fs.rmSync(path.join(folder, 'environment-id'), { force: true });
    service(store).update({ provider: 'first', model: 'm' }, { profile: 'local' });
    // The earlier build moves that pick to the profile T3 names, and the person changes it there.
    profile('A');
    store.setMeta('automation_settings', JSON.stringify(later));
    store.setMeta('automation_plan_chosen', JSON.stringify({ provider: later.provider || 'first', model: later.model || 'm', profile: 'A' }));
    expect(plan(store)).toEqual(later);
  });
});
