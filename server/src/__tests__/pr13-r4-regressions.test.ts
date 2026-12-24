import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as healthCollector from '../collectors/health.js';
import * as trackers from '../collectors/trackers.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore, closedIn } from '../t3-host/asks.js';
import type { Message, ShellThread } from '../t3-host/types.js';
import type { RuntimeConfig } from '../types.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr13-r4-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

describe('Paired-machine asks after Codex R4', () => {
  const ENV = 'workstation-alpha';
  const THREAD = 'same-thread';
  const cardId = (askId: string) => `@${ENV}/${THREAD}/${askId}`;
  const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number): Message => ({
    id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: role === 'user' ? 'user' : 'agent',
  });
  const needs = (what: string) => `NEEDS YOU\nNeeds operator: ${what}\nDefault: wait`;
  const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
  const row = (overrides: Partial<ShellThread> = {}): ShellThread => ({
    id: THREAD, title: 'Build a layout', status: 'completed', providerInstanceId: 'provider',
    modelSelection: { model: 'model-1' }, updatedAt: at(0), createdBy: 'user', latestVisibleMessage: null, ...overrides,
  });
  // T3's shell schema lets a thread list row leave out `latestRunId`. These rows do.
  const failedRow = (latestVisibleMessage: Message | null, overrides: Partial<ShellThread> = {}) => row({
    status: 'failed', latestVisibleMessage, latestRunStartedAt: at(2), updatedAt: at(3), ...overrides,
  });
  const failedRuns = [{ id: 'run-1', status: 'failed', startedAt: at(2) }];
  const progress = (count: number, fromMinute: number) => Array.from({ length: count }, (_, i): Message => ({
    id: 'progress-' + i, role: 'assistant', text: 'Still working, step ' + i,
    updatedAt: new Date(BASE + fromMinute * 60_000 + (i + 1) * 1000).toISOString(), createdBy: 'agent',
  }));

  function machine() {
    const store = new Store(':memory:');
    const asks = new EnvironmentAskStore(store.db);
    const config = {
      t3EnvironmentId: 'this-device',
      workspaces: [{ id: 'alpha', label: 'alpha', threadTitlePatterns: ['layout'], commsFilePatterns: [], trackerSources: [] }],
    } as unknown as RuntimeConfig;
    const adapter = {
      host: { id: ENV, name: 'Studio', kind: 'desktop', activeRoute: 'tailnet', linkOut: null, enabled: true, addedAt: at(0) },
      status: 'online',
    } as unknown as T3HostAdapter;
    const start = () => {
      const aggregate = new EnvironmentAggregator(config, asks, store);
      aggregate.attach(adapter);
      const opened: string[] = [];
      aggregate.onOpened = (card) => opened.push(card.id);
      return { aggregate, opened };
    };
    const open = () => asks.open(ENV, THREAD).map((a) => a.askId);
    return { store, asks, start, open };
  }

  it('keeps the open FAILED report through two restarts whose thread list names no run, and a read that no longer holds it', () => {
    const { asks, start, open } = machine();
    start().aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report)] });
    expect(open()).toEqual(['failed-report']);

    // Restart 1: the thread list has no message bodies and no run ID. The full read follows.
    const first = start();
    first.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null)] });
    expect(open()).toEqual(['failed-report']);
    first.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report], runtimeRequests: [], runs: failedRuns,
    } });
    expect(open()).toEqual(['failed-report']);

    // Restart 2 the same way, then a read whose window no longer holds the report.
    const second = start();
    second.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null)] });
    expect(open()).toEqual(['failed-report']);
    second.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [said('older', 'assistant', 'Starting the build', 1)], runtimeRequests: [], runs: failedRuns,
    } });
    expect(open()).toEqual(['failed-report']);
    expect(second.aggregate.feed().cards.map((c) => c.id)).toEqual([cardId('failed-report')]);
    expect(second.aggregate.feed().workstreams.map((w) => [w.status, w.blockedOnMeCount])).toEqual([['needs_you', 1]]);
    expect(asks.get(cardId('failed:' + at(2)))).toBeNull();
    expect([...first.opened, ...second.opened]).toEqual([]);
  });

  it('still files a newer failure over an older report when the thread list names no run', () => {
    const { asks, start, open } = machine();
    start().aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report)] });
    const { aggregate } = start();
    // A run that started after the report failed too.
    aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, { latestRunStartedAt: at(4), updatedAt: at(5) })] });
    expect(open()).toEqual(['failed:' + at(4)]);
    expect(asks.get(cardId('failed-report'))).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
  });

  it('closes an open FAILED report once a full read after a restart shows a person answered it', () => {
    const { asks, start, open } = machine();
    start().aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report)] });
    const answer = said('answer', 'user', 'Retry with the cache cleared.', 4);
    const { aggregate } = start();
    aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null)] });
    expect(open()).toEqual(['failed-report']);
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report, answer], runtimeRequests: [], runs: failedRuns,
    } });
    // The reply check and the inbox agree: the run waits on nobody.
    expect(closedIn(asks.get(cardId('failed-report'))!, [report, answer])).not.toBeNull();
    expect(open()).toEqual([]);
    expect(asks.get(cardId('failed-report'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
    expect(aggregate.feed().cards).toEqual([]);
    expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'failed-report' })).not.toBeNull();
  });

  it('never opens again an answered FAILED report that an earlier inference closed', () => {
    const { asks, start, open, store } = machine();
    start().aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report)] });
    store.db.prepare(`UPDATE environment_asks SET status = 'done', resolution_note = 'superseded_in_t3', resolved_at = ?
      WHERE id = ?`).run(at(4), cardId('failed-report'));
    const { aggregate } = start();
    aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null)] });
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report, said('answer', 'user', 'Retry with the cache cleared.', 4)], runtimeRequests: [], runs: failedRuns,
    } });
    expect(open()).toEqual([]);
    expect(asks.get(cardId('failed-report'))).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
    expect(aggregate.feed().cards).toEqual([]);
  });

  it('counts a reply written the same moment as the ask, and listed after it, as its answer', () => {
    const q = said('q', 'assistant', needs('Pick a colour'), 5);
    const reply = said('reply', 'user', 'Blue, please.', 5);
    const ask = { kind: 'closing' as const, askId: 'q', askAt: q.updatedAt };
    expect(closedIn(ask, [q, reply])).not.toBeNull();
    // Listed before the ask, a message from the same moment answers an earlier ask, never this one.
    expect(closedIn(ask, [reply, q])).toBeNull();
    // A FAILED report is answered the same way.
    const retry = said('retry', 'user', 'Retry.', 3);
    expect(closedIn({ kind: 'failed', askId: report.id, askAt: report.updatedAt }, [report, retry])).not.toBeNull();
    expect(closedIn({ kind: 'failed', askId: report.id, askAt: report.updatedAt }, [retry, report])).toBeNull();

    const { asks, start, open } = machine();
    const { aggregate } = start();
    aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: q, updatedAt: at(5) })] });
    expect(open()).toEqual(['q']);
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: reply });
    expect(open()).toEqual([]);
    expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
    expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'q' })).not.toBeNull();
  });

  it('closes the ask of a run that was undone together with a later one, also after a restart', () => {
    for (const restarts of [false, true]) {
      const { asks, start, open } = machine();
      let { aggregate } = start();
      const read = (messages: Message[], ...runs: { id: string; status: string; startedAt: string; completedAt: string }[]) =>
        aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages, runtimeRequests: [], runs } });
      aggregate.update(ENV, { type: 'snapshot', threads: [row({ updatedAt: at(5) })] });
      read([{ ...said('begins', 'user', 'Build a layout', 1), runId: 'run-1' }, { ...said('q', 'assistant', needs('Pick a colour'), 5), runId: 'run-1' }],
        { id: 'run-1', status: 'completed', startedAt: at(1), completedAt: at(5) });
      expect(open()).toEqual(['q']);
      if (restarts) ({ aggregate } = start());
      const undone = row({ updatedAt: at(7), status: 'rolled_back', latestRunId: 'run-2', latestRunStartedAt: at(6) });
      aggregate.update(ENV, { type: 'snapshot', threads: [undone] });
      // Of the two runs that a person undid, T3 names the newest alone.
      read([{ ...said('note', 'user', 'A note from another thread.', 6), createdBy: 'agent', runId: 'run-2' }],
        { id: 'run-2', status: 'rolled_back', startedAt: at(6), completedAt: at(7) });
      expect([restarts, open()]).toEqual([restarts, []]);
      expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
    }
  });

  it('keeps an ask that a read around it leaves out, until a person goes back to before its run', () => {
    for (const count of [200, 201]) {
      const { asks, start, open } = machine();
      const { aggregate } = start();
      const q = { ...said('q', 'assistant', needs('Pick a colour'), 5), runId: 'run-1' };
      aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: q, updatedAt: at(5) })] });
      const messages = [said('begins', 'user', 'Build a layout', 1), ...progress(count - 1, 6)];
      const read = (status: string) => {
        const runs = [{ id: 'run-1', status, startedAt: at(1), completedAt: at(300) }];
        aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages, runtimeRequests: [], runs } });
        return [closedIn(asks.get(cardId('q'))!, messages, runs), open()];
      };
      expect([count, ...read('completed')]).toEqual([count, null, ['q']]);
      expect([count, ...read('rolled_back')]).toEqual([count, 'superseded_in_t3', []]);
      expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
      expect(aggregate.feed().cards).toEqual([]);
    }
  });

  it('keeps an ask that a long read starting after it says nothing about', () => {
    const { asks, start, open } = machine();
    const { aggregate } = start();
    const q = said('q', 'assistant', needs('Pick a colour'), 5);
    aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: q, updatedAt: at(5) })] });
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages: progress(201, 6), runtimeRequests: [], runs: [] } });
    expect(open()).toEqual(['q']);
    expect(asks.get(cardId('q'))?.status).toBe('open');
  });
});

describe('Mixed triage cards while Plane cannot be read', () => {
  type CollectedItem = Awaited<ReturnType<typeof trackers.collectLinearTrackers>>['items'][number];
  const tracked = (source: 'linear' | 'plane', id: string, issueKey: string, title: string, due: string): CollectedItem => ({
    id, source, workspace: 'visible', issueKey, title, stateName: 'Todo', stateGroup: 'unstarted', priority: 'high',
    assigneeName: 'Operator', ownerBucket: 'me', dueDate: due, isOverdue: false, isDueToday: true, url: null,
    projectName: 'Web', updatedAt: at(0), ownerScopes: [],
  });
  const DAY_1 = new Date('2026-12-21T05:00:00.000Z');
  const DAY_2 = new Date('2026-12-22T05:00:00.000Z');

  async function inbox() {
    const dir = temporary();
    vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'missing.json'));
    const none = path.join(dir, 'none');
    const workspace = (id: string, trackerSources: ('linear' | 'plane')[]) => ({
      id, label: id, threadTitlePatterns: [id], commsFilePatterns: [], trackerSources,
    });
    const server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: {
      t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
      vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none, operatorNames: ['Operator'],
      workspaces: [workspace('visible', ['linear', 'plane']), workspace('hidden', ['linear'])],
    } });
    cleanup.push(() => server.app.close());
    vi.spyOn(healthCollector, 'collectHealthAndUsage').mockResolvedValue({
      health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [],
    });
    const hide = await server.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'hidden', hidden: true } });
    expect(hide.statusCode).toBe(200);
    return server;
  }
  const triage = (store: Store, workspace: string) => store.listCards()
    .filter((c) => c.kind === 'tracker_triage' && c.workspace === workspace);

  /** Day 1: a snoozed card holds a Linear issue and a Plane work item. Day 2: the issue moved to the hidden workspace and Plane answers 429. */
  async function nextDayDuringPlaneOutage(beforeDay2?: (store: Store) => void) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(DAY_1);
    const { store, sync } = await inbox();
    const day1 = trackers.getTodayPkt();
    const issue = tracked('linear', 'linear:issue-1', 'WEB-1', 'Ship the layout', day1);
    const workItem = tracked('plane', 'plane:project-1:item-1', 'OPS-7', 'Renew the certificate', day1);
    const linear = vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [issue], error: null });
    const plane = vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: [workItem], error: null });
    await sync.syncNow(false);
    const [mixed] = triage(store, 'visible');
    expect([...mixed.metadata.trackerItemIds as string[]].sort()).toEqual(['linear:issue-1', 'plane:project-1:item-1']);
    store.updateCardStatus(mixed.id, 'snoozed', { snoozedUntil: new Date(Date.now() + 60 * 60_000).toISOString() });

    vi.setSystemTime(DAY_2);
    linear.mockResolvedValue({
      items: [{ ...issue, workspace: 'hidden', isOverdue: true, isDueToday: false }], error: null,
    });
    plane.mockResolvedValue({ items: [], error: 'Plane API error 429' });
    beforeDay2?.(store);
    const snapshot = await sync.syncNow(false);
    return { store, snapshot, mixed };
  }

  it('closes yesterday\'s mixed card for today\'s Plane card, so the moved Linear issue never shows twice or at all', async () => {
    const { store, snapshot, mixed } = await nextDayDuringPlaneOutage();
    // Not on an open card, and not on the closed one the Done list shows either.
    const shown = JSON.stringify(snapshot.cards);
    expect(shown).not.toContain('WEB-1');
    expect(shown).not.toContain('Ship the layout');
    const open = snapshot.cards.filter((c) => c.kind === 'tracker_triage' && c.status !== 'done');
    expect(open.map((c) => [c.workspace, c.status, c.metadata.trackerItemIds])).toEqual([
      ['visible', 'open', ['plane:project-1:item-1']],
    ]);
    expect(open[0].id).not.toBe(mixed.id);
    expect(store.getCardById(mixed.id)).toMatchObject({
      status: 'done', resolutionNote: 'all_due_items_cleared', snoozedUntil: null,
      metadata: { trackerItemIds: ['plane:project-1:item-1'] },
    });
    expect(triage(store, 'hidden').map((c) => [c.status, c.metadata.trackerItemIds])).toEqual([['open', ['linear:issue-1']]]);
  });

  it('keeps on a mixed card that today\'s cards do not replace only its Plane items, written again without the Linear issue', async () => {
    // Today's card leaves the Plane item out, so the old card is the only one that holds it.
    const { store, snapshot, mixed } = await nextDayDuringPlaneOutage((store) => {
      store.db.prepare(`UPDATE tracker_items SET owner_bucket = 'others' WHERE id = ?`).run('plane:project-1:item-1');
    });
    const shown = JSON.stringify(snapshot.cards);
    expect(shown).not.toContain('WEB-1');
    expect(shown).not.toContain('Ship the layout');
    const kept = store.getCardById(mixed.id)!;
    expect(kept).toMatchObject({
      status: 'open', title: '1 tracker item due (1 overdue)', summary: 'OPS-7: Renew the certificate',
      sender: 'Plane', channel: 'Plane', metadata: { trackerItemIds: ['plane:project-1:item-1'] },
    });
    expect(kept.body).toMatch(/^- \[OPS-7\] Renew the certificate \(Todo, due \d{4}-\d{2}-\d{2}\)$/);
    expect(kept.items.map((item) => item.ask)).toEqual(['OPS-7: Renew the certificate (Todo)']);
    expect(snapshot.cards.filter((c) => c.kind === 'tracker_triage').map((c) => c.id)).toEqual([mixed.id]);
  });
});

describe('The Inbox Plane reader after Codex R4', () => {
  const PLANE = 'https://plane.example.test';
  const API = `${PLANE}/api/v1/workspaces/demo/`;

  function runtime(dir = temporary()): RuntimeConfig {
    fs.writeFileSync(path.join(dir, 'plane.env'), 'PLANE_API_KEY=plane_test\n');
    vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'missing.json'));
    return {
      ...loadConfig(dir),
      workspaces: [{ id: 'visible', label: 'visible', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: ['plane'] }],
      planeEnvFile: path.join(dir, 'plane.env'), planeBaseUrl: PLANE, planeWorkspaceSlug: 'demo',
      operatorEmail: 'operator@example.com', operatorNames: ['Operator'],
    };
  }
  const issue = (id: string, sequence: number, due: string | null) => ({
    id, sequence_id: sequence, name: id + ' title', priority: 'high', state: 's1', assignees: ['m1'],
    target_date: due, updated_at: at(0),
  });
  /** A Plane server: `projects` and `issues` answer each list request; every other list is fixed. */
  function plane(
    projects: (url: URL) => unknown,
    issues: (projectId: string, url: URL) => unknown,
  ) {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.origin !== PLANE) return new Response(null, { status: 404 });
      const route = url.pathname.replace('/api/v1/workspaces/demo/', '');
      if (route === 'projects/') return Response.json(projects(url));
      if (route === 'members/') return Response.json([{ id: 'm1', display_name: 'Operator', email: 'operator@example.com' }]);
      if (/^projects\/[^/]+\/states\/$/.test(route)) return Response.json({ results: [{ id: 's1', name: 'Todo', group: 'unstarted' }] });
      const listed = /^projects\/([^/]+)\/issues\/$/.exec(route);
      if (listed) return Response.json(issues(listed[1], url));
      throw new Error('Unexpected request ' + route);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('reads all 21 projects from a server that pages at 20 unless asked, asking 100 a page from the first request', async () => {
    const today = trackers.getTodayPkt();
    const projects = Array.from({ length: 21 }, (_, i) => ({ id: 'p' + (i + 1), name: 'Project ' + (i + 1), identifier: 'P' + (i + 1) }));
    // One server honours `per_page` up to 100, the other caps every page at its default of 20.
    for (const cap of [100, 20]) {
      const fetchMock = plane((url) => {
        const size = Math.min(Number(url.searchParams.get('per_page') ?? 20), cap);
        const page = Number(url.searchParams.get('page') ?? 1);
        const more = page * size < projects.length;
        return {
          results: projects.slice((page - 1) * size, page * size),
          next: more ? `${API}projects/?per_page=${size}&page=${page + 1}` : null,
        };
      }, (projectId) => ({ results: [issue('w-' + projectId, Number(projectId.slice(1)), today)] }));
      const { items, error } = await trackers.collectPlaneTrackers(runtime());
      expect(error).toBeNull();
      expect(items.map((i) => i.issueKey)).toEqual(projects.map((p, i) => p.identifier + '-' + (i + 1)));
      expect(items.every((i) => i.isDueToday && i.ownerBucket === 'me')).toBe(true);
      const projectUrls = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/projects/?'));
      expect(projectUrls).toEqual(cap === 100
        ? [`${API}projects/?per_page=100`]
        : [`${API}projects/?per_page=100`, `${API}projects/?per_page=100&page=2`]);
      vi.unstubAllGlobals();
    }
  });

  it('keeps one copy of a project or work item that two pages both list, so a sync stores each once', async () => {
    const today = trackers.getTodayPkt();
    const project = { id: 'p1', name: 'Website', identifier: 'WEB' };
    plane((url) => url.searchParams.get('page') === '2'
      ? { results: [project], next: null }
      : { results: [project], next: `${API}projects/?per_page=100&page=2` },
    (_projectId, url) => url.searchParams.get('page') === '2'
      ? { results: [{ ...issue('w2', 2, today), name: 'w2 title, renamed' }, issue('w3', 3, today)], next: null }
      : { results: [issue('w1', 1, today), issue('w2', 2, today)], next: `${API}projects/p1/issues/?per_page=100&page=2` });
    const { items, error } = await trackers.collectPlaneTrackers(runtime());
    expect(error).toBeNull();
    expect(items.map((i) => [i.issueKey, i.title])).toEqual([['WEB-1', 'w1 title'], ['WEB-2', 'w2 title, renamed'], ['WEB-3', 'w3 title']]);

    // The whole sync stores the three work items once each, and fails nothing.
    const dir = temporary();
    const config = runtime(dir);
    const none = path.join(dir, 'none');
    const server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: {
      ...config, t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
      vaultDir: none, wattsonDir: none, linearEnvFile: none,
    } });
    cleanup.push(() => server.app.close());
    vi.spyOn(healthCollector, 'collectHealthAndUsage').mockResolvedValue({
      health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [],
    });
    await expect(server.sync.syncNow(false)).resolves.toBeDefined();
    expect(server.store.listTrackerItems().map((t) => [t.issueKey, t.title]).sort()).toEqual([
      ['WEB-1', 'w1 title'], ['WEB-2', 'w2 title, renamed'], ['WEB-3', 'w3 title'],
    ]);
  });
});
