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
import { EnvironmentAskStore, failedRunOf, runMovedOn, closedIn } from '../t3-host/asks.js';
import type { Message, ShellThread } from '../t3-host/types.js';
import type { InboxCard, RuntimeConfig } from '../types.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr13-r6-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const BASE = Date.parse('2026-12-21T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

describe('Paired-machine asks after Codex R6', () => {
  const ENV = 'workstation-alpha';
  const THREAD = 'same-thread';
  const cardId = (askId: string) => `@${ENV}/${THREAD}/${askId}`;
  const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number): Message => ({
    id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: role === 'user' ? 'user' : 'agent',
  });
  const needs = (what: string) => `NEEDS YOU\nNeeds operator: ${what}\nDefault: wait`;
  const failed = (what: string) => `FAILED\nNeeds operator: ${what}\nDefault: retry`;
  // Run 1's report. Like T3's own messages here, it does not say which run wrote it.
  const report = said('failed-report', 'assistant', failed('Check the build'), 3);
  const row = (overrides: Partial<ShellThread> = {}): ShellThread => ({
    id: THREAD, title: 'Build a layout', status: 'completed', providerInstanceId: 'provider',
    modelSelection: { model: 'model-1' }, updatedAt: at(0), createdBy: 'user', latestVisibleMessage: null, ...overrides,
  });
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
    /** A new aggregator over the same database, as after a restart. */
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

  it('never lets an older run\'s answered report close a newer run that the thread list names without its start', () => {
    const { asks, start, open } = machine();
    const { aggregate, opened } = start();
    // Run 1 failed and a person asked for a retry. Run 2 started then and failed without a report.
    // The thread list names run 2 but not when it started; T3's run list says when both started.
    aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, {
      latestRunId: 'run-2', latestRunStartedAt: undefined, updatedAt: at(5), latestUserAuthoredMessageAt: at(4),
    })] });
    const placeholder = 'failed:run-2';
    expect(open()).toEqual([placeholder]);
    const messages = [report, said('retry', 'user', 'Retry.', 4)];
    const runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }, { id: 'run-2', status: 'failed', startedAt: at(4) }];
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages, runtimeRequests: [], runs } });
    expect(open()).toEqual([placeholder]);
    const stored = asks.get(cardId(placeholder))!;
    expect(stored).toMatchObject({ status: 'open', content: { runId: 'run-2', runStartedAt: at(4) } });
    // The check a reply makes agrees, whether the stored ask knows the start or only the run list does.
    expect(closedIn(stored, messages, runs)).toBeNull();
    expect(closedIn({ ...stored, content: { ...stored.content, runStartedAt: null } }, messages, runs)).toBeNull();
    expect(runMovedOn(runs, failedRunOf(stored))).toBe(false);
    expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: placeholder })).toBeNull();
    expect(opened).toEqual([cardId(placeholder)]);
  });

  it('never reads a run ID out of a placeholder that names its run by the time it started', () => {
    const { asks, start, open } = machine();
    const { aggregate } = start();
    // The thread list says when the failed run started, and not which run it was.
    aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null)] });
    const placeholder = 'failed:' + at(2);
    expect(open()).toEqual([placeholder]);
    const stored = asks.get(cardId(placeholder))!;
    expect(failedRunOf(stored)).toEqual({ id: null, startedAt: at(2) });
    // T3's run list names the run that started then. While it is the latest and still failed, the run has not moved on.
    expect(runMovedOn(failedRuns, failedRunOf(stored))).toBe(false);
    expect(runMovedOn([...failedRuns, { id: 'run-2', status: 'running', startedAt: at(4) }], failedRunOf(stored))).toBe(true);
    expect(runMovedOn([...failedRuns, { id: 'run-2', status: 'failed', startedAt: at(4) }], failedRunOf(stored))).toBe(true);
    // What T3 holds back since the failure is no newer run before it starts.
    expect(runMovedOn([...failedRuns, { id: 'run-2', status: 'queued', startedAt: null, queueHeld: true }], failedRunOf(stored))).toBe(false);
    expect(runMovedOn([...failedRuns, { id: 'run-2', status: 'running', startedAt: at(4), queueHeld: true }], failedRunOf(stored))).toBe(true);
    // A read that lists the run gives the stored ask its ID, and the card stays the same one.
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [said('older', 'assistant', 'Starting the build', 1)], runtimeRequests: [], runs: failedRuns,
    } });
    expect(open()).toEqual([placeholder]);
    expect(failedRunOf(asks.get(cardId(placeholder))!)).toEqual({ id: 'run-1', startedAt: at(2) });
  });

  it('never files a failed run\'s report once a same-moment answer closed the run\'s placeholder, whatever a later read holds', () => {
    const { asks, start, open } = machine();
    const list = failedRow(null, { updatedAt: at(3), latestUserAuthoredMessageAt: at(3) });
    const { aggregate, opened } = start();
    aggregate.update(ENV, { type: 'snapshot', threads: [list] });
    const placeholder = 'failed:' + at(2);
    expect(open()).toEqual([placeholder]);
    // A person answered the report the same moment it was written. T3 lists the answer after it.
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report, said('answer', 'user', 'Retry with the cache cleared.', 3)], runtimeRequests: [], runs: failedRuns,
    } });
    expect(asks.get(cardId(placeholder))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
    // A pruned read holds the report alone.
    const pruned = { messages: [report], runtimeRequests: [], runs: failedRuns };
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: pruned });
    expect(open()).toEqual([]);
    expect(aggregate.feed().cards).toEqual([]);
    expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'failed-report' })).not.toBeNull();
    // The same after a restart: the bodyless list, then the pruned read.
    const after = start();
    after.aggregate.update(ENV, { type: 'snapshot', threads: [list] });
    after.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: pruned });
    expect(open()).toEqual([]);
    expect(after.aggregate.feed().cards).toEqual([]);
    expect(after.aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'failed-report' })).not.toBeNull();
    expect([...opened, ...after.opened]).toEqual([cardId(placeholder)]);
  });

  it('never files a run\'s placeholder again once a person answered the run\'s report, through a restart and a pruned read', () => {
    const { asks, start, open } = machine();
    const named = { latestRunId: 'run-1' };
    start().aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(report, named)] });
    expect(open()).toEqual(['failed-report']);
    const first = start();
    first.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, named)] });
    first.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [report, said('answer', 'user', 'Retry.', 4)], runtimeRequests: [], runs: failedRuns,
    } });
    expect(asks.get(cardId('failed-report'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });

    // Restart: the bodyless list still says run 1 failed. Its last change is the answer.
    const second = start();
    second.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, { ...named, updatedAt: at(4) })] });
    expect(open()).toEqual([]);
    // The read after it was pruned: neither the report nor the answer.
    const older = said('older', 'assistant', 'Starting the build', 1);
    second.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: {
      messages: [older], runtimeRequests: [], runs: failedRuns,
    } });
    expect(open()).toEqual([]);
    expect(asks.get(cardId('failed:run-1'))).toBeNull();
    expect(second.aggregate.feed().cards).toEqual([]);
    expect(second.aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'failed:run-1' })).not.toBeNull();
    expect([...first.opened, ...second.opened]).toEqual([]);
    // A newer run that fails is new news, and files.
    second.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, {
      latestRunId: 'run-2', latestRunStartedAt: at(5), updatedAt: at(6),
    })] });
    expect(open()).toEqual(['failed:run-2']);
  });

  // The thread list names no run, or names it by its start.
  for (const [named, overrides] of [['names no run', { latestRunStartedAt: undefined }], ['names the run', {}]] as const) {
    it(`keeps the newer of two FAILED reports of one moment through a restart and a pruned read, when the list ${named}`, () => {
      const { asks, start, open } = machine();
      const earlier = said('report-a', 'assistant', failed('Fix the lint'), 3);
      const later = said('report-b', 'assistant', failed('Check the build'), 3);
      const { aggregate } = start();
      aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(earlier, overrides)] });
      expect(open()).toEqual(['report-a']);
      // T3 lists the second report after the first, from the same moment: it is the thread's latest word.
      aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages: [earlier, later], runtimeRequests: [], runs: [] } });
      expect(open()).toEqual(['report-b']);
      expect(asks.get(cardId('report-a'))).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });

      // Restart: the bodyless list, then a pruned read that holds only the earlier report.
      const after = start();
      after.aggregate.update(ENV, { type: 'snapshot', threads: [failedRow(null, overrides)] });
      expect(open()).toEqual(['report-b']);
      after.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages: [earlier], runtimeRequests: [], runs: [] } });
      expect(open()).toEqual(['report-b']);
      expect(asks.get(cardId('report-a'))).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
      expect(after.aggregate.feed().cards.map((c) => c.id)).toEqual([cardId('report-b')]);
      expect(after.opened).toEqual([]);
    });
  }

  // A person answered the ask a minute later, alone or after an unrelated message of the ask's own
  // moment that reached this inbox after the ask.
  for (const tieFirst of [false, true]) {
    it(`never opens again an ask a person answered later, when a read after a restart lists a same-moment message first${tieFirst ? ', after that message closed it first' : ''}`, () => {
      const { asks, start, open } = machine();
      const q = said('q', 'assistant', needs('Pick a colour'), 5);
      const note = said('note', 'user', 'Use the wide layout.', 5);
      const answer = said('answer', 'user', 'Blue.', 6);
      const { aggregate } = start();
      aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: q, updatedAt: at(5) })] });
      expect(open()).toEqual(['q']);
      if (tieFirst) {
        aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: note });
        expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
      }
      aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: answer });
      expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });

      // Restart: the thread list carries no bodies and no time for the person's last message. The read
      // after it was pruned: it lists the note before the ask, and no longer holds the answer.
      const after = start();
      after.aggregate.update(ENV, { type: 'snapshot', threads: [row({ updatedAt: at(6) })] });
      after.aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages: [note, q], runtimeRequests: [], runs: [] } });
      expect(open()).toEqual([]);
      expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
      expect(after.aggregate.feed().cards).toEqual([]);
      expect(after.aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'q' })).not.toBeNull();
      expect(after.opened).toEqual([]);
    });
  }

  it('opens again an ask whose same-moment message T3 lists first, however much progress follows the ask', () => {
    const { asks, start, open } = machine();
    const { aggregate, opened } = start();
    const q = said('q', 'assistant', needs('Pick a colour'), 5);
    const note = said('note', 'user', 'Use the wide layout.', 5);
    aggregate.update(ENV, { type: 'snapshot', threads: [row({ latestVisibleMessage: q, updatedAt: at(5) })] });
    // The person's message of the same moment arrives on its own after the ask, and reads as its answer.
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: note });
    expect(asks.get(cardId('q'))).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });

    // T3's full read lists the note first, then the ask and 199 progress messages: 201 in all.
    const messages = [note, q, ...progress(199, 5)];
    expect(closedIn(asks.get(cardId('q'))!, messages)).toBeNull();
    aggregate.update(ENV, { type: 'projection', threadId: THREAD, projection: { messages, runtimeRequests: [], runs: [] } });
    expect(open()).toEqual(['q']);
    expect(asks.get(cardId('q'))).toMatchObject({ status: 'open', resolutionNote: null });
    expect(aggregate.closedAsk({ environmentId: ENV, threadId: THREAD, askId: 'q' })).toBeNull();
    // The note stays with the ask, so sent again on its own it still answers nothing.
    aggregate.update(ENV, { type: 'message.updated', threadId: THREAD, message: note });
    expect(open()).toEqual(['q']);
    expect(opened).toEqual([cardId('q')]);
  });
});

describe('Triage cards while a sync waits on T3, after Codex R6', () => {
  type CollectedItem = Awaited<ReturnType<typeof trackers.collectLinearTrackers>>['items'][number];
  const tracked = (source: 'linear' | 'plane', id: string, issueKey: string, title: string, due: string): CollectedItem => ({
    id, source, workspace: 'visible', issueKey, title, stateName: 'Todo', stateGroup: 'unstarted', priority: 'high',
    assigneeName: 'Operator', ownerBucket: 'me', dueDate: due, isOverdue: false, isDueToday: true, url: null,
    projectName: 'Web', updatedAt: at(0), ownerScopes: [],
  });
  const DAY_1 = new Date('2026-12-21T05:00:00.000Z');
  const DAY_2 = new Date('2026-12-22T05:00:00.000Z');
  const issue = tracked('linear', 'linear:issue-1', 'WEB-1', 'Ship the layout', '2026-12-21');
  const workItem = tracked('plane', 'plane:project-1:item-1', 'OPS-7', 'Renew the certificate', '2026-12-21');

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

  /** Holds the next sync at its T3 reconciliation. The trackers file what they read on their own meanwhile. */
  function holdAtT3Reconciliation(sync: object) {
    const engine = sync as { reconcileT3AnsweredAndDrafts: (...args: unknown[]) => Promise<unknown> };
    const original = engine.reconcileT3AnsweredAndDrafts.bind(sync);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached!: () => void;
    const held = new Promise<void>((resolve) => { reached = resolve; });
    engine.reconcileT3AnsweredAndDrafts = async (...args: unknown[]) => {
      reached();
      await gate;
      return original(...args);
    };
    cleanup.push(() => release());
    return { held, release };
  }

  const leaks = (cards: InboxCard[]) => ['WEB-1', 'Ship the layout', 'linear:issue-1'].filter((text) => JSON.stringify(cards).includes(text));

  for (const day of ['yesterday', 'today'] as const) {
    for (const [status, opts] of [
      ['open', {}], ['snoozed', { snoozedUntil: '2027-06-01T00:00:00.000Z' }],
      ['done', { resolutionNote: 'manual_done' }], ['hidden', {}],
    ] as const) {
      it(`never shows a Linear issue that moved to a hidden workspace on ${day}'s ${status} card, even mid-sync while Plane cannot be read`, async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(DAY_1);
        const { app, store, sync } = await inbox();
        const linear = vi.spyOn(trackers, 'collectLinearTrackers').mockResolvedValue({ items: [issue], error: null });
        const plane = vi.spyOn(trackers, 'collectPlaneTrackers').mockResolvedValue({ items: [workItem], error: null });
        await sync.syncNow(false);
        const cards = store.listCards().filter((c) => c.kind === 'tracker_triage');
        const [ofLinear, ofPlane] = ['Linear', 'Plane'].map((sender) => cards.find((c) => c.sender === sender)!);
        expect([ofLinear, ofPlane].map((c) => [c.groupId, c.metadata.trackerItemIds])).toEqual([['visible', [issue.id]], ['visible', [workItem.id]]]);
        if (status !== 'open') for (const { id } of cards) store.updateCardStatus(id, status, opts);
        expect(leaks(sync.buildSnapshot().cards)).toHaveLength(3);

        if (day === 'yesterday') vi.setSystemTime(DAY_2);
        linear.mockResolvedValue({
          items: [{ ...issue, workspace: 'hidden', isOverdue: day === 'yesterday', isDueToday: day === 'today' }], error: null,
        });
        plane.mockResolvedValue({ items: [], error: 'Plane API error 429' });
        const { held, release } = holdAtT3Reconciliation(sync);
        const pass = sync.syncNow(false);
        await held;
        // Mid-sync, as soon as the store files the issue under the hidden workspace, no card shows it.
        await vi.waitFor(() => expect(store.getTrackerItemById(issue.id)?.workspace).toBe('hidden'), { interval: 1 });
        const mid = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as { cards: InboxCard[]; trackers: unknown[] };
        expect(leaks(mid.cards)).toEqual([]);
        expect(JSON.stringify(mid.trackers)).not.toContain('WEB-1');
        expect(store.getCardById(ofLinear.id)).toMatchObject({ groupId: 'hidden', metadata: { trackerItemIds: [issue.id] } });
        expect(store.getCardById(ofPlane.id)).toMatchObject({ groupId: 'visible', metadata: { trackerItemIds: [workItem.id] } });
        release();
        const after = await pass;
        expect(leaks(after.cards)).toEqual([]);
        // The hidden workspace has the issue once more for each day, except one put off until a later day, which stays put off.
        expect(store.listCards().filter((c) => c.kind === 'tracker_triage' && c.groupId === 'hidden').map((c) => c.metadata.trackerItemIds))
          .toEqual(day === 'today' || status === 'snoozed' ? [[issue.id]] : [[issue.id], [issue.id]]);
      });
    }
  }
});
