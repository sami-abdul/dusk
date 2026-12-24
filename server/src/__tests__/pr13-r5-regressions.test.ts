import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as healthCollector from '../collectors/health.js';
import * as trackers from '../collectors/trackers.js';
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
});

function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr13-r5-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

describe('Paired-machine asks after Codex R5', () => {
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

  // The thread list's last change and the person's last message carry the answer's time: later
  // than the report, or the same moment, with T3 listing the answer after it.
  for (const [timing, minute] of [['later than', 4], ['the same moment as', 3]] as const) {
    it(`closes a failed run's placeholder once a read shows a person answered its report, written ${timing} it`, () => {
      const { asks, start, open } = machine();
      const { aggregate } = start();
      aggregate.update(ENV, { type: 'snapshot', threads: [
        failedRow(null, { updatedAt: at(minute), latestUserAuthoredMessageAt: at(minute) }),
      ] });
      const placeholder = 'failed:' + at(2);
      expect(open()).toEqual([placeholder]);

      const messages = [report, said('answer', 'user', 'Retry with the cache cleared.', minute)];
      // The check a reply makes against that read finds the run answered too.
      expect(closedIn(asks.get(cardId(placeholder))!, messages)).not.toBeNull();
      aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages, runtimeRequests: [], runs: failedRuns } });
      expect(open()).toEqual([]);
      expect(asks.get(cardId(placeholder))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
      expect(asks.get(cardId('failed-report'))).toBeNull();
      expect(aggregate.feed().cards).toEqual([]);
      expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: placeholder })).not.toBeNull();
    });
  }

  it('keeps a run\'s placeholder when the only answered report is an older run\'s', () => {
    const { asks, start, open } = machine();
    const { aggregate } = start();
    // Run 1 failed and a person asked for a retry. Run 2 started then, and failed without a report.
    aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, {
      latestRunStartedAt: at(4), updatedAt: at(5), latestUserAuthoredMessageAt: at(4),
    })] });
    const placeholder = 'failed:' + at(4);
    const messages = [report, said('retry', 'user', 'Retry.', 4)];
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages, runtimeRequests: [], runs: [] } });
    expect(open()).toEqual([placeholder]);
    expect(closedIn(asks.get(cardId(placeholder))!, messages)).toBeNull();
    expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: placeholder })).toBeNull();
  });

  it('keeps the newer open FAILED report through two restarts whose thread list names no run and a pruned read of an older one', () => {
    const { asks, start, open } = machine();
    const earlier = said('earlier-report', 'assistant', 'FAILED\nNeeds operator: Fix the lint\nDefault: retry', 1);
    // Neither the run's ID nor its start time.
    const noRun = { latestRunStartedAt: undefined };
    start().aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report, noRun)] });
    expect(open()).toEqual(['failed-report']);

    // Restart 1: the bodyless list, then a full read that holds both reports.
    const first = start();
    first.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, noRun)] });
    expect(open()).toEqual(['failed-report']);
    first.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [earlier, report], runtimeRequests: [], runs: [],
    } });
    expect(open()).toEqual(['failed-report']);

    // Restart 2: the bodyless list, then a pruned read that holds only the older report.
    const second = start();
    second.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, noRun)] });
    expect(open()).toEqual(['failed-report']);
    second.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [earlier], runtimeRequests: [], runs: [],
    } });
    expect(open()).toEqual(['failed-report']);
    expect(asks.get(cardId('failed-report'))).toMatchObject({ status: 'open', resolutionNote: null });
    expect(asks.get(cardId('earlier-report'))).toBeNull();
    expect(second.aggregate.feed().cards.map((c) => c.id)).toEqual([cardId('failed-report')]);
    expect([...first.opened, ...second.opened]).toEqual([]);

    // Once that newer report is closed, another read of the older one still files nothing.
    asks.resolve(cardId('failed-report'), 'answered_in_dusk');
    second.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [earlier], runtimeRequests: [], runs: [],
    } });
    expect(open()).toEqual([]);
    expect(asks.get(cardId('earlier-report'))).toBeNull();
    expect(second.opened).toEqual([]);
  });

  it('opens again an ask that a person\'s same-moment message, arriving late, closed, once T3 lists that message first', () => {
    const { asks, start, open } = machine();
    const { aggregate, opened } = start();
    const q = said('q', 'assistant', needs('Pick a colour'), 5);
    const note = said('note', 'user', 'Use the wide layout.', 5);
    aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: q, updatedAt: at(5) })] });
    expect(open()).toEqual(['q']);
    // The person's message from the same moment arrives on its own after the ask, and reads as its answer.
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: note });
    expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });

    // T3's full read lists the message first: it answered nothing, and the thread waits on the ask.
    const messages = [note, q];
    expect(closedIn(asks.get(cardId('q'))!, messages)).toBeNull();
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages, runtimeRequests: [], runs: [] } });
    expect(open()).toEqual(['q']);
    expect(asks.get(cardId('q'))).toMatchObject({ status: 'open', resolutionNote: null, resolvedAt: null });
    expect(aggregate.feed().cards.map((c) => c.id)).toEqual([cardId('q')]);
    expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'q' })).toBeNull();

    // The same message sent again keeps T3's order, so it closes nothing.
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: note });
    expect(open()).toEqual(['q']);
    // An ask opened again is not news, so nothing alerts.
    expect(opened).toEqual([cardId('q')]);
  });
});

describe('Triage cards after Codex R5', () => {
  type CollectedItem = Awaited<ReturnType<typeof trackers.collectLinearTrackers>>['items'][number];
  const tracked = (source: 'linear' | 'plane', id: string, issueKey: string, title: string, due: string): CollectedItem => ({
    id, source, workspace: 'visible', issueKey, title, stateName: 'Todo', stateGroup: 'unstarted', priority: 'high',
    assigneeName: 'Operator', ownerBucket: 'me', dueDate: due, isOverdue: false, isDueToday: true, url: null,
    projectName: 'Web', updatedAt: at(0), ownerScopes: [],
  });
  const DAY_1 = new Date('2026-12-21T05:00:00.000Z');
  const DAY_2 = new Date('2026-12-22T05:00:00.000Z');
  /** Day 1's date in Pakistan, as the tracker readers give due dates. */
  const day1 = '2026-12-21';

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

  /**
   * Day 1 files one card for `issue` and `workItems`. `beforeDay2` then acts on it. Day 2: the issue
   * moved to the hidden workspace, and Plane answers 429.
   */
  async function nextDayDuringPlaneOutage(issue: CollectedItem, workItems: CollectedItem[], beforeDay2: (store: Store, id: string) => void) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(DAY_1);
    const { store, sync } = await inbox();
    const linear = vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [issue], error: null });
    const plane = vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: workItems, error: null });
    await sync.syncNow(false);
    const [mixed] = triage(store, 'visible');
    expect([...mixed.metadata.trackerItemIds as string[]].sort()).toEqual([issue.id, ...workItems.map((w) => w.id)].sort());

    vi.setSystemTime(DAY_2);
    linear.mockResolvedValue({
      items: [{ ...issue, workspace: 'hidden', isOverdue: true, isDueToday: false }], error: null,
    });
    plane.mockResolvedValue({ items: [], error: 'Plane API error 429' });
    beforeDay2(store, mixed.id);
    const snapshot = await sync.syncNow(false);
    return { store, snapshot, mixed };
  }

  for (const [status, resolutionNote] of [['done', 'manual_done'], ['hidden', 'suppressed_by_rule']] as const) {
    it(`takes a moved Linear issue off yesterday's mixed card the operator left ${status}, while Plane cannot be read`, async () => {
      const issue = tracked('linear', 'linear:issue-1', 'WEB-1', 'Ship the layout', day1);
      const workItem = tracked('plane', 'plane:project-1:item-1', 'OPS-7', 'Renew the certificate', day1);
      const { store, snapshot, mixed } = await nextDayDuringPlaneOutage(issue, [workItem], (store, id) => {
        store.updateCardStatus(id, status, { resolutionNote });
      });
      // Not on any card the snapshot holds, closed ones included.
      const shown = JSON.stringify(snapshot.cards);
      expect(shown).not.toContain('WEB-1');
      expect(shown).not.toContain('Ship the layout');
      expect(shown).not.toContain('linear:issue-1');
      // The card stays as the operator left it, showing only the Plane work item.
      const archived = snapshot.cards.find((c) => c.id === mixed.id);
      expect(archived).toMatchObject({
        status, resolutionNote, title: '1 tracker item due (1 overdue)', summary: 'OPS-7: Renew the certificate',
        sender: 'Plane', channel: 'Plane', metadata: { trackerItemIds: ['plane:project-1:item-1'] },
      });
      expect(archived!.items.map((item) => item.ask)).toEqual(['OPS-7: Renew the certificate (Todo)']);
      expect(store.getCardById(mixed.id)).toMatchObject({ status, metadata: { trackerItemIds: ['plane:project-1:item-1'] } });
      // The hidden workspace's own card holds the issue.
      expect(triage(store, 'hidden').map((c) => [c.status, c.metadata.trackerItemIds])).toEqual([['open', ['linear:issue-1']]]);
    });
  }

  it('keeps on a stale mixed card only the Plane item no current card holds, at that item\'s priority', async () => {
    const issue: CollectedItem = { ...tracked('linear', 'linear:issue-1', 'WEB-1', 'Ship the layout', day1), priority: 'urgent' };
    const kept = tracked('plane', 'plane:project-1:item-1', 'OPS-7', 'Renew the certificate', day1);
    const handedOver = tracked('plane', 'plane:project-1:item-2', 'OPS-8', 'Rotate the keys', day1);
    const { store, snapshot, mixed } = await nextDayDuringPlaneOutage(issue, [kept, handedOver], (store) => {
      expect(store.getCardById(triage(store, 'visible')[0].id)).toMatchObject({ status: 'open', priority: 'urgent' });
      // The second work item has another owner now, so today's card leaves it out.
      store.db.prepare(`UPDATE tracker_items SET owner_bucket = 'others' WHERE id = ?`).run(handedOver.id);
    });
    // Each Plane item shows on one open card: OPS-7 on today's, OPS-8 on yesterday's.
    const open = snapshot.cards.filter((c) => c.kind === 'tracker_triage' && c.status === 'open');
    expect(open.map((c) => [c.id === mixed.id ? 'yesterday' : 'today', c.metadata.trackerItemIds]).sort()).toEqual([
      ['today', [kept.id]],
      ['yesterday', [handedOver.id]],
    ]);
    // The urgent issue left, and its priority went with it.
    expect(store.getCardById(mixed.id)).toMatchObject({
      status: 'open', priority: 'high', basePriority: 'high', title: '1 tracker item due (1 overdue)',
      summary: 'OPS-8: Rotate the keys', sender: 'Plane', channel: 'Plane',
      metadata: { trackerItemIds: [handedOver.id] },
    });
    expect(JSON.stringify(snapshot.cards)).not.toContain('WEB-1');
    expect(triage(store, 'hidden').map((c) => [c.status, c.metadata.trackerItemIds])).toEqual([['open', ['linear:issue-1']]]);
  });

  it('closes a stale mixed card when today\'s card holds every Plane item it kept', async () => {
    const issue: CollectedItem = { ...tracked('linear', 'linear:issue-1', 'WEB-1', 'Ship the layout', day1), priority: 'urgent' };
    const first = tracked('plane', 'plane:project-1:item-1', 'OPS-7', 'Renew the certificate', day1);
    const second = tracked('plane', 'plane:project-1:item-2', 'OPS-8', 'Rotate the keys', day1);
    const { store, snapshot, mixed } = await nextDayDuringPlaneOutage(issue, [first, second], () => undefined);
    expect(store.getCardById(mixed.id)).toMatchObject({
      status: 'done', resolutionNote: 'all_due_items_cleared', priority: 'high',
      metadata: { trackerItemIds: [first.id, second.id] },
    });
    const open = snapshot.cards.filter((c) => c.kind === 'tracker_triage' && c.status === 'open');
    expect(open.map((c) => c.metadata.trackerItemIds)).toEqual([[first.id, second.id]]);
    expect(JSON.stringify(snapshot.cards)).not.toContain('WEB-1');
  });
});
