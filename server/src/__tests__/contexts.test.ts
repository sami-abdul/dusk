import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stateName } from '@dusk/shared/state-changes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import { PushService } from '../services/push.js';
import type {
  CommsItem, ContextVisibilityState, DashboardSnapshot, HealthCheck, InboxCard, TimelineUpdatedEvent, TrackerItem,
  TrackerSnapshot, WorkspaceDefinition,
} from '../types.js';
import { listContexts } from '../contexts/service.js';
import { personToday } from '../person-time.js';
import { FoundWorkstreams } from '../workstreams/found/service.js';
import type { TrackerWorkspace } from '../workstreams/sources.js';

type NewCard = Omit<InboxCard, 'id' | 'updatedAt'>;
/** This server always sends the state. Only an older one leaves it out. */
type Snapshot = DashboardSnapshot & { contextVisibility: ContextVisibilityState };

/** What the mocked network collectors return. T3 threads and vault files go through the real ones. */
const sources = vi.hoisted(() => ({
  trackers: [] as TrackerItem[], health: [] as HealthCheck[], alerts: [] as NewCard[],
}));
vi.mock('../collectors/trackers.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../collectors/trackers.js')>()),
  collectLinearTrackers: async () => ({ items: sources.trackers, error: null }),
  collectPlaneTrackers: async () => ({ items: [], error: null }),
}));
vi.mock('../collectors/health.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../collectors/health.js')>()),
  collectHealthAndUsage: async () => ({
    health: sources.health, subscriptions: [], alertCards: sources.alerts, failedSourcePrefixes: [],
  }),
}));

type Extra = Partial<WorkspaceDefinition & TrackerWorkspace>;
const workspace = (id: string, label: string, extra: Extra = {}): WorkspaceDefinition => ({
  id, label, threadTitlePatterns: [`^${id}`], commsFilePatterns: [id], trackerSources: [], ...extra,
});
const alpha = workspace('alpha', 'Context Alpha', { description: 'Client delivery' });
const services = workspace('services', 'Studio: Services', { description: 'Client services', context: 'Studio' });
const launch = workspace('launch', 'Studio: Launch', { context: 'Studio' });

const T3_READER = `#!/usr/bin/env node
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(require('node:path').join(__dirname, 'statev2.sqlite'), { readOnly: true });
const rows = db.prepare(process.argv.at(-1)).all();
process.stdout.write(JSON.stringify(rows));
if (rows.length === 0) process.exitCode = 1;
`;
const T3_TABLES = `
  CREATE TABLE orchestration_v2_projection_threads (
    thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT, default_provider TEXT,
    updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT);
  CREATE TABLE orchestration_v2_projection_turn_items (
    turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, ordinal INTEGER, type TEXT, status TEXT,
    updated_at TEXT, payload_json TEXT);
  CREATE TABLE orchestration_v2_projection_messages (
    message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT, streaming INTEGER DEFAULT 0,
    created_at TEXT, updated_at TEXT, payload_json TEXT);
  CREATE TABLE orchestration_v2_projection_runs (
    run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, provider TEXT, provider_instance_id TEXT,
    status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT);
  CREATE TABLE orchestration_v2_projection_subagents (
    thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT);
  CREATE TABLE projection_projects (
    project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT);
  INSERT INTO projection_projects VALUES
    ('p-alpha', 'alpha', NULL, NULL, NULL), ('p-services', 'services', NULL, NULL, NULL);
`;

let directory: string;
let projection: DatabaseSync;
let server: Awaited<ReturnType<typeof createApp>>;
const file = (name: string) => path.join(directory, name);

/** Every test reads its contexts from a workspaces.json on disk, the way the app does. */
const configure = (workspaces: WorkspaceDefinition[], extra: Record<string, unknown> = {}) =>
  fs.writeFileSync(file('workspaces.json'), JSON.stringify({
    t3EnvironmentId: 'local', t3DataDir: directory, t3HistoryBin: file('t3.cjs'), t3CliBin: file('t3.cjs'),
    vaultDir: directory, wattsonDir: directory, operatorNames: ['Operator'], workspaces, ...extra,
  }));
/** Linear's answer to the Workstreams tab. The tab reads it only for workspaces that use Linear. */
const linear = vi.fn<typeof fetch>();
const start = async () => {
  server = await createApp({
    dbPath: file('inbox.sqlite'), uploadsDir: file('uploads'), disableTimer: true,
    trackerDeps: { request: linear, readKey: () => 'key', runGh: async () => '[]' },
  });
};
const restart = async () => {
  await server.app.close();
  await start();
};

const contexts = async (): Promise<ContextVisibilityState & { backgroundSyncNote: string }> =>
  (await server.app.inject('/api/settings/contexts')).json();
const snapshot = async (query = ''): Promise<Snapshot> =>
  (await server.app.inject(`/api/snapshot${query}`)).json();
const patch = (payload: unknown) =>
  server.app.inject({ url: '/api/settings/contexts', method: 'PATCH', payload: payload as object });
const setHidden = async (contextId: string, hidden: boolean): Promise<Snapshot> => {
  const res = await patch({ contextId, hidden });
  expect(res.statusCode).toBe(200);
  return res.json().snapshot;
};

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-contexts-'));
  fs.mkdirSync(file('meetings'));
  fs.writeFileSync(file('t3.cjs'), T3_READER, { mode: 0o700 });
  projection = new DatabaseSync(file('statev2.sqlite'));
  projection.exec(T3_TABLES);
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('workspaces.json'));
  configure([alpha, services, launch]);
  await start();
});

afterEach(async () => {
  await server.app.close();
  projection.close();
  Object.assign(sources, { trackers: [], health: [], alerts: [] });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function card(id: string, ws: string, extra: Partial<NewCard> = {}): NewCard {
  return {
    fingerprint: id, kind: 'decision', workspace: ws, priority: 'normal', basePriority: 'normal', score: 50,
    status: 'open', title: id, summary: id, body: id, recommendedDefault: null, defaultDeadlinePkt: null,
    reversibleDefault: false, items: [], threadId: null, threadTitle: null, threadLink: null, sourceRef: null,
    sender: null, channel: null, buriedTurns: 0, askCreatedAt: minutesAgo(30), snoozedUntil: null,
    resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, ...extra,
  };
}
const addCard = (id: string, ws: string, extra: Partial<NewCard> = {}) =>
  server.store.upsertCard({ id, ...card(id, ws, extra) });
const addComms = (id: string, ws: string, extra: Partial<CommsItem> = {}) =>
  server.store.upsertCommsItem({
    id, workspace: ws, channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply', contact: id,
    subject: id, preview: id, fullText: 'Can you confirm the date?', sourceFile: null, threadId: null,
    threadLink: null, createdAt: minutesAgo(30), updatedAt: minutesAgo(30), ...extra,
  });
const addAudit = (targetType: string, targetId: string) =>
  server.store.recordAudit({ action: 'test', targetType, targetId, summary: targetId, detail: null });
const tracker = (issueKey: string, ws: string, extra: Partial<TrackerItem> = {}): TrackerItem => ({
  id: issueKey, source: 'linear', workspace: ws, issueKey, title: `${issueKey} title`, stateName: 'Todo',
  stateGroup: 'unstarted', priority: 'normal', assigneeName: null, ownerBucket: 'me', dueDate: '2026-01-01',
  isOverdue: true, isDueToday: false, url: null, projectName: null, updatedAt: minutesAgo(30), ...extra,
});

/** An agent asks the operator something at the end of a T3 thread. */
function askInThread(threadId: string, title: string, ask: string, at = minutesAgo(5)) {
  projection
    .prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_threads
      VALUES (?, 'p-' || ?, ?, 'slot', 'codex', ?, '{"createdBy":"user"}', NULL, NULL)`)
    .run(threadId, title.split(' ')[0], title, at);
  projection
    .prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, NULL, 'assistant', 0, ?, ?, ?)`)
    .run(`${threadId}-${ask}`, threadId, at, at, JSON.stringify({
      createdBy: 'agent', text: `Ready for review.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: None`,
    }));
}

/** A person writes on WhatsApp and the vault connector saves the day's log. */
function receiveWhatsApp(slug: string, contact: string, text: string) {
  const pkt = new Date(Date.now() - 5 * 60_000 + 5 * 3_600_000).toISOString();
  const date = pkt.slice(0, 10);
  fs.writeFileSync(
    file(`meetings/${date}-${slug}-whatsapp.md`),
    `---\ntitle: "${contact} on WhatsApp, 1 January 2026"\n---\n# ${contact} on WhatsApp\n\n\`\`\`text\n` +
      `[${date} ${pkt.slice(11, 19)} +05:00] [id ${slug}-1] ${contact}: ${text}\n\`\`\`\n`
  );
}

describe('context list', () => {
  it('treats every workspace that names no context as its own', () => {
    const beta = workspace('beta', 'Context Beta');
    expect(listContexts([alpha, beta])).toEqual([
      { id: 'alpha', label: 'Context Alpha', description: 'Client delivery', workspaceIds: ['alpha'] },
      { id: 'beta', label: 'Context Beta', description: null, workspaceIds: ['beta'] },
    ]);
  });

  it('groups workspaces that name the same context', () => {
    expect(listContexts([services, alpha, launch])).toEqual([
      {
        // The names of its workspaces stay off the page, which knows only groups.
        id: 'Studio', label: 'Studio', description: null, workspaceIds: ['services', 'launch'],
      },
      { id: 'alpha', label: 'Context Alpha', description: 'Client delivery', workspaceIds: ['alpha'] },
    ]);
  });

  it('reads the older venture setting when context is not set, and ignores values that are not names', () => {
    const members = [
      workspace('a', 'A', { venture: ' Studio ' }),
      workspace('b', 'B', { context: 'Studio', venture: 'Ignored' }),
      workspace('c', 'C', { context: '  ', venture: 'Studio' }),
      workspace('d', 'D', { context: '' }),
      workspace('e', 'E', { context: 7 as unknown as string }),
    ];
    expect(listContexts(members).map(({ id, workspaceIds }) => [id, workspaceIds])).toEqual([
      ['Studio', ['a', 'b', 'c']], ['d', ['d']], ['e', ['e']],
    ]);
  });

  it('adds a workspace to the one its context names, under that label', () => {
    const extra = workspace('extra', 'Extra', { context: 'alpha' });
    expect(listContexts([alpha, extra])).toEqual([{
      id: 'alpha', label: 'Context Alpha', description: null, workspaceIds: ['alpha', 'extra'],
    }]);
  });

  it('follows workspaces.json', async () => {
    expect(await contexts()).toEqual({
      contexts: [
        {
          contextId: 'alpha', label: 'Context Alpha', description: 'Client delivery', workspaceIds: ['alpha'],
          hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null,
        },
        {
          contextId: 'Studio', label: 'Studio', description: null, workspaceIds: ['services', 'launch'],
          hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null,
        },
      ],
      hiddenContextIds: [],
      hiddenWorkspaceIds: [],
      movedGroups: {},
      backgroundSyncNote: 'Hidden groups stay up to date.',
    });

    configure([alpha, workspace('beta', 'Context Beta')]);
    await restart();
    expect((await contexts()).contexts.map((context) => context.label)).toEqual(['Context Alpha', 'Context Beta']);
  });
});

describe('saved choices', () => {
  it('survive a restart', async () => {
    await setHidden('Studio', true);
    const saved = await contexts();
    expect(saved).toMatchObject({ hiddenContextIds: ['Studio'], hiddenWorkspaceIds: ['services', 'launch'] });
    expect(saved.contexts[1]).toMatchObject({ hidden: true, updatedAt: expect.any(String) });

    await restart();
    expect(await contexts()).toEqual(saved);
    expect((await snapshot()).workspaces.map((ws) => ws.id)).toEqual(['alpha']);

    await setHidden('Studio', false);
    await restart();
    expect((await contexts()).hiddenContextIds).toEqual([]);
  });

  it('outlive a context that leaves workspaces.json for a while', async () => {
    await setHidden('Studio', true);
    configure([alpha]);
    await restart();
    expect(await contexts()).toMatchObject({ contexts: [{ contextId: 'alpha' }], hiddenContextIds: [] });
    configure([alpha, services]);
    await restart();
    expect((await contexts()).hiddenWorkspaceIds).toEqual(['services']);
  });

  it('can be replaced all at once', async () => {
    await setHidden('Studio', true);
    const swapped = await patch({ hiddenContextIds: ['alpha'] });
    expect(swapped.json()).toMatchObject({ ok: true, hiddenContextIds: ['alpha'], hiddenWorkspaceIds: ['alpha'] });
    expect((await patch({ hiddenContextIds: [] })).json()).toMatchObject({ hiddenContextIds: [] });
  });

  it('keep the time of the last real change', async () => {
    await setHidden('Studio', true);
    const [, studio] = (await contexts()).contexts;
    await setHidden('Studio', true);
    await setHidden('alpha', true);
    expect((await contexts()).contexts[1].updatedAt).toBe(studio.updatedAt);
  });

  it.each([
    [{ contextId: 'Missing', hidden: true }],
    [{ hiddenContextIds: ['alpha', 'Missing'] }],
    [{ contextId: 'alpha' }],
    [{ contextId: 'alpha', hidden: 'yes' }],
    [{ contextId: 'alpha', hidden: true, hiddenContextIds: ['Studio'] }],
    [{ hiddenContextIds: 'alpha' }],
    [{}],
    [[]],
  ])('reject %j without saving any of it', async (payload) => {
    await setHidden('Studio', true);
    const before = await contexts();
    const emitted = vi.spyOn(server.sync, 'emitSnapshot');
    const res = await patch(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toEqual(expect.any(String));
    expect(emitted).not.toHaveBeenCalled();
    expect(await contexts()).toEqual(before);
  });

  it('need the access token when the host has one', async () => {
    configure([alpha, services, launch], { apiToken: 'test-token' });
    await restart();
    expect((await patch({ contextId: 'alpha', hidden: true })).statusCode).toBe(401);
    expect((await server.app.inject('/api/settings/contexts')).statusCode).toBe(401);
  });
});

describe('cards that a page asks about by their ID', () => {
  const ask = (...ids: string[]) => server.app.inject(`/api/cards/closed?${new URLSearchParams(ids.map((id) => ['id', id]))}`);
  const named = async (...ids: string[]) => {
    const { cards, gone } = (await ask(...ids)).json() as { cards: InboxCard[]; gone: string[] };
    return [cards.map(({ id }) => id), gone];
  };

  it('come as the snapshot has them, also those that closed before the newest sixty', async () => {
    addCard('old', 'alpha', { status: 'done', resolutionNote: 'cleared_at_source', body: 'Long. '.repeat(1000), resolvedAt: minutesAgo(600) });
    const shown = (await snapshot()).cards;
    expect(shown.map(({ id }) => id)).toEqual(['old']);
    for (let one = 0; one < 60; one += 1) addCard(`newer-${one}`, 'alpha', { status: 'done', resolvedAt: minutesAgo(5) });
    expect((await snapshot()).cards.map(({ id }) => id)).not.toContain('old');
    expect((await ask('old', 'none', 'old')).json()).toEqual({ cards: shown, gone: ['none'] });
    expect(await named('newer-1')).toEqual([['newer-1'], []]);
  });

  it('say nothing of a hidden group, not even that they are gone', async () => {
    addCard('hers', 'alpha', { status: 'done' });
    addCard('studio', 'services', { status: 'done' });
    addCard('alert', 'services', { status: 'done', source: 'health', sourceRef: 'health:mail' });
    expect(await named('hers', 'studio', 'alert')).toEqual([['hers', 'studio', 'alert'], []]);
    await setHidden('Studio', true);
    expect(await named('hers', 'studio', 'alert', 'none')).toEqual([['hers', 'alert'], ['none']]);
  });

  it('returns a long T3 form ID alongside short IDs', async () => {
    const form = '@studio/checkout/runtime-request:provider:'.padEnd(393, 'a') + ':12345678-1234-4567-89ab-123456789abc';
    expect(form).toHaveLength(430);
    addCard(form, 'alpha', { status: 'done', resolutionNote: 'cleared_at_source' });
    addCard('short', 'alpha', { status: 'done' });
    const response = await ask('short', form, 'missing');
    expect(response.statusCode).toBe(200);
    expect(response.json().cards.map((card: InboxCard) => card.id).sort()).toEqual([form, 'short']);
    expect(response.json().gone).toEqual(['missing']);
  });

  it('are at most a hundred, and at least one', async () => {
    const ids = (count: number) => Array.from({ length: count }, (_, one) => `card-${one}`);
    expect(await named(...ids(100))).toEqual([[], ids(100)]);
    const longest = 'x'.repeat(1400);
    expect(await named(longest)).toEqual([[], [longest]]);
    for (const wrong of [ids(101), [], [''], [longest + 'x']]) expect((await ask(...wrong)).statusCode).toBe(400);
  });

  it('come only to who is let in', async () => {
    addCard('hers', 'alpha', { status: 'done' });
    const from = (headers: Record<string, string>) => server.app.inject({ url: '/api/cards/closed?id=hers', headers });
    expect((await from({ 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await from({ origin: 'https://example.test' })).statusCode).toBe(403);
    configure([alpha, services, launch], { apiToken: 'test-token' });
    await restart();
    expect((await from({})).statusCode).toBe(401);
    const { statusCode, headers } = await from({ authorization: 'Bearer test-token' });
    expect([statusCode, headers['cache-control']]).toEqual([200, 'private, no-store']);
  });
});

describe('snapshot of a hidden context', () => {
  const lists = ['cards', 'workstreams', 'projects', 'comms', 'trackers'] as const;
  const shownWorkspaces = (snap: DashboardSnapshot) =>
    Object.fromEntries(lists.map((list) => [list, [...new Set(snap[list].map((row) => row.workspace))].sort()]));
  const everyList = (ids: string[]) => Object.fromEntries(lists.map((list) => [list, ids]));

  function seedEveryWorkspace() {
    const { store } = server;
    const ids = ['alpha', 'launch', 'services'];
    for (const ws of ids) {
      addCard(`${ws}-open`, ws, { priority: 'urgent' });
      addCard(`${ws}-later`, ws, { status: 'snoozed', snoozedUntil: minutesAgo(-60) });
      // Its thread is too old to be listed as a workstream.
      addCard(`${ws}-done`, ws, { status: 'done', resolvedAt: minutesAgo(1), threadId: `old-${ws}` });
      addComms(`${ws}-question`, ws);
      addComms(`${ws}-draft`, ws, { direction: 'outbound_draft', state: 'pending_review' });
      store.addRule({
        workspace: ws, ruleType: 'boost', matchField: 'keyword', matchValue: ws, priorityOverride: 'high',
        reason: `${ws} rule`, active: true,
      });
      // A changed priority is remembered for the thread and names it.
      store.addRule({
        ruleType: 'demote', matchField: 'thread_id', matchValue: `t-${ws}`, matchName: ws, priorityOverride: 'low',
        reason: `${ws} thread`, active: true,
      });
      addAudit('card', `${ws}-open`);
      addAudit('comms', `${ws}-question`);
      addAudit('tracker', `${ws}-1`);
      addAudit('thread', `t-${ws}`);
      addAudit('thread', `old-${ws}`);
    }
    store.addRule({
      ruleType: 'demote', matchField: 'keyword', matchValue: 'any', priorityOverride: 'low', reason: 'shared rule',
      active: true,
    });
    addAudit('system', 'app');
    store.replaceTrackerItems('linear', ids.flatMap((ws) => [
      tracker(`${ws}-1`, ws), tracker(`${ws}-2`, ws, { ownerBucket: 'others' }),
    ]));
    store.replaceProjects(ids.map((ws) => ({
      id: `p-${ws}`, title: ws, workspace: ws, defaultProvider: null, defaultModel: null,
    })));
    store.replaceWorkstreams(ids.map((ws) => ({
      id: `t-${ws}`, workspace: ws, title: ws, threadId: `t-${ws}`, threadLink: '', status: 'idle',
      activeProvider: '', activeModel: '', lane: 'unknown', blockedOnMeCount: 0, waitingOnOthersCount: 0,
      runningWorkersCount: 0, itemCount: 0, compactionRisk: false, openPrs: [], blockedOnMeSummary: [],
      waitingOnOthersSummary: [], runningSummary: [], lastActivityAt: minutesAgo(5),
    })));
  }

  it('leaves it out of every list and count, and nothing else', async () => {
    seedEveryWorkspace();
    // A thread renamed into Context Alpha belongs there, whatever its earlier card says.
    addCard('services-moved', 'services', { status: 'done', threadId: 't-alpha' });
    const before = await snapshot();
    expect(shownWorkspaces(before)).toEqual(everyList(['alpha', 'launch', 'services']));
    expect(before.counts).toMatchObject({
      needsYou: 3, urgent: 3, pendingDrafts: 3, dueTrackerMe: 3,
      commsActionableByWorkspace: { alpha: 1, launch: 1, services: 1 },
    });

    const hidden = await setHidden('Studio', true);
    expect(hidden.workspaces.map((ws) => ws.id)).toEqual(['alpha']);
    expect(shownWorkspaces(hidden)).toEqual(everyList(['alpha']));
    expect(hidden.counts).toMatchObject({ needsYou: 1, urgent: 1, pendingDrafts: 1, dueTrackerMe: 1 });
    expect(hidden.counts.commsActionableByWorkspace).toEqual({ alpha: 1 });
    expect(hidden.counts.waitingOnOthers).toBe(before.counts.waitingOnOthers / 3);
    expect(hidden.rules.map((rule) => rule.reason).sort()).toEqual(['alpha rule', 'alpha thread', 'shared rule']);
    expect(hidden.recentAudit.map((entry) => entry.targetId).sort()).toEqual([
      'alpha-1', 'alpha-open', 'alpha-question', 'app', 'old-alpha', 't-alpha',
    ]);
    // Settings still lists it, with what it holds.
    expect(hidden.contextVisibility.hiddenWorkspaceIds).toEqual(['services', 'launch']);
    expect(hidden.contextVisibility.contexts).toMatchObject([
      { contextId: 'alpha', hidden: false, activeItemCount: 2 },
      { contextId: 'Studio', hidden: true, activeItemCount: 4 },
    ]);

    const rows = ({ snapshotSeq: _seq, contextVisibility: _state, ...rest }: Snapshot) => rest;
    expect(rows(await snapshot('?includeHidden=1'))).toEqual(rows(before));
    expect(rows(await setHidden('Studio', false))).toEqual(rows(before));
  });

  it('leaves out a rule about a thread of it that is long gone', async () => {
    for (const ws of ['alpha', 'services']) {
      server.store.addRule({
        ruleType: 'suppress', workspace: ws, matchField: 'thread_id', matchValue: `gone-${ws}`, matchName: `Launch in ${ws}`,
        priorityOverride: null, reason: '', active: true,
      });
    }
    const names = (snap: DashboardSnapshot) => snap.rules.map((rule) => rule.matchName).sort();
    expect(names(await snapshot())).toEqual(['Launch in alpha', 'Launch in services']);
    expect(names(await setHidden('Studio', true))).toEqual(['Launch in alpha']);
  });

  it('leaves out a rule that has moved there, though the closed cards of its thread still name a workspace that is gone', async () => {
    addCard('retired-done', 'retired', { status: 'done', resolvedAt: minutesAgo(1), threadId: 'split' });
    server.store.addRule({
      ruleType: 'suppress', workspace: 'services', matchField: 'thread_id', matchValue: 'split', matchName: 'Launch notes',
      priorityOverride: null, reason: '', active: true,
    });
    expect((await snapshot()).rules).toHaveLength(1);
    expect((await setHidden('Studio', true)).rules).toEqual([]);
  });

  it('gives the rows it frees to visible contexts', async () => {
    addCard('alpha-done', 'alpha', { status: 'done', resolvedAt: minutesAgo(60) });
    addComms('alpha-quiet', 'alpha', { state: 'archived', updatedAt: minutesAgo(60) });
    addAudit('card', 'alpha-done');
    for (let i = 0; i < 90; i++) {
      addCard(`services-done-${i}`, 'services', { status: 'done', resolvedAt: minutesAgo(1) });
      addComms(`services-quiet-${i}`, 'services', { state: 'archived', updatedAt: minutesAgo(1) });
      addAudit('card', `services-done-${i}`);
    }
    server.store.db.exec("UPDATE cards SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = 'alpha-done'");
    server.store.db.exec("UPDATE audit_log SET created_at = '2026-01-01T00:00:00.000Z' WHERE target_id = 'alpha-done'");
    expect((await snapshot()).cards.map((c) => c.id)).not.toContain('alpha-done');

    const hidden = await setHidden('Studio', true);
    expect(hidden.cards.map((c) => c.id)).toEqual(['alpha-done']);
    expect(hidden.comms.map((c) => c.id)).toEqual(['alpha-quiet']);
    expect(hidden.recentAudit.map((entry) => entry.targetId)).toEqual(['alpha-done']);
  });

  it('lists what happened in the same millisecond newest first, as without one', async () => {
    for (const id of ['first', 'second', 'third']) addAudit('system', id);
    server.store.db.exec("UPDATE audit_log SET created_at = '2026-01-01T00:00:00.000Z'");
    const listed = (snap: DashboardSnapshot) => snap.recentAudit.map((entry) => entry.targetId);
    expect(listed(await snapshot())).toEqual(['third', 'second', 'first']);
    expect(listed(await setHidden('Studio', true))).toEqual(['third', 'second', 'first']);
  });

  it('keeps host alerts in view whatever is hidden, and names no group for them', async () => {
    addCard('expired-sign-in', 'services', { kind: 'auth_grant', sourceRef: 'health:sub-auth:slot' });
    addAudit('card', 'expired-sign-in');
    const hidden = await setHidden('Studio', true);
    expect(hidden.cards).toMatchObject([{ id: 'expired-sign-in', workspace: 'services', groupId: null }]);
    expect(hidden.recentAudit).toMatchObject([{ targetId: 'expired-sign-in' }]);
    expect(hidden.counts.needsYou).toBe(1);
    expect(hidden.contextVisibility.contexts[1].activeItemCount).toBe(0);
    expect(server.store.getCardById('expired-sign-in')?.groupId).toBe('Studio');
    expect((await setHidden('alpha', true)).cards).toMatchObject([{ id: 'expired-sign-in', groupId: null }]);
  });

  it('can be empty, with every context still listed', async () => {
    seedEveryWorkspace();
    const { snapshot: hidden } = (await patch({ hiddenContextIds: ['alpha', 'Studio'] })).json();
    expect(hidden.workspaces).toEqual([]);
    expect(shownWorkspaces(hidden)).toEqual(everyList([]));
    expect(hidden.counts).toMatchObject({ needsYou: 0, urgent: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0 });
    expect(hidden.contextVisibility.contexts).toHaveLength(2);
  });
});

describe('tracker issues a hidden context claims', () => {
  it('stay with that context, and never reach a visible context that reads the same tracker', async () => {
    fs.writeFileSync(file('linear.env'), 'LINEAR_API_KEY=lin_test\n');
    // The visible context is listed first and claims nothing by name, which is where issues used to land.
    configure([
      workspace('alpha', 'Context Alpha', { trackerSources: ['linear'] }),
      workspace('services', 'Studio: Services', { context: 'Studio', trackerSources: ['linear'], linearProjects: ['Invoices'] }),
    ], { linearEnvFile: file('linear.env') });
    await restart();
    const due = personToday();
    const issue = (key: string, projectId: string, projectName: string) => ({
      id: key, identifier: key, title: `${key} private title`, dueDate: due, priority: 2, url: null,
      updatedAt: minutesAgo(30), state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Operator' },
      team: { id: 't1', key: 'APP', name: 'Platform' }, project: { id: projectId, name: projectName },
    });
    const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
    const network = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: {
      viewer: { id: 'v1', name: 'Operator' },
      myIssues: page([issue('INV-1', 'p1', 'Invoices'), issue('WEB-1', 'p2', 'Website')]),
      teamIssues: page([]),
    } }));
    const real = await vi.importActual<typeof import('../collectors/trackers.js')>('../collectors/trackers.js');
    const { items, error } = await real.collectLinearTrackers(server.config);
    network.mockRestore();
    expect(error).toBeNull();
    sources.trackers = items;

    await setHidden('Studio', true);
    const synced = await server.sync.syncNow();
    expect(synced.trackers.map((t) => [t.issueKey, t.workspace])).toEqual([['WEB-1', 'alpha']]);
    const triage = synced.cards.filter((c) => c.kind === 'tracker_triage');
    expect(triage.map((c) => [c.workspace, c.title])).toEqual([['alpha', '1 tracker item due (0 overdue)']]);
    expect(JSON.stringify(synced)).not.toContain('INV-1');
    expect(synced.counts.dueTrackerMe).toBe(1);

    // The hidden context still holds its own issue and card, ready for when it is shown.
    const everything = await snapshot('?includeHidden=1');
    // No page can name it as the state it has, or these rows would stay on that page.
    expect(stateName(everything)).toBeNull();
    expect(everything.trackers.map((t) => [t.issueKey, t.workspace]).sort()).toEqual([['INV-1', 'services'], ['WEB-1', 'alpha']]);
    expect(everything.cards.filter((c) => c.kind === 'tracker_triage').map((c) => c.workspace).sort()).toEqual(['alpha', 'services']);
  });
});

describe('a tracker issue that moves between contexts', () => {
  it('takes a snoozed triage card along to a hidden context, so it never wakes under the old one', async () => {
    const due = () => server.store.listCards().filter((c) => c.kind === 'tracker_triage').map((c) => [c.id, c.groupId, c.status]);
    sources.trackers = [tracker('MOVE-1', 'alpha')];
    const [{ id }] = (await server.sync.syncNow()).cards;
    expect(due()).toEqual([[id, 'alpha', 'open']]);
    server.store.updateCardStatus(id, 'snoozed', { snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() });

    // The issue moves into a project of the hidden Studio context.
    await setHidden('Studio', true);
    sources.trackers = [tracker('MOVE-1', 'services')];
    await server.sync.syncNow();
    expect(due()).toEqual([[id, 'Studio', 'snoozed']]);

    // When the snooze ends, nothing comes back under alpha, or anywhere in view.
    server.store.db.prepare(`UPDATE cards SET snoozed_until = ? WHERE id = ?`).run(new Date(Date.now() - 60_000).toISOString(), id);
    const synced = await server.sync.syncNow();
    expect(due()).toEqual([[id, 'Studio', 'open']]);
    expect(JSON.stringify(synced.cards)).not.toContain('MOVE-1');
    expect(synced.counts.dueTrackerMe).toBe(0);
  });
});

describe('due tasks of a shown and of a hidden group', () => {
  const closing = {
    alone: (id: string) => ({ url: `/api/cards/${id}/status`, payload: { status: 'done' } }),
    'with others': (id: string) => ({ url: '/api/cards/batch-status', payload: { ids: [id], status: 'done' } }),
  };

  // The list has the tasks of the shop in another group than the settings file, which files them all under Alpha.
  beforeEach(() => {
    vi.spyOn(FoundWorkstreams.prototype, 'filing').mockReturnValue({
      version: 99, groups: [{ id: 'alpha', name: 'Alpha', hidden: false }, { id: 'Studio', name: 'Studio', hidden: false }], went: {},
      groupOf: () => null, groupOfPlace: (place) => (place.kind === 'task' && place.key.startsWith('SHOP') ? 'Studio' : null),
    });
  });

  it('makes a rule that Settings lists, also when the group of its workspace is the hidden one', async () => {
    await setHidden('alpha', true);
    sources.trackers = [tracker('APP-1', 'alpha'), tracker('SHOP-1', 'alpha')];
    const { cards } = await server.sync.syncNow();
    expect(cards).toMatchObject([{ kind: 'tracker_triage', title: '1 tracker item due (1 overdue)', groupId: 'Studio', workspace: 'alpha' }]);
    const rulesAfter = async (url: string, payload: object) =>
      ((await server.app.inject({ method: 'POST', url, payload })).json().snapshot as DashboardSnapshot).rules;
    expect(await rulesAfter(`/api/cards/${cards[0].id}/priority`, { priority: 'low', remember: true })).toMatchObject([{ groupId: 'Studio' }]);
    const hide = { ruleType: 'suppress', matchField: 'due_tasks', matchValue: cards[0].sender, groupId: cards[0].groupId };
    expect(await rulesAfter('/api/rules', hide)).toMatchObject([{ ruleType: 'suppress', groupId: 'Studio' }, { ruleType: 'demote' }]);
  });

  it.each(['alone', 'with others'] as const)('leaves those of the hidden one as they are when the person closes the card %s', async (how) => {
    const due = ({ cards }: DashboardSnapshot) => cards.filter(({ kind }) => kind === 'tracker_triage').map(({ status, title }) => [status, title]);
    const read = async (...items: TrackerItem[]) => {
      sources.trackers = items;
      return due(await server.sync.syncNow());
    };
    await setHidden('Studio', true);
    expect(await read(tracker('APP-1', 'alpha'), tracker('SHOP-1', 'alpha'))).toEqual([['open', '1 tracker item due (1 overdue)']]);

    const [{ id }] = (await snapshot()).cards;
    const done = await server.app.inject({ method: 'POST', ...closing[how](id) });
    expect(due(done.json().snapshot)).toEqual([['done', '1 tracker item due (1 overdue)']]);
    const later = [tracker('APP-1', 'alpha'), tracker('SHOP-1', 'alpha', { stateName: 'In Progress' }), tracker('SHOP-2', 'alpha')];
    expect(await read(...later)).toEqual([['done', '1 tracker item due (1 overdue)']]);
    await setHidden('Studio', false);
    expect(await read(...later)).toEqual([['open', '2 tracker items due (2 overdue)'], ['done', '1 tracker item due (1 overdue)']]);
  });

  it.each(['alone', 'with others'] as const)('is put off %s with the tasks that the person sees on it', async (how) => {
    const due = async () => (await server.sync.syncNow()).cards.map(({ status, title }) => [status, title]);
    await setHidden('Studio', true);
    sources.trackers = [tracker('APP-1', 'alpha'), tracker('SHOP-1', 'alpha'), tracker('SHOP-2', 'alpha')];
    await due();
    const { url, payload } = closing[how]((await snapshot()).cards[0]!.id);
    const later = { ...payload, status: 'snoozed', snoozedUntil: new Date(Date.now() + 3 * 86_400_000).toISOString() };
    expect((await server.app.inject({ method: 'POST', url, payload: later })).statusCode).toBe(200);
    expect(await due()).toEqual([['snoozed', '1 tracker item due (1 overdue)']]);
    await setHidden('Studio', false);
    expect(await due()).toEqual([['open', '2 tracker items due (2 overdue)'], ['snoozed', '1 tracker item due (1 overdue)']]);
  });
});

describe('background work of a hidden context', () => {
  /** Everything the collectors can bring in for one workspace. */
  function newWorkFor(ws: string) {
    askInThread(`thread-${ws}`, `${ws} rollout`, `Which region goes first for ${ws}?`);
    receiveWhatsApp(ws, `Contact ${ws}`, 'Can you confirm the launch date?');
    sources.trackers = [...sources.trackers, tracker(`${ws.toUpperCase()}-1`, ws)];
  }
  const collected = (ws: string) => {
    const { store } = server;
    const own = <T extends { workspace: string }>(rows: T[]) => rows.filter((row) => row.workspace === ws);
    return {
      cards: own(store.listCards()).map(({ kind, status, summary }) => [kind, status, summary]).sort(),
      comms: own(store.listComms()).map(({ contact, state }) => [contact, state]),
      trackers: own(store.listTrackerItems()).map(({ issueKey }) => issueKey),
      workstreams: own(store.listWorkstreams()).map(({ title, status, blockedOnMeCount }) => [title, status, blockedOnMeCount]),
      projects: own(store.listProjects()).map(({ title }) => title),
    };
  };

  it('collects the same as for a visible one, and shows it the moment the context is visible', async () => {
    await setHidden('Studio', true);
    newWorkFor('alpha');
    newWorkFor('services');
    const synced = await server.sync.syncNow();

    // Both contexts got the same new work, and only the visible one shows it.
    const asIfVisible = JSON.parse(JSON.stringify(collected('alpha')).replaceAll('alpha', 'services').replaceAll('ALPHA', 'SERVICES'));
    expect(collected('services')).toEqual(asIfVisible);
    expect(collected('services')).toMatchObject({
      cards: [['decision', 'open', expect.stringContaining('Which region')], ['tracker_triage', 'open', expect.any(String)]],
      comms: [['Contact services', 'needs_reply']],
      trackers: ['SERVICES-1'],
      workstreams: [['services rollout', 'needs_you', 1]],
      projects: ['services'],
    });
    for (const list of ['cards', 'comms', 'trackers', 'workstreams', 'projects'] as const) {
      expect(new Set(synced[list].map((row) => row.workspace)), list).toEqual(new Set(['alpha']));
    }
    expect(synced.contextVisibility?.contexts[1]).toMatchObject({ hidden: true, activeItemCount: 3 });

    const sync = vi.spyOn(server.sync, 'syncNow');
    const shown = await setHidden('Studio', false);
    expect(sync).not.toHaveBeenCalled();
    expect(shown.cards.filter((c) => c.workspace === 'services')).toHaveLength(2);
    expect(shown.comms.map((item) => item.contact).sort()).toEqual(['Contact alpha', 'Contact services']);
    expect(shown.trackers.map((item) => item.issueKey).sort()).toEqual(['ALPHA-1', 'SERVICES-1']);
    expect(shown.workstreams.map((ws) => ws.title).sort()).toEqual(['alpha rollout', 'services rollout']);
    expect(shown.counts.needsYou).toBe(4);
  });

  it('reaches the live T3 watch between full syncs too', async () => {
    await server.sync.syncNow();
    await setHidden('Studio', true);
    askInThread('t-services', 'services rollout', 'Which region goes first?');
    expect(await server.sync.syncT3Fast()).toMatchObject({ ran: true });
    expect(server.sync.buildSnapshot()).toMatchObject({ cards: [], workstreams: [] });
    expect(collected('services')).toMatchObject({
      cards: [['decision', 'open', expect.stringContaining('Which region')]],
      workstreams: [['services rollout', 'needs_you', 1]],
    });
    expect(await setHidden('Studio', false)).toMatchObject({
      cards: [{ workspace: 'services' }], workstreams: [{ title: 'services rollout' }],
    });
  });

  it('keeps its live runs and thread IDs off the snapshot and the timeline stream', async () => {
    askInThread('t-alpha', 'alpha rollout', 'Which region goes first?');
    askInThread('t-services', 'services rollout', 'Which region goes first?');
    for (const id of ['t-alpha', 't-services']) {
      projection.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 1, 'codex', 'slot', 'running', ?, NULL, '{}')`)
        .run(`run-${id}`, id, minutesAgo(1));
    }
    await server.sync.syncNow();
    expect(Object.keys((await snapshot()).activeRunsByThread ?? {}).sort()).toEqual(['t-alpha', 't-services']);
    const events: TimelineUpdatedEvent[] = [];
    server.sync.subscribeTimeline((event) => events.push(event));
    const hidden = await setHidden('Studio', true);
    expect(Object.keys(hidden.activeRunsByThread ?? {})).toEqual(['t-alpha']);
    expect(JSON.stringify(await snapshot())).not.toContain('run-t-services');
    const updatedAt = new Date().toISOString();
    server.sync.emitTimelineUpdated({ threadIds: ['t-alpha', 't-services'], dbChanged: false, updatedAt });
    for (const dbChanged of [false, true]) server.sync.emitTimelineUpdated({ threadIds: ['t-services'], dbChanged, updatedAt });
    expect(events.map((event) => event.threadIds)).toEqual([['t-alpha']]);
    await setHidden('Studio', false);
    server.sync.emitTimelineUpdated({ threadIds: ['t-services'], dbChanged: false, updatedAt });
    expect(events.map((event) => event.threadIds)).toEqual([['t-alpha'], ['t-services']]);
    expect(Object.keys((await snapshot()).activeRunsByThread ?? {}).sort()).toEqual(['t-alpha', 't-services']);
  });

  it('is cleaned up by automation like any other', async () => {
    await setHidden('Studio', true);
    for (const ws of ['alpha', 'services']) {
      const ask = { summary: 'Review QA-12 and grant access to the test queue', threadId: `t-${ws}`, sourceRef: `t3:t-${ws}` };
      addCard(`${ws}-old`, ws, { ...ask, askCreatedAt: minutesAgo(90) });
      addCard(`${ws}-new`, ws, ask);
    }
    const res = await server.app.inject({ url: '/api/automation/run', method: 'POST', payload: { taskId: 'reconcile_cards' } });
    expect(res.json().ok).toBe(true);
    const status = (id: string) => server.store.getCardById(id)?.status;
    expect([status('alpha-old'), status('alpha-new')]).toEqual(['done', 'open']);
    expect([status('services-old'), status('services-new')]).toEqual(['done', 'open']);
  });

  it('does not alert, and showing the context does not replay what was missed', async () => {
    const notified: string[] = [];
    vi.spyOn(PushService.prototype, 'notifyForCard').mockImplementation(async ({ threadTitle, title }) => {
      notified.push(threadTitle ?? title);
      return true;
    });
    const alerts = async () => {
      notified.length = 0;
      await server.sync.syncNow();
      return [...new Set(notified)].sort();
    };
    askInThread('t-alpha', 'alpha rollout', 'Which region goes first?');
    askInThread('t-services', 'services rollout', 'Which region goes first?');
    expect(await alerts()).toEqual(['alpha rollout', 'services rollout']);

    await setHidden('Studio', true);
    askInThread('t-pricing', 'services pricing', 'Which price should I use?', new Date().toISOString());
    // A broken connector holds up every context, so it alerts wherever its card is filed.
    sources.health = [{
      id: 'connector:mail', category: 'connector', name: 'Mail', state: 'broken', summary: 'Connection refused',
      detail: null, repairHint: null, lastCheckedAt: minutesAgo(1), lastSuccessAt: null,
    }];
    sources.alerts = [card('mail', 'services', { kind: 'connector_alert', metadata: { checkId: 'connector:mail' } })];
    expect(await alerts()).toEqual(['Nothing new from Mail for a while', 'alpha rollout']);
    expect(server.store.listCards('open').map((c) => c.threadTitle)).toContain('services pricing');

    await setHidden('Studio', false);
    expect(await alerts()).toEqual(['Nothing new from Mail for a while', 'alpha rollout']);
    askInThread('t-launch', 'launch page', 'Which headline should I use?', new Date().toISOString());
    expect(await alerts()).toEqual(['Nothing new from Mail for a while', 'alpha rollout', 'launch page']);
  }, 15_000);
});

describe('the context of a workstream', () => {
  const url = '/api/workstreams/tracker';
  const payments = 'alpha:linear:linearProjects:Payments';
  const site = 'launch:linear:linearProjects:Site';
  const inLinear = (ws: WorkspaceDefinition, project: string) =>
    workspace(ws.id, ws.label, { ...ws, trackerSources: ['linear'], linearProjects: [project] });
  const alphaPayments = inLinear(alpha, 'Payments');
  const launchSite = inLinear(launch, 'Site');

  const answerWith = (stateName: string) =>
    linear.mockImplementation(async () => Response.json({ data: { issues: { nodes: ['Payments', 'Site'].map((name) => ({
      id: name, identifier: 'APP-1', title: name, url: `https://linear.example.test/${name}`, priority: 0,
      updatedAt: minutesAgo(30), team: { id: 'team', name: 'Team' }, project: { id: name, name },
      state: { name: stateName, type: 'started', color: '#888888' },
    })), pageInfo: { hasNextPage: false, endCursor: null } } } }));
  const tab = async (refresh = false): Promise<TrackerSnapshot> =>
    (await server.app.inject(refresh ? { url: `${url}/refresh`, method: 'POST' } : url)).json();
  const placed = async () =>
    Object.fromEntries((await tab()).workstreams.map((row) => [row.id, [row.contextId, row.contextLabel]]));
  const assign = (workstreamId: string, payload: unknown, headers = {}) =>
    server.app.inject({
      url: `${url}/${encodeURIComponent(workstreamId)}/context`, method: 'PATCH', payload: payload as object, headers,
    });

  beforeEach(async () => {
    linear.mockReset();
    answerWith('In Progress');
    configure([alphaPayments, launchSite]);
    await restart();
  });

  it('is the one its workspace belongs to until another is picked, which survives a restart', async () => {
    const byWorkspace = { [payments]: ['alpha', 'Context Alpha'], [site]: ['Studio', 'Studio'] };
    expect(await placed()).toEqual(byWorkspace);

    const res = await assign(payments, { contextId: 'Studio' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: payments, contextId: 'Studio', contextLabel: 'Studio' });
    const moved = { ...byWorkspace, [payments]: ['Studio', 'Studio'] };
    // The tab shows it at once. It asks Linear again only when its own reading is due.
    expect(await placed()).toEqual(moved);
    expect(linear).toHaveBeenCalledTimes(1);
    await restart();
    expect(await placed()).toEqual(moved);

    await assign(payments, { contextId: 'alpha' });
    await assign(site, { contextId: 'alpha' });
    await restart();
    expect(await placed()).toEqual({ ...byWorkspace, [site]: ['alpha', 'Context Alpha'] });

    expect((await assign(site, { contextId: null })).json()).toEqual({ id: site, contextId: 'Studio', contextLabel: 'Studio' });
    await restart();
    expect(await placed()).toEqual(byWorkspace);
  });

  it('decides what hiding covers, while the trackers are still read', async () => {
    await assign(payments, { contextId: 'Studio' });
    const { contextVisibility } = await setHidden('Studio', true);
    answerWith('Ready for QA');
    const { workstreams } = await tab(true);
    expect(linear).toHaveBeenCalledTimes(2);
    expect(workstreams.map((row) => [row.id, row.issues[0].stateName])).toEqual([
      [payments, 'Ready for QA'], [site, 'Ready for QA'],
    ]);
    expect(workstreams.filter((row) => !contextVisibility.hiddenContextIds.includes(row.contextId))).toEqual([]);

    await assign(payments, { contextId: null });
    const shown = (await tab()).workstreams.filter((row) => !contextVisibility.hiddenContextIds.includes(row.contextId));
    expect(shown.map((row) => row.id)).toEqual([payments]);
  });

  it('falls back to the workspace while the picked one is out of workspaces.json', async () => {
    await assign(payments, { contextId: 'Studio' });
    configure([alphaPayments]);
    await restart();
    expect(await placed()).toEqual({ [payments]: ['alpha', 'Context Alpha'] });
    configure([alphaPayments, services]);
    await restart();
    expect(await placed()).toEqual({ [payments]: ['Studio', 'Studio'] });
  });

  it.each([
    [400, payments, { contextId: 'Missing' }],
    [400, payments, { contextId: 7 }],
    [400, payments, {}],
    [400, payments, { contextId: 'Studio', hidden: true }],
    [404, 'alpha:linear:linearProjects:Gone', { contextId: 'Studio' }],
  ])('answers %i to a bad request for %s with %j and saves nothing', async (status, workstreamId, payload) => {
    await assign(payments, { contextId: 'Studio' });
    const before = await placed();
    const res = await assign(workstreamId, payload);
    expect(res.statusCode).toBe(status);
    expect(res.json().error).toEqual(expect.any(String));
    expect(await placed()).toEqual(before);
    expect(server.store.db.prepare('SELECT workstream_key FROM workstream_context_assignments').all()).toEqual([
      { workstream_key: payments },
    ]);
  });

  it('needs the access token when the host has one', async () => {
    configure([alphaPayments, launchSite], { apiToken: 'test-token' });
    await restart();
    expect((await assign(payments, { contextId: 'Studio' })).statusCode).toBe(401);
    expect(linear).not.toHaveBeenCalled();
    const headers = { authorization: 'Bearer test-token' };
    expect((await assign(payments, { contextId: 'Studio' }, headers)).statusCode).toBe(200);
  });
});

it('sends a change to every open tab', async () => {
  addCard('services-open', 'services');
  const address = await server.app.listen({ port: 0, host: '127.0.0.1' });
  const controller = new AbortController();
  const openTab = async () => {
    const res = await fetch(`${address}/api/events`, { signal: controller.signal });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    return async (): Promise<DashboardSnapshot> => {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (frame.startsWith('event: snapshot\n')) return JSON.parse(frame.slice(frame.indexOf('data: ') + 6));
          continue;
        }
        const { done, value } = await reader.read();
        if (done) throw new Error('Event stream closed');
        buffer += value;
      }
    };
  };
  try {
    const tabs = await Promise.all([openTab(), openTab()]);
    for (const next of tabs) expect((await next()).cards).toHaveLength(1);
    await setHidden('Studio', true);
    for (const next of tabs) {
      expect(await next()).toMatchObject({ cards: [], contextVisibility: { hiddenContextIds: ['Studio'] } });
    }
    await setHidden('Studio', false);
    for (const next of tabs) expect((await next()).cards).toHaveLength(1);
  } finally {
    controller.abort();
  }
});
