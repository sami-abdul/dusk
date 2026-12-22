import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { AutomationService, PICK_CARD_ID } from '../services/automation.js';
import { ProviderCatalogService } from '../services/provider-catalog.js';
import type { RuntimeConfig } from '../types.js';

// Nothing real is read: the T3 folders are throwaway, and the live T3 answer comes from a stub.
let root: string;
const file = (...parts: string[]) => path.join(root, ...parts);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-profile-cache-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('missing.json'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function folder(id: string) {
  fs.mkdirSync(file('t3'), { recursive: true });
  fs.writeFileSync(file('t3', 'environment-id'), id);
  fs.writeFileSync(file('t3', 'settings.json'), JSON.stringify({ providerInstances: { first: { driver: 'codex', enabled: true } } }));
}

function config(): RuntimeConfig {
  return {
    ...loadConfig(root), t3DataDir: file('t3'), t3HistoryBin: file('missing-reader'), t3CliBin: file('missing-cli'),
    vaultDir: '', wattsonDir: '', operatorNames: ['Operator'],
    workspaces: [{ id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [] } as never],
  };
}

describe('nothing from one T3 profile is used under another', () => {
  it('a failed refresh after a profile change does not fall back to the old profile\'s model list', async () => {
    folder('A');
    let live = true;
    const client = { callTool: async () => (live
      ? { ok: true, data: { providers: [{ providerInstanceId: 'first', driverKind: 'codex', models: ['only-on-a'] }] } }
      : { ok: false, error: 'offline' }) };
    const catalog = new ProviderCatalogService({ t3DataDir: file('t3') }, client as never, 60_000);
    const store = new Store(':memory:');
    const models = (entries: { models: { id: string }[] }[]) => entries.flatMap((e) => e.models.map((m) => m.id));
    expect(models((await catalog.getCatalog(store)).providers)).toContain('only-on-a');
    fs.writeFileSync(file('t3', 'environment-id'), 'B');
    live = false;
    expect(models((await catalog.getCatalog(store)).providers)).not.toContain('only-on-a');
    expect(models(catalog.getCachedCatalog(store))).not.toContain('only-on-a');
    // Back on A, its own answer may serve again.
    fs.writeFileSync(file('t3', 'environment-id'), 'A');
    expect(models(catalog.getCachedCatalog(store))).toContain('only-on-a');
  });

  it('an answer that lands after a profile change is neither used nor kept', async () => {
    folder('A');
    let answer!: (value: unknown) => void;
    const client = { callTool: () => new Promise((resolve) => { answer = resolve; }) };
    const catalog = new ProviderCatalogService({ t3DataDir: file('t3') }, client as never, 60_000);
    const store = new Store(':memory:');
    const models = (entries: { models: { id: string }[] }[]) => entries.flatMap((e) => e.models.map((m) => m.id));
    const pending = catalog.getCatalog(store);
    fs.writeFileSync(file('t3', 'environment-id'), 'B');
    answer({ ok: true, data: { providers: [{ providerInstanceId: 'first', driverKind: 'codex', models: ['only-on-a'] }] } });
    const result = await pending;
    expect(result.source).toBe('fallback');
    expect(models(result.providers)).not.toContain('only-on-a');
    fs.writeFileSync(file('t3', 'environment-id'), 'A');
    expect(models(catalog.getCachedCatalog(store))).not.toContain('only-on-a');
  });

  it('records a pick under the profile that was checked, not one read from disk again', () => {
    folder('B');
    const store = new Store(':memory:');
    const auto = new AutomationService(store, config(), () => ({}) as never);
    auto.update({ provider: 'first', model: 'm' }, { profile: 'A' });
    expect(JSON.parse(store.getMeta('automation_plan_chosen')!)).toMatchObject({ provider: 'first', model: 'm', profile: 'A' });
    // The folder names B, so a pick checked under A does not count here.
    expect(new AutomationService(store, config(), () => ({}) as never).settings.provider).toBe('');
  });

  it('the pick card tells the page to open the plan picker in Settings', async () => {
    folder('A');
    const store = new Store(':memory:');
    const candidate = { providerInstanceId: 'first', recommendedModel: 'm', recommendedEffort: null, displayName: 'First', driver: 'codex',
      models: [{ id: 'm', label: 'm', options: [] }], quota: { healthy: true, headroomPct: 50, exhausted: false, note: null, source: 't3' } };
    const auto = new AutomationService(store, config(), () => ({}) as never, { candidates: async () => ({ candidates: [candidate], notes: [] }) } as never);
    await auto.choosePlan();
    expect(store.getCardById(PICK_CARD_ID)?.metadata).toMatchObject({ checkId: 'pick-tidying-plan', settingsTarget: 'tidying-plan' });
  });
});
