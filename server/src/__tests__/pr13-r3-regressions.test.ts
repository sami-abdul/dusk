import { BRAND } from '@dusk/shared/brand';
import Fastify from 'fastify';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as healthCollector from '../collectors/health.js';
import * as trackers from '../collectors/trackers.js';
import { loadConfig } from '../config.js';
import {
  ConnectorStore, createConnectorRuntime, getConnectorCatalogEntry, registerConnectorRoutes, registerRemoteMcpServer,
  sanitizeEndpointUrl, validateRemoteMcpUrl, type OAuthHttpResponse, type OAuthHttpTransport,
} from '../connectors/index.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { closedBy, emptyEvidence, EnvironmentAskStore, markOf, MAX_MARKS, closedIn } from '../t3-host/asks.js';
import type { Message, ShellThread } from '../t3-host/types.js';
import type { InboxCard, RuntimeConfig } from '../types.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr13-r3-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const BASE = Date.parse('2026-12-20T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

describe('Paired-machine asks after Codex R3', () => {
  const ENV = 'workstation-alpha';
  const THREAD = 'same-thread';
  const cardId = (askId: string) => `@${ENV}/${THREAD}/${askId}`;
  const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number): Message => ({
    id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: role === 'user' ? 'user' : 'agent',
  });
  const needs = (what: string) => `NEEDS YOU\nNeeds operator: ${what}\nDefault: wait`;
  const row = (overrides: Partial<ShellThread> = {}): ShellThread => ({
    id: THREAD, title: 'Build a layout', status: 'completed', providerInstanceId: 'provider',
    modelSelection: { model: 'model-1' }, updatedAt: at(0), createdBy: 'user', latestVisibleMessage: null, ...overrides,
  });
  const progress = (count: number, fromMinute: number) => Array.from({ length: count }, (_, i) => ({
    id: 'progress-' + i, role: 'assistant' as const, text: 'Still working, step ' + i,
    updatedAt: new Date(BASE + fromMinute * 60_000 + (i + 1) * 1000).toISOString(), createdBy: 'agent',
  }));

  function machine(localId = 'this-device') {
    const store = new Store(':memory:');
    const asks = new EnvironmentAskStore(store.db);
    const config = {
      t3EnvironmentId: localId,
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

  it('places a late answer to an older ask by its time, so it never closes the newer ask', () => {
    const { asks, start, open } = machine();
    const { aggregate } = start();
    const q1 = said('q1', 'assistant', needs('Pick a colour'), 1);
    const q2 = said('q2', 'assistant', needs('Pick a size'), 5);
    // The person answered q1 at minute 3. That message reaches this inbox only after q2.
    const answer = said('answer-q1', 'user', 'Blue, please.', 3);
    aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: q1, updatedAt: at(1) })] });
    expect(open()).toEqual(['q1']);
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: q2 });
    expect(open()).toEqual(['q2']);
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: answer });
    expect(open()).toEqual(['q2']);
    expect(asks.get(cardId('q2'))?.status).toBe('open');
    // T3's own read, in its order, agrees: the thread still waits on q2, and a reply to it may go out.
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages: [q1, answer, q2], runtimeRequests: [], runs: [] } });
    expect(open()).toEqual(['q2']);
    expect(aggregate.feed().cards.map((c) => c.id)).toEqual([cardId('q2')]);
    expect(closedIn(asks.get(cardId('q2'))!, [q1, answer, q2])).toBeNull();
    // A person's message after q2 does answer it.
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: said('answer-q2', 'user', 'Medium.', 6) });
    expect(open()).toEqual([]);
    expect(asks.get(cardId('q2'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
  });

  it('never counts a person\'s message written before an ask as its answer, wherever the message sits', () => {
    const q2 = said('q2', 'assistant', needs('Pick a size'), 5);
    const early = said('answer-q1', 'user', 'Blue, please.', 3);
    const ask = { kind: 'closing' as const, askId: 'q2', askAt: q2.updatedAt };
    // The early message listed after the ask, as a store that appended it would hold it.
    const evidence = { ...emptyEvidence(), marks: [markOf(q2), markOf(early)] };
    expect(closedBy(ask, evidence)).toBeNull();
    expect(closedBy(ask, { ...evidence, marks: [...evidence.marks, markOf(said('late', 'user', 'Medium.', 6))] }))
      .toBe('answered_in_t3');
  });

  it('keeps an open FAILED report through a restart whose thread list has no bodies, then the full read', () => {
    const { asks, start, open } = machine();
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    const failedRow = (latestVisibleMessage: Message | null) => row({
      status: 'failed', latestVisibleMessage, latestRunId: 'run-1', latestRunStartedAt: at(2), updatedAt: at(3),
    });
    const before = start();
    before.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report)] });
    expect(open()).toEqual(['failed-report']);
    expect(before.opened).toEqual([cardId('failed-report')]);

    // Restart: the thread list names the failed run but carries no message bodies.
    const after = start();
    after.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null)] });
    expect(open()).toEqual(['failed-report']);
    expect(asks.get(cardId('failed:run-1'))).toBeNull();
    expect(after.opened).toEqual([]);
    // The full read holds the report again. It stays the run's one open card.
    after.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report], runtimeRequests: [], runs: [{ id: 'run-1', status: 'failed', startedAt: at(2) }],
    } });
    expect(open()).toEqual(['failed-report']);
    expect(after.aggregate.feed().cards.map((c) => c.id)).toEqual([cardId('failed-report')]);
    expect(after.aggregate.feed().workstreams.map((w) => [w.status, w.blockedOnMeCount])).toEqual([['needs_you', 1]]);
    expect(after.opened).toEqual([]);
  });

  it('opens again a FAILED report that a run placeholder closed, once the full read shows the run still failed', () => {
    const { asks, start, open, store } = machine();
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    const failedRow = (latestVisibleMessage: Message | null) => row({
      status: 'failed', latestVisibleMessage, latestRunId: 'run-1', latestRunStartedAt: at(2), updatedAt: at(3),
    });
    start().aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report)] });
    // An earlier build let the run's placeholder close the report.
    store.db.prepare(`UPDATE environment_asks SET status = 'done', resolution_note = 'superseded_in_t3', resolved_at = ?
      WHERE id = ?`).run(at(4), cardId('failed-report'));
    const { aggregate } = start();
    aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null)] });
    expect(open()).toEqual(['failed:run-1']);
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report], runtimeRequests: [], runs: [{ id: 'run-1', status: 'failed', startedAt: at(2) }],
    } });
    expect(open()).toEqual(['failed-report']);
    expect(asks.get(cardId('failed:run-1'))).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
    // An answered report stays answered, whatever a later read says.
    asks.resolve(cardId('failed-report'), 'answered_in_dusk');
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report], runtimeRequests: [], runs: [{ id: 'run-1', status: 'failed', startedAt: at(2) }],
    } });
    expect(open()).toEqual([]);
  });

  it('finds an ask that more than one window of progress followed, the first time T3 sends the thread', () => {
    const { asks, start, open } = machine();
    const { aggregate, opened } = start();
    const ask = said('ask-id', 'assistant', needs('Pick a colour'), 1);
    const steps = progress(MAX_MARKS + 5, 2);
    aggregate.update(ENV, { type: 'snapshot', threads: [row({ updatedAt: steps.at(-1)!.updatedAt })] });
    expect(open()).toEqual([]);
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages: [ask, ...steps], runtimeRequests: [], runs: [] } });
    expect(open()).toEqual(['ask-id']);
    expect(opened).toEqual([cardId('ask-id')]);
    // More progress, one message at a time, keeps it.
    for (const step of progress(10, 30).map((m) => ({ ...m, id: 'more-' + m.id }))) {
      aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: step });
    }
    expect(open()).toEqual(['ask-id']);
    // A person's answer after all that progress closes it.
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: said('answer', 'user', 'Blue.', 40) });
    expect(asks.get(cardId('ask-id'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
  });

  it('accepts a reply to an ask that more than one window of progress followed, when T3 sends every message', () => {
    const ask = said('ask-id', 'assistant', needs('Pick a colour'), 1);
    const steps = progress(MAX_MARKS + 5, 2);
    const stored = { kind: 'closing' as const, askId: 'ask-id', askAt: ask.updatedAt };
    expect(closedIn(stored, [ask, ...steps])).toBeNull();
    // An answer or a newer closing block anywhere after it still stops the reply.
    expect(closedIn(stored, [ask, ...steps, said('answer', 'user', 'Blue.', 40)])).not.toBeNull();
    expect(closedIn(stored, [ask, said('answer', 'user', 'Blue.', 1.5), ...steps])).not.toBeNull();
    expect(closedIn(stored, [ask, ...steps, said('q2', 'assistant', needs('Pick a size'), 40)])).not.toBeNull();
    // A read that holds only the latest messages still shows nothing about the ask.
    expect(closedIn(stored, steps)).not.toBeNull();
  });

  it('leaves an ask this device already holds out of the raw feed\'s thread status, count and summaries', () => {
    const { store, start } = machine(ENV);
    const { aggregate } = start();
    const ask = said('ask-id', 'assistant', needs('Pick a colour'), 1);
    aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: ask, updatedAt: at(1) })] });
    const live: InboxCard = aggregate.feed().cards[0];
    expect(live.id).toBe(cardId('ask-id'));
    expect(aggregate.feed().workstreams.map((w) => [w.status, w.blockedOnMeCount, w.blockedOnMeSummary]))
      .toEqual([['needs_you', 1, ['Pick a colour']]]);
    // This device's own reader files the same ask, and the operator snoozes it there.
    const local = store.upsertCard({ ...live, id: 'local-ask', fingerprint: 'local-ask', threadId: THREAD, metadata: {},
      askMessageId: 'ask-id' }).card;
    store.updateCardStatus(local.id, 'snoozed', { snoozedUntil: at(60 * 24 * 365) });
    for (const feed of [aggregate.feed(), aggregate.publicFeed(new Set())]) {
      expect(feed.cards).toEqual([]);
      expect(feed.workstreams.map((w) => [w.status, w.blockedOnMeCount, w.blockedOnMeSummary])).toEqual([['idle', 0, []]]);
    }
    // One card, whichever reader brought the ask.
    expect(store.listCards('open')).toEqual([]);
    expect(store.listCards('snoozed').map((c) => c.id)).toEqual([live.id]);
  });
});

describe('A tracker outage freezes only that tracker\'s triage cards', () => {
  type CollectedItem = Awaited<ReturnType<typeof trackers.collectLinearTrackers>>['items'][number];
  const linearItem = (workspace: string): CollectedItem => ({
    id: 'linear:issue-1', source: 'linear', workspace, issueKey: 'WEB-1', title: 'Ship the layout', stateName: 'Todo',
    stateGroup: 'unstarted', priority: 'high', assigneeName: 'Operator', ownerBucket: 'me', dueDate: '2026-12-01',
    isOverdue: true, isDueToday: false, url: null, projectName: 'Web', updatedAt: at(0), ownerScopes: [],
  });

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
  const triage = (store: Store, group: string) => store.listCards()
    .filter((c) => c.kind === 'tracker_triage' && c.groupId === group);

  it('takes a snoozed Linear card along when its issue moves to a hidden workspace while Plane answers 429', async () => {
    const { store, sync } = await inbox();
    const linear = vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [linearItem('visible')], error: null });
    const plane = vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: [], error: null });
    await sync.syncNow(false);
    const [card] = triage(store, 'visible');
    expect(card).toMatchObject({ status: 'open', metadata: { trackerItemIds: ['linear:issue-1'] } });
    store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: new Date(Date.now() + 60 * 60_000).toISOString() });
    // A card that holds a Plane item is Plane's to keep while Plane cannot be read.
    const planeCard = store.upsertCard({ ...card, id: 'plane-card', fingerprint: 'plane-card', status: 'open',
      snoozedUntil: null, metadata: { trackerItemIds: ['plane:project-1:item-1'] } }).card;

    // The Linear issue moves to the hidden workspace, and Plane is rate limited.
    linear.mockResolvedValue({ items: [linearItem('hidden')], error: null });
    plane.mockResolvedValue({ items: [], error: 'Plane API error 429' });
    await sync.syncNow(false);
    expect(store.getCardById(card.id)).toMatchObject({ status: 'snoozed', groupId: 'hidden' });
    expect(store.getCardById(planeCard.id)).toMatchObject({ status: 'open', groupId: 'visible', channel: 'Plane' });

    // Once the snooze has run out, the moved issue still never shows under the visible workspace.
    store.db.prepare(`UPDATE cards SET snoozed_until = ? WHERE id = ?`).run(at(-60), card.id);
    const snapshot = await sync.syncNow(false);
    expect(snapshot.cards.filter((c) => c.kind === 'tracker_triage').map((c) => [c.id, c.status])).toEqual([[planeCard.id, 'open']]);
    expect(triage(store, 'hidden').map((c) => [c.id, c.status, c.metadata.trackerItemIds])).toEqual([[card.id, 'open', ['linear:issue-1']]]);
  });

  it('keeps every Linear item while Linear cannot be read, also those of a card with items of both, and closes the Plane ones', async () => {
    const { store, sync } = await inbox();
    vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [], error: 'Linear API error 500' });
    vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: [], error: null });
    const base = {
      kind: 'tracker_triage', workspace: 'visible', groupId: 'visible', priority: 'high', basePriority: 'high', score: 68, status: 'open',
      title: '1 tracker item due', summary: 'Due', body: 'Due', recommendedDefault: null, defaultDeadlinePkt: null,
      dueAt: null, askMessageId: null, reversibleDefault: false, items: [], threadId: null, threadTitle: null,
      threadLink: null, sourceRef: 'tracker:visible', sender: 'Linear', channel: 'Linear', buriedTurns: 0,
      askCreatedAt: at(0), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
    } as const;
    const keep = (id: string, trackerItemIds?: string[]) => store.upsertCard({
      ...base, id, fingerprint: id, metadata: trackerItemIds ? { trackerItemIds } : {},
    } as unknown as InboxCard).card;
    keep('linear-card', ['linear:issue-1']);
    keep('mixed-card', ['plane:project-1:item-1', 'linear:issue-2']);
    keep('unknown-card');
    keep('plane-card', ['plane:project-1:item-1']);
    await sync.syncNow(false);
    expect(triage(store, 'visible').map((c) => [c.id, c.status, c.sender, c.metadata.trackerItemIds]).sort()).toEqual([
      ['linear-card', 'open', 'Linear', ['linear:issue-1', 'linear:issue-2']],
      ['plane-card', 'done', 'Plane', ['plane:project-1:item-1']],
      ['unknown-card', 'open', 'Linear', undefined],
    ]);
  });
});

describe('The Inbox Plane reader follows a `next` URL like the Workstreams reader', () => {
  const PLANE = 'https://plane.example.test';
  const today = trackers.getTodayPkt();

  function runtime(): RuntimeConfig {
    const dir = temporary();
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
  /** A Plane server whose issue list pages by number: `pages[n - 1]` answers `?page=n`. */
  function plane(pages: { results: unknown[]; next?: string | null }[]) {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.origin !== PLANE) throw new Error('Request left the Plane server: ' + url.origin);
      const route = url.pathname.replace('/api/v1/workspaces/demo/', '');
      if (route === 'projects/') return Response.json({ results: [{ id: 'p1', name: 'Website', identifier: 'WEB' }] });
      if (route === 'members/') return Response.json([{ id: 'm1', display_name: 'Operator', email: 'operator@example.com' }]);
      if (route === 'projects/p1/states/') return Response.json({ results: [{ id: 's1', name: 'Todo', group: 'unstarted' }] });
      if (route === 'projects/p1/issues/') return Response.json(pages[Number(url.searchParams.get('page') ?? '1') - 1]);
      throw new Error('Unexpected request ' + route);
    });
    vi.stubGlobal('fetch', fetchMock);
    cleanup.push(() => { vi.unstubAllGlobals(); });
    return fetchMock;
  }

  it('reads a due issue on page 2 when page 1 names it only by a `next` URL', async () => {
    const fetchMock = plane([
      { results: [issue('w1', 1, null)], next: `${PLANE}/api/v1/workspaces/demo/projects/p1/issues/?per_page=100&page=2` },
      { results: [issue('w2', 2, today)], next: null },
    ]);
    const { items, error } = await trackers.collectPlaneTrackers(runtime());
    expect(error).toBeNull();
    expect(items.map((i) => [i.issueKey, i.isDueToday, i.ownerBucket])).toEqual([['WEB-1', false, 'me'], ['WEB-2', true, 'me']]);
    const issueUrls = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/issues/'));
    expect(issueUrls).toEqual([
      `${PLANE}/api/v1/workspaces/demo/projects/p1/issues/?per_page=100`,
      `${PLANE}/api/v1/workspaces/demo/projects/p1/issues/?per_page=100&page=2`,
    ]);
  });

  it('takes only the page number from a `next` URL, so the key never goes to the host it names', async () => {
    plane([
      { results: [issue('w1', 1, null)], next: 'https://elsewhere.example.test/steal?page=2' },
      { results: [issue('w2', 2, today)] },
    ]);
    const { items, error } = await trackers.collectPlaneTrackers(runtime());
    expect(error).toBeNull();
    expect(items.map((i) => i.issueKey)).toEqual(['WEB-1', 'WEB-2']);
  });

  it('files the pages that came when one repeats or a `next` URL says no page, and keeps the stored rows of the rest', async () => {
    plane([
      { results: [issue('w1', 1, null)], next: `${PLANE}/api/v1/workspaces/demo/projects/p1/issues/?page=2` },
      { results: [issue('w2', 2, today)], next: `${PLANE}/api/v1/workspaces/demo/projects/p1/issues/?page=2` },
    ]);
    const check = async (keys: string[]) => {
      const { items, error, unread, keeps, account = null } = await trackers.collectPlaneTrackers(runtime());
      expect({ error, unread, keys: items.map((i) => i.issueKey) }).toEqual({ error: null, unread: 'WEB issues pagination incomplete', keys });
      expect(['w1', 'w3'].map((id) => keeps!({ id: `plane:p1:${id}`, issueKey: id, mine: true, account }))).toEqual([false, true]);
    };
    await check(['WEB-1', 'WEB-2']);
    vi.unstubAllGlobals();
    plane([{ results: [issue('w1', 1, null)], next: `${PLANE}/api/v1/workspaces/demo/projects/p1/issues/` }]);
    await check(['WEB-1']);
  });
});

describe('Encoded path parameters are read before they are judged', () => {
  const hidden = [
    'https://mcp.example.test/v1/mcp;token%3Dtest-marker-21',
    'https://mcp.example.test/v1/mcp;token%253Dtest-marker-22',
    'https://mcp.example.test/v1/mcp%3Btoken%3Dtest-marker-23',
    'https://mcp.example.test/v1/mcp%253Baccess_token%253Dtest-marker-24',
    'https://mcp.example.test/v1/mcp;token%3D%zztest-marker-25',
  ];

  it('refuses a hand-added address whose parameter hides `token=` behind one or more layers of encoding', () => {
    for (const endpoint of hidden) {
      expect(() => validateRemoteMcpUrl(endpoint), endpoint).toThrow(expect.objectContaining({ code: 'URL_SECRET_PATH_FORBIDDEN' }));
    }
    const store = new ConnectorStore(':memory:');
    expect(() => registerRemoteMcpServer(store, { name: 'hidden', endpoint: hidden[0] }))
      .toThrow(expect.objectContaining({ code: 'URL_SECRET_PATH_FORBIDDEN' }));
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM remote_mcp_servers').get()).toMatchObject({ n: 0 });
    // A harmless encoded parameter is still allowed.
    expect(validateRemoteMcpUrl('https://mcp.example.test/v1/mcp;version%3D2')).toBe('https://mcp.example.test/v1/mcp;version%3D2');
  });

  it('strips and counts the same parameters in an imported address, like unencoded ones', () => {
    for (const endpoint of hidden) {
      const result = sanitizeEndpointUrl(endpoint);
      expect(result, endpoint).toMatchObject({ redactedCount: 1, redactedCategories: ['URL path secrets'] });
      expect(result.url).toBe('https://mcp.example.test/v1/mcp');
    }
    expect(sanitizeEndpointUrl('https://mcp.example.test/v1/mcp;version%3D2')).toMatchObject({
      url: 'https://mcp.example.test/v1/mcp', redactedCount: 0,
    });
  });
});

describe('Slack consent describes what a bot token reads', () => {
  it('names only the channels and direct messages the app is added to, never all of the person\'s', () => {
    const slack = getConnectorCatalogEntry('slack')!;
    // Slack's `scope` parameter asks for bot scopes, which reach only conversations the app is in.
    expect(slack.oauth?.defaultScopes).toEqual(['channels:read', 'channels:history', 'im:read', 'im:history', 'users:read', 'chat:write']);
    const label = (scope: string) => slack.scopeDetails.find((d) => d.scope === scope)!.label;
    expect(slack.description).toBe(`Reads the full message history of public channels ${BRAND.name} is added to, and of direct `
      + `messages with ${BRAND.name}, to find what waits on you. Send only the replies you confirm.`);
    expect(label('chat:write')).toBe('Post replies you confirm');
    expect(label('channels:history')).toBe(`Read the full message history of public channels ${BRAND.name} is added to`);
    expect(label('im:read')).toBe(`List direct messages with ${BRAND.name}`);
    expect(label('im:history')).toBe(`Read the full history of direct messages with ${BRAND.name}`);
    const copy = [slack.description, ...slack.scopeDetails.map((d) => d.label)].join('\n');
    expect(copy).not.toMatch(/your (public )?channels|your direct messages|channels you are in|joined/i);
  });
});

describe('A slow disconnect never clears the next account\'s sign-in alert', () => {
  const ORIGIN = 'http://127.0.0.1:8470';
  const SLACK_ENV = { DUSK_OAUTH_SLACK_CLIENT_ID: 'slack-client', DUSK_OAUTH_SLACK_CLIENT_SECRET: 'slack-secret' };
  const SCOPES = ['channels:read', 'channels:history', 'im:read', 'im:history', 'users:read'];

  it('clears the old account\'s alert before Slack is asked to revoke, and keeps one raised for the new account', async () => {
    const calls: string[] = [];
    let releaseRevoke: ((res: OAuthHttpResponse) => void) | null = null;
    const transport: OAuthHttpTransport = {
      postForm(url, form) {
        if (/revoke/.test(url)) {
          calls.push('revoke');
          return new Promise((resolve) => { releaseRevoke = resolve; });
        }
        calls.push(form.grant_type);
        return Promise.resolve({ status: 200, body: JSON.stringify({
          ok: true, access_token: 'xoxb-' + crypto.randomUUID(), refresh_token: 'refresh-' + crypto.randomUUID(),
          expires_in: 3600, scope: SCOPES.join(','),
        }) });
      },
    };
    const runtime = createConnectorRuntime({
      db: new DatabaseSync(':memory:'), vaultDir: null, allowedOrigins: new Set([ORIGIN]), defaultOrigin: ORIGIN,
      masterKey: crypto.randomBytes(32), env: SLACK_ENV, oauthTransport: transport,
    });
    const app = Fastify();
    registerConnectorRoutes(app, runtime);
    cleanup.push(() => app.close());
    const connect = async (code: string) => {
      const started = runtime.oauthManager.startAuthorization({ connectorId: 'slack', redirectUri: `${ORIGIN}/api/connectors/slack/oauth/callback` });
      await runtime.oauthManager.handleCallback({ connectorId: 'slack', code, state: started.state });
    };
    const alerts = () => runtime.healthMonitor.listRecoveryAlertCards().map((card) => card.summary);

    await connect('code-1');
    runtime.healthMonitor.fileRecoveryAlert('slack', 'token_revoked', 'The first account was rejected.');
    expect(alerts()).toEqual(['The first account was rejected.']);
    const disconnect = app.inject({ method: 'POST', url: '/api/connectors/slack/revoke' });
    await vi.waitFor(() => expect(calls).toContain('revoke'));
    // The old account's alert went with its local token, while Slack has not answered yet.
    expect(alerts()).toEqual([]);
    // A new account links while that call is out, and its own session fails.
    await connect('code-2');
    runtime.healthMonitor.fileRecoveryAlert('slack', 'token_expired', 'The second account expired.');
    expect(alerts()).toEqual(['The second account expired.']);
    releaseRevoke!({ status: 200, body: '{"ok":true}' });
    expect((await disconnect).statusCode).toBe(200);
    expect(alerts()).toEqual(['The second account expired.']);
  });
});
