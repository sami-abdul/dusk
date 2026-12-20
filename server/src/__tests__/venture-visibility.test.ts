import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import { PushService } from '../services/push.js';
import type {
  CommsItem, DashboardSnapshot, HealthCheck, InboxCard, TrackerItem, VentureVisibilityState, WorkspaceDefinition,
} from '../types.js';
import { listVentures } from '../visibility/service.js';

type NewCard = Omit<InboxCard, 'id' | 'updatedAt'>;
/** This server always sends the state. Only an older one leaves it out. */
type Snapshot = DashboardSnapshot & { ventureVisibility: VentureVisibilityState };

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

const workspace = (id: string, label: string, extra: Partial<WorkspaceDefinition> = {}): WorkspaceDefinition => ({
  id, label, threadTitlePatterns: [`^${id}`], commsFilePatterns: [id], trackerSources: [], ...extra,
});
const alpha = workspace('alpha', 'Venture Alpha', { description: 'Client delivery' });
const services = workspace('services', 'Studio: Services', { description: 'Client services', venture: 'Studio' });
const launch = workspace('launch', 'Studio: Launch', { venture: 'Studio' });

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

/** Every test reads its ventures from a workspaces.json on disk, the way the app does. */
const configure = (workspaces: WorkspaceDefinition[], extra: Record<string, unknown> = {}) =>
  fs.writeFileSync(file('workspaces.json'), JSON.stringify({
    t3EnvironmentId: 'local', t3DataDir: directory, t3HistoryBin: file('t3.cjs'), t3CliBin: file('t3.cjs'),
    vaultDir: directory, wattsonDir: directory, operatorNames: ['Operator'], workspaces, ...extra,
  }));
const start = async () => {
  server = await createApp({ dbPath: file('inbox.sqlite'), uploadsDir: file('uploads'), disableTimer: true });
};
const restart = async () => {
  await server.app.close();
  await start();
};

const ventures = async (): Promise<VentureVisibilityState & { backgroundSyncNote: string }> =>
  (await server.app.inject('/api/settings/ventures')).json();
const snapshot = async (query = ''): Promise<Snapshot> =>
  (await server.app.inject(`/api/snapshot${query}`)).json();
const patch = (payload: unknown) =>
  server.app.inject({ url: '/api/settings/ventures', method: 'PATCH', payload: payload as object });
const setHidden = async (ventureId: string, hidden: boolean): Promise<Snapshot> => {
  const res = await patch({ ventureId, hidden });
  expect(res.statusCode).toBe(200);
  return res.json().snapshot;
};

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-ventures-'));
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

describe('venture list', () => {
  it('treats every workspace that names no venture as its own', () => {
    const beta = workspace('beta', 'Venture Beta');
    expect(listVentures([alpha, beta])).toEqual([
      { id: 'alpha', label: 'Venture Alpha', description: 'Client delivery', workspaceIds: ['alpha'] },
      { id: 'beta', label: 'Venture Beta', description: null, workspaceIds: ['beta'] },
    ]);
  });

  it('groups workspaces that name the same venture', () => {
    expect(listVentures([services, alpha, launch])).toEqual([
      {
        id: 'Studio', label: 'Studio', description: 'Studio: Services, Studio: Launch',
        workspaceIds: ['services', 'launch'],
      },
      { id: 'alpha', label: 'Venture Alpha', description: 'Client delivery', workspaceIds: ['alpha'] },
    ]);
  });

  it('accepts group as another name for venture and ignores values that are not names', () => {
    const members = [
      workspace('a', 'A', { group: ' Studio ' }),
      workspace('b', 'B', { venture: 'Studio', group: 'Ignored' }),
      workspace('c', 'C', { venture: '  ', group: 'Studio' }),
      workspace('d', 'D', { venture: '' }),
      workspace('e', 'E', { venture: 7 as unknown as string }),
    ];
    expect(listVentures(members).map(({ id, workspaceIds }) => [id, workspaceIds])).toEqual([
      ['Studio', ['a', 'b', 'c']], ['d', ['d']], ['e', ['e']],
    ]);
  });

  it('adds a workspace to the one its venture names, under that label', () => {
    const extra = workspace('extra', 'Extra', { venture: 'alpha' });
    expect(listVentures([alpha, extra])).toEqual([{
      id: 'alpha', label: 'Venture Alpha', description: 'Venture Alpha, Extra', workspaceIds: ['alpha', 'extra'],
    }]);
  });

  it('follows workspaces.json', async () => {
    expect(await ventures()).toEqual({
      ventures: [
        {
          ventureId: 'alpha', label: 'Venture Alpha', description: 'Client delivery', workspaceIds: ['alpha'],
          hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null,
        },
        {
          ventureId: 'Studio', label: 'Studio', description: 'Studio: Services, Studio: Launch',
          workspaceIds: ['services', 'launch'],
          hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null,
        },
      ],
      hiddenVentureIds: [],
      hiddenWorkspaceIds: [],
      backgroundSyncNote: 'Hidden ventures keep syncing and running in the background.',
    });

    configure([alpha, workspace('beta', 'Venture Beta')]);
    await restart();
    expect((await ventures()).ventures.map((venture) => venture.label)).toEqual(['Venture Alpha', 'Venture Beta']);
  });
});

describe('saved choices', () => {
  it('survive a restart', async () => {
    await setHidden('Studio', true);
    const saved = await ventures();
    expect(saved).toMatchObject({ hiddenVentureIds: ['Studio'], hiddenWorkspaceIds: ['services', 'launch'] });
    expect(saved.ventures[1]).toMatchObject({ hidden: true, updatedAt: expect.any(String) });

    await restart();
    expect(await ventures()).toEqual(saved);
    expect((await snapshot()).workspaces.map((ws) => ws.id)).toEqual(['alpha']);

    await setHidden('Studio', false);
    await restart();
    expect((await ventures()).hiddenVentureIds).toEqual([]);
  });

  it('outlive a venture that leaves workspaces.json for a while', async () => {
    await setHidden('Studio', true);
    configure([alpha]);
    await restart();
    expect(await ventures()).toMatchObject({ ventures: [{ ventureId: 'alpha' }], hiddenVentureIds: [] });
    configure([alpha, services]);
    await restart();
    expect((await ventures()).hiddenWorkspaceIds).toEqual(['services']);
  });

  it('can be replaced all at once', async () => {
    await setHidden('Studio', true);
    const swapped = await patch({ hiddenVentureIds: ['alpha'] });
    expect(swapped.json()).toMatchObject({ ok: true, hiddenVentureIds: ['alpha'], hiddenWorkspaceIds: ['alpha'] });
    expect((await patch({ hiddenVentureIds: [] })).json()).toMatchObject({ hiddenVentureIds: [] });
  });

  it('keep the time of the last real change', async () => {
    await setHidden('Studio', true);
    const [, studio] = (await ventures()).ventures;
    await setHidden('Studio', true);
    await setHidden('alpha', true);
    expect((await ventures()).ventures[1].updatedAt).toBe(studio.updatedAt);
  });

  it.each([
    [{ ventureId: 'Missing', hidden: true }],
    [{ hiddenVentureIds: ['alpha', 'Missing'] }],
    [{ ventureId: 'alpha' }],
    [{ ventureId: 'alpha', hidden: 'yes' }],
    [{ ventureId: 'alpha', hidden: true, hiddenVentureIds: ['Studio'] }],
    [{ hiddenVentureIds: 'alpha' }],
    [{}],
    [[]],
  ])('reject %j without saving any of it', async (payload) => {
    await setHidden('Studio', true);
    const before = await ventures();
    const emitted = vi.spyOn(server.sync, 'emitSnapshot');
    const res = await patch(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toEqual(expect.any(String));
    expect(emitted).not.toHaveBeenCalled();
    expect(await ventures()).toEqual(before);
  });

  it('need the access token when the host has one', async () => {
    configure([alpha, services, launch], { apiToken: 'test-token' });
    await restart();
    expect((await patch({ ventureId: 'alpha', hidden: true })).statusCode).toBe(401);
    expect((await server.app.inject('/api/settings/ventures')).statusCode).toBe(401);
  });
});

describe('snapshot of a hidden venture', () => {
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
    // A thread renamed into Venture Alpha belongs there, whatever its earlier card says.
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
    expect(hidden.rules.map((rule) => rule.reason).sort()).toEqual(['alpha rule', 'shared rule']);
    expect(hidden.recentAudit.map((entry) => entry.targetId).sort()).toEqual([
      'alpha-1', 'alpha-open', 'alpha-question', 'app', 'old-alpha', 't-alpha',
    ]);
    // Settings still lists it, with what it holds.
    expect(hidden.ventureVisibility.hiddenWorkspaceIds).toEqual(['services', 'launch']);
    expect(hidden.ventureVisibility.ventures).toMatchObject([
      { ventureId: 'alpha', hidden: false, activeItemCount: 2 },
      { ventureId: 'Studio', hidden: true, activeItemCount: 4 },
    ]);

    const rows = ({ snapshotSeq: _seq, ventureVisibility: _state, ...rest }: Snapshot) => rest;
    expect(rows(await snapshot('?includeHidden=1'))).toEqual(rows(before));
    expect(rows(await setHidden('Studio', false))).toEqual(rows(before));
  });

  it('gives the rows it frees to visible ventures', async () => {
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

  it('keeps host alerts in view while any venture is', async () => {
    addCard('expired-sign-in', 'services', { kind: 'auth_grant', sourceRef: 'health:sub-auth:slot' });
    addAudit('card', 'expired-sign-in');
    const hidden = await setHidden('Studio', true);
    expect(hidden.cards).toMatchObject([{ id: 'expired-sign-in', workspace: 'alpha' }]);
    expect(hidden.recentAudit).toMatchObject([{ targetId: 'expired-sign-in' }]);
    expect(hidden.counts.needsYou).toBe(1);
    expect(hidden.ventureVisibility.ventures[1].activeItemCount).toBe(0);
    expect(server.store.getCardById('expired-sign-in')?.workspace).toBe('services');
    expect((await setHidden('alpha', true)).cards).toEqual([]);
  });

  it('can be empty, with every venture still listed', async () => {
    seedEveryWorkspace();
    const { snapshot: hidden } = (await patch({ hiddenVentureIds: ['alpha', 'Studio'] })).json();
    expect(hidden.workspaces).toEqual([]);
    expect(shownWorkspaces(hidden)).toEqual(everyList([]));
    expect(hidden.counts).toMatchObject({ needsYou: 0, urgent: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0 });
    expect(hidden.ventureVisibility.ventures).toHaveLength(2);
  });
});

describe('background work of a hidden venture', () => {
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

  it('collects the same as for a visible one, and shows it the moment the venture is visible', async () => {
    await setHidden('Studio', true);
    newWorkFor('alpha');
    newWorkFor('services');
    const synced = await server.sync.syncNow();

    // Both ventures got the same new work, and only the visible one shows it.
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
    expect(synced.ventureVisibility?.ventures[1]).toMatchObject({ hidden: true, activeItemCount: 3 });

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
    expect(await server.sync.syncT3Fast()).toMatchObject({ ran: true, snapshot: { cards: [], workstreams: [] } });
    expect(collected('services')).toMatchObject({
      cards: [['decision', 'open', expect.stringContaining('Which region')]],
      workstreams: [['services rollout', 'needs_you', 1]],
    });
    expect(await setHidden('Studio', false)).toMatchObject({
      cards: [{ workspace: 'services' }], workstreams: [{ title: 'services rollout' }],
    });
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

  it('does not alert, and showing the venture does not replay what was missed', async () => {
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
    // A broken connector holds up every venture, so it alerts wherever its card is filed.
    sources.health = [{
      id: 'connector:mail', category: 'connector', name: 'Mail', state: 'broken', summary: 'Connection refused',
      detail: null, repairHint: null, lastCheckedAt: minutesAgo(1), lastSuccessAt: null,
    }];
    sources.alerts = [card('mail', 'services', { kind: 'connector_alert', metadata: { checkId: 'connector:mail' } })];
    expect(await alerts()).toEqual(['Repair Mail', 'alpha rollout']);
    expect(server.store.listCards('open').map((c) => c.threadTitle)).toContain('services pricing');

    await setHidden('Studio', false);
    expect(await alerts()).toEqual(['Repair Mail', 'alpha rollout']);
    askInThread('t-launch', 'launch page', 'Which headline should I use?', new Date().toISOString());
    expect(await alerts()).toEqual(['Repair Mail', 'alpha rollout', 'launch page']);
  }, 15_000);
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
      expect(await next()).toMatchObject({ cards: [], ventureVisibility: { hiddenVentureIds: ['Studio'] } });
    }
    await setHidden('Studio', false);
    for (const next of tabs) expect((await next()).cards).toHaveLength(1);
  } finally {
    controller.abort();
  }
});
