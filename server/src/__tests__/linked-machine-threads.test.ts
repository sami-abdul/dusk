import { afterEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { Store } from '../db.js';
import { THIS_COMPUTER } from '../own-devices.js';
import { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore, type AskInput } from '../t3-host/asks.js';
import { shownAsk } from '../t3-host/linked-cards.js';
import { linkedSource } from '../t3-host/linked-source.js';
import { ROUTE_BOUNDS, RouteManager } from '../t3-host/route-manager.js';
import { RpcClient } from '../t3-host/rpc-client.js';
import type { EnvironmentStore } from '../t3-host/store.js';
import { AuthError, HostError, type Environment, type Route, type StreamEvent } from '../t3-host/types.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import {
  anotherMachine, at, cleanUp, cleanup, database, DONE, dusk, FAILED, later, listed, NEEDS, pair, project, said, type Listed,
  type Machine, type Said,
} from './fixtures/linked-machine.js';
import { SHORT_LIST } from './t3-contract.js';

afterEach(cleanUp);

describe('Repository details on T3\'s thread list stream', () => {
  /** Three threads of a machine: one waits on the person, one is finished, one is running. */
  async function threeThreads() {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'), [said('u1', 'user', 'Pick one', 0), said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    t3.hold(listed('totals', 'Order totals'), [said('u2', 'user', 'Check them', 0), said('done-totals', 'assistant', DONE, 1)]);
    t3.hold(listed('import', 'Nightly import', { status: 'running', activeRunId: 'run:import:1', latestRunCompletedAt: null }),
      [said('u3', 'user', 'Run it', 0)]);
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import', 'totals'], ['colour']]),
      { timeout: 5000 });
    return { t3, inbox };
  }

  it('keeps every thread, card and live update in the order T3 sends: list, details, update, details, reconnect', async () => {
    const { t3, inbox } = await threeThreads();
    expect(t3.state.subscribed).toEqual(['import']);

    // Details, then an update of one thread.
    t3.hold({ ...t3.rows.get('totals')!, title: 'Order totals, rounded', updatedAt: at(5) });
    t3.send(t3.details());
    t3.send(t3.updated(t3.rows.get('totals')!));
    await inbox.shows('Order totals, rounded');
    expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import', 'totals'], ['colour']]);

    // The running thread still sends its messages, on the subscription it already had.
    expect(t3.live('import', 'message.updated', said('ask-import', 'assistant', NEEDS('skip the bad rows'), 6))).toBe(true);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import']), { timeout: 5000 });
    expect([t3.state.subscribed, t3.state.interrupted]).toEqual([['import'], []]);

    // Details again, in one frame with an update, as T3 sends them when both are news.
    t3.hold({ ...t3.rows.get('totals')!, title: 'Order totals, final', updatedAt: at(7) });
    t3.send(t3.updated(t3.rows.get('totals')!), t3.details());
    await inbox.shows('Order totals, final');
    t3.hold({ ...t3.rows.get('totals')!, title: 'Order totals, sent', updatedAt: at(8) });
    t3.send(t3.updated(t3.rows.get('totals')!));
    await inbox.shows('Order totals, sent');
    expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import', 'totals'], ['colour', 'import']]);

    // The connection drops. Meanwhile a finished thread asks for something. The new list says so, and
    // the details right behind it take nothing back, not even the read of that thread.
    t3.hold({ ...t3.rows.get('totals')!, title: 'Order totals, reopened', updatedAt: at(12), latestUserAuthoredMessageAt: at(9) }, [
      said('u4', 'user', 'One more', 9), said('ask-totals', 'assistant', NEEDS('round up or down'), 12)]);
    t3.hold(t3.rows.get('import')!, [said('u3', 'user', 'Run it', 0), said('ask-import', 'assistant', NEEDS('skip the bad rows'), 6)]);
    t3.drop();
    await inbox.shows('Order totals, reopened');
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import', 'totals']), { timeout: 5000 });
    expect(await inbox.threads()).toEqual(['colour', 'import', 'totals']);
    expect(t3.state.sockets).toBe(2);
    expect(inbox.asks()).toEqual({ 'colour/ask-colour': 'open', 'import/ask-import': 'open', 'totals/ask-totals': 'open' });
    // Each ask alerted once.
    await inbox.sync.syncNow(true);
    expect(inbox.alerts.map((id) => id.split('/')[1]).sort()).toEqual(['colour', 'import', 'totals']);
  }, 20_000);

  it.each<[string, unknown]>([
    ['synchronized', { kind: 'synchronized', throughSequence: 9 }],
    ['snapshot-required', { kind: 'snapshot-required' }],
    ['cursor', { kind: 'cursor', sequence: 9 }],
    ['project.updated', { kind: 'project.updated', sequence: 9, project: project('project-1', 'website', true) }],
    ['project.removed', { kind: 'project.removed', sequence: 9, projectId: 'project-1' }],
    ['thread.patched', { kind: 'thread.patched', sequence: 9, location: 'active', threadId: 'colour', patch: { status: 'running', archivedAt: at(9) } }],
    ['a kind from a newer T3', { kind: 'thread.moved', sequence: 9, threadId: 'colour', location: 'archive' }],
    ['a list with no threads in it', { kind: 'snapshot', snapshot: { projects: [] } }],
    ['a thread ID that cannot be read', { kind: 'thread.removed', sequence: 9, location: 'active', threadId: 7 }],
    ['a message that cannot be read', 'nothing'],
  ])('changes nothing on %s, and the connection stays', async (_kind, message) => {
    const { t3, inbox } = await threeThreads();
    t3.send(message);
    t3.send(t3.updated({ ...t3.rows.get('totals')!, title: 'Order totals, rounded', updatedAt: at(5) }));
    await inbox.shows('Order totals, rounded');
    expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import', 'totals'], ['colour']]);
    expect(t3.live('import', 'message.updated', said('ask-import', 'assistant', NEEDS('skip the bad rows'), 6))).toBe(true);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import']), { timeout: 5000 });
    expect([t3.state.sockets, t3.state.subscribed, t3.state.interrupted]).toEqual([1, ['import'], []]);
  }, 20_000);

  it('still drops a thread T3 archived, settled or no longer lists, with its card', async () => {
    const { t3, inbox } = await threeThreads();
    for (const id of ['totals', 'import']) t3.hold(t3.rows.get(id)!, [said('ask-' + id, 'assistant', NEEDS('look at ' + id), 6)]);
    t3.send(t3.updated({ ...t3.rows.get('totals')!, updatedAt: at(6) }), t3.updated({ ...t3.rows.get('import')!, status: 'completed', activeRunId: null, updatedAt: at(6) }));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import', 'totals']), { timeout: 5000 });
    // Archived, as T3 reports it.
    t3.send({ kind: 'thread.removed', sequence: 9, location: 'active', threadId: 'totals' });
    await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import'], ['colour', 'import']]), { timeout: 5000 });
    // Settled.
    t3.send(t3.updated({ ...t3.rows.get('import')!, settledOverride: 'settled', settledAt: at(9) }));
    await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour'], ['colour']]), { timeout: 5000 });
    // Archived while the machine was away: the next full list does not name it. An empty list is a full list too.
    t3.rows.clear();
    t3.drop();
    await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([[], []]), { timeout: 5000 });
    expect(inbox.asks()).toEqual({
      'colour/ask-colour': 'archived_or_deleted', 'import/ask-import': 'archived_or_deleted', 'totals/ask-totals': 'archived_or_deleted' });
  }, 20_000);

  it('keeps a thread and its card when T3 lists it in a row that cannot be read', async () => {
    const { t3, inbox } = await threeThreads();
    const newer = { ...t3.rows.get('colour')!, status: { state: 'completed' } };
    t3.send(t3.updated(newer as Listed), t3.updated({ ...t3.rows.get('totals')!, title: 'Order totals, rounded', updatedAt: at(5) }));
    await inbox.shows('Order totals, rounded');
    expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import', 'totals'], ['colour']]);
    // The same row in a new full list.
    t3.hold(newer as Listed);
    t3.hold({ ...t3.rows.get('totals')!, title: 'Order totals, final', updatedAt: at(6) });
    t3.drop();
    await inbox.shows('Order totals, final');
    expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import', 'totals'], ['colour']]);
    // Dusk starts again and knows the thread by its card alone.
    await inbox.close();
    const again = await dusk(t3, inbox.dbPath);
    await again.shows('Order totals, final');
    expect(await again.cards()).toEqual(['colour']);
  }, 20_000);

  it('keeps up with a thread after a reconnect although its row cannot be read', async () => {
    const { t3, inbox } = await threeThreads();
    const unreadable = (id: string) => ({ ...t3.rows.get(id)!, status: { state: 'completed' } }) as Listed;
    // Meanwhile the running thread finished with an ask, and so did an idle one. T3 lists both in a new shape.
    t3.hold(unreadable('import'), [said('u3', 'user', 'Run it', 0), said('ask-import', 'assistant', NEEDS('skip the bad rows'), 6)]);
    for (const id of ['import', 'totals']) t3.state.runs.set(id, [{ id: `run:${id}:1`, status: 'completed', startedAt: at(0) }]);
    t3.hold(unreadable('totals'), [said('u2', 'user', 'Check them', 0), said('ask-totals', 'assistant', NEEDS('up or down'), 6)]);
    t3.drop();
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import', 'totals']), { timeout: 5000 });
    expect((await inbox.feed()).threads.map((t) => [t.threadId, t.status]).sort()).toEqual([
      ['colour', 'completed'], ['import', 'completed'], ['totals', 'completed']]);

    // The person answers both in T3, which again says so only in rows of that shape.
    t3.hold(unreadable('totals'), [...t3.messages.get('totals')!, said('u4', 'user', 'Down', 8)]);
    t3.send(t3.updated(unreadable('totals')));
    expect(t3.live('import', 'message.updated', said('u5', 'user', 'Skip them', 8))).toBe(true);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour']), { timeout: 5000 });
    expect(await inbox.threads()).toEqual(['colour', 'import', 'totals']);
    // The thread that had news is followed on its own stream from then on.
    expect(t3.live('totals', 'message.updated', said('ask-again', 'assistant', NEEDS('to the cent'), 9))).toBe(true);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'totals']), { timeout: 5000 });

    // Until a row of it can be read again.
    t3.send(t3.updated({ ...unreadable('totals'), status: 'completed', title: 'Order totals, rounded', updatedAt: at(10) }));
    await inbox.shows('Order totals, rounded');
    await vi.waitFor(() => expect(t3.state.interrupted).toEqual(['totals']), { timeout: 5000 });
  }, 20_000);

  it('skips a message of a running thread that cannot be read, and the connection stays', async () => {
    const { t3, inbox } = await threeThreads();
    for (const [type, payload] of [['message.updated', { id: 'm1', role: 'robot' }], ['run.updated', { id: 5 }], ['runtime-request.updated', {}]] as const) {
      expect(t3.live('import', type, payload)).toBe(true);
    }
    // Its next one still arrives.
    t3.live('import', 'message.updated', said('ask-import', 'assistant', NEEDS('skip the bad rows'), 6));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import']), { timeout: 5000 });
    expect([t3.state.sockets, t3.state.subscribed, t3.state.interrupted]).toEqual([1, ['import'], []]);
  }, 20_000);

  it('closes nothing over a row that does not say which thread it is, and still drops what that list says has left', async () => {
    const { t3, inbox } = await threeThreads();
    t3.rows.set('import', { ...t3.rows.get('import')!, id: 7 as unknown as string });
    t3.rows.set('totals', { ...t3.rows.get('totals')!, settledOverride: 'settled', settledAt: at(9) });
    t3.hold(listed('labels', 'Order labels'), [said('ask-labels', 'assistant', NEEDS('print them'), 6)]);
    t3.drop();
    await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour', 'import', 'labels'], ['colour', 'labels']]), { timeout: 5000 });
    // The running thread still sends its messages.
    expect(t3.live('import', 'message.updated', said('ask-import', 'assistant', NEEDS('skip the bad rows'), 6))).toBe(true);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import', 'labels']), { timeout: 5000 });
    // Dusk starts again and knows the thread by its card alone.
    await inbox.close();
    const again = await dusk(t3, inbox.dbPath);
    await vi.waitFor(async () => expect(await again.threads()).toEqual(['colour', 'labels']), { timeout: 5000 });
    expect(await again.cards()).toEqual(['colour', 'import', 'labels']);
    // A list in which every row says which thread it is takes away what it does not name.
    t3.rows.delete('import');
    t3.drop();
    await vi.waitFor(async () => expect(await again.cards()).toEqual(['colour', 'labels']), { timeout: 5000 });
  }, 20_000);

  it('drops a thread that T3 settled although the rest of its row cannot be read', async () => {
    const { t3, inbox } = await threeThreads();
    const settled = { ...t3.rows.get('colour')!, status: { state: 'completed' }, settledAt: at(9) } as Listed;
    t3.send(t3.updated(settled));
    await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['import', 'totals'], []]), { timeout: 5000 });
  }, 20_000);

  it('connects to a machine whose first message carries only repository details', async () => {
    const t3 = await anotherMachine();
    t3.state.firstMessage = t3.details();
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect((await inbox.feed()).environments.map((e) => e.status)).toEqual(['online']), { timeout: 5000 });
    // The full list still counts when it comes.
    t3.send({ kind: 'snapshot', snapshot: { threads: [listed('colour', 'Header colour')], projects: [] } });
    await inbox.shows('Header colour');
  }, 20_000);

  it('takes a first list that also carries repository details as the list', async () => {
    const t3 = await anotherMachine();
    const row = listed('colour', 'Header colour');
    t3.hold(row, [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    t3.state.firstMessage = { ...t3.details(), snapshot: { ...t3.details().snapshot, threads: [row] } };
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect([await inbox.threads(), await inbox.cards()]).toEqual([['colour'], ['colour']]), { timeout: 5000 });
  }, 20_000);
});

describe('Cards that closed because their thread was missing from T3\'s list', () => {
  const ask = (thread: string, askId: string, minute: number, extra: Partial<AskInput> & { runId?: string; runStartedAt?: string } = {}): AskInput => {
    const { runId, runStartedAt, ...rest } = extra;
    return {
      id: `@studio/${thread}/${askId}`, environmentId: 'studio', nativeThreadId: thread, askId, kind: 'closing', askAt: at(minute),
      content: { cardKind: rest.kind === 'failed' ? 'failed_run' : 'decision', title: thread, threadTitle: thread, summary: 'Waiting', body: 'Waiting',
        items: [], priority: rest.kind === 'failed' ? 'urgent' : 'high', ...(runId ? { runId, runStartedAt } : {}) }, ...rest,
    };
  };
  /** The inbox as an earlier version left it: it last synced at minute 40, with each of these asks closed for its reason. */
  function earlier(asks: [AskInput, string | null][]) {
    const dbPath = database();
    const store = new Store(dbPath);
    const stored = new EnvironmentAskStore(store.db);
    for (const [input, note] of asks) {
      stored.record(input);
      if (note) stored.resolve(input.id, note);
    }
    store.setMeta('last_synced_at', at(40));
    store.close();
    return dbPath;
  }
  const LOST = 'archived_or_deleted';

  it('come back once after the update when the thread still waits, and raise no alert', async () => {
    const t3 = await anotherMachine();
    // Still waits, and nothing came after the ask.
    t3.hold(listed('colour', 'Header colour'), [said('u1', 'user', 'Pick one', 0), said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    // Still waits, and only progress is left in what T3 sends.
    t3.hold(listed('labels', 'Order labels'), [said('p1', 'assistant', 'Still here', 20), said('p2', 'assistant', 'Printed two', 21)]);
    // The person answered in T3 while the card was gone.
    t3.hold(listed('totals', 'Order totals', { latestUserAuthoredMessageAt: at(20), updatedAt: at(22) }), [
      said('ask-totals', 'assistant', NEEDS('up or down'), 2), said('u2', 'user', 'Down', 20), said('done-totals', 'assistant', DONE, 22)]);
    // The agent went on by itself and finished.
    t3.hold(listed('footer', 'Footer links', { updatedAt: at(22) }), [
      said('ask-footer', 'assistant', NEEDS('pick the links'), 2), said('done-footer', 'assistant', DONE, 22)]);
    // A failed run with the agent's own report, and one without.
    const failed = { status: 'failed', latestRunStartedAt: at(2), latestRunCompletedAt: at(4), updatedAt: at(4) };
    t3.hold(listed('import', 'Nightly import', failed), [said('u3', 'user', 'Run it', 2), said('report-import', 'assistant', FAILED('check the file'), 3)]);
    t3.hold(listed('backup', 'Weekly backup', failed), [said('u4', 'user', 'Run it', 2)]);
    // A failed run that worked the next time.
    t3.hold(listed('deploy', 'Deploy the site', { updatedAt: at(9) }), [said('u5', 'user', 'Again', 5), said('done-deploy', 'assistant', DONE, 9)]);
    // A question T3 still holds open, and one that was answered.
    t3.asks(listed('access', 'Staging access'), [{ id: 'who', question: 'Who may sign in?', options: [] }], { createdAt: at(3) },
      [said('u6', 'user', 'Set it up', 2)]);
    t3.hold(listed('review', 'Review the copy'), [said('u7', 'user', 'Read it', 2), said('done-review', 'assistant', DONE, 9)],
      [{ id: 'request-review', kind: 'user_input', createdAt: at(3), status: 'resolved' }]);
    // Snoozed in T3, answered from Dusk, and never seen by the earlier version.
    t3.hold(listed('sizes', 'Parcel sizes', { snoozedUntil: new Date(Date.now() + 86_400_000).toISOString() }), [said('ask-sizes', 'assistant', NEEDS('which size'), 2)]);
    t3.hold(listed('invite', 'Invite list'), [said('ask-invite', 'assistant', NEEDS('who to invite'), 2)]);
    t3.hold(listed('stock', 'Stock count'), [said('ask-stock', 'assistant', NEEDS('count again'), 30)]);
    const dbPath = earlier([
      [ask('colour', 'ask-colour', 1), LOST], [ask('labels', 'ask-labels', 1), LOST], [ask('totals', 'ask-totals', 2), LOST],
      // An older ask of the thread, which the one above replaced after both were lost.
      [ask('labels', 'ask-older', 0), LOST],
      [ask('footer', 'ask-footer', 2), LOST],
      // The run's placeholder from the list, and then its report. Each closed with the thread.
      [ask('import', 'failed:run:import:1', 4, { kind: 'failed', runId: 'run:import:1', runStartedAt: at(2) }), LOST],
      [ask('import', 'report-import', 3, { kind: 'failed', runId: 'run:import:1', runStartedAt: at(2) }), LOST],
      [ask('backup', 'failed:run:backup:1', 4, { kind: 'failed', runId: 'run:backup:1', runStartedAt: at(2) }), LOST],
      [ask('deploy', 'failed:run:deploy:0', 1, { kind: 'failed', runId: 'run:deploy:0', runStartedAt: at(0) }), LOST],
      [ask('access', 'request-access', 3, { kind: 'request' }), LOST], [ask('review', 'request-review', 3, { kind: 'request' }), LOST],
      [ask('sizes', 'ask-sizes', 2), LOST], [ask('invite', 'ask-invite', 2), 'answered_in_dusk'],
      // Its thread is not in T3's list, so nothing brings it back.
      [ask('gone', 'ask-gone', 2), LOST],
    ]);
    const inbox = await dusk(t3, dbPath);
    const settled = {
      'access/request-access': 'open', 'backup/failed:run:backup:1': 'open', 'colour/ask-colour': 'open',
      'deploy/failed:run:deploy:0': 'run_recovered', 'footer/ask-footer': 'superseded_in_t3', 'gone/ask-gone': LOST,
      'import/failed:run:import:1': 'superseded_in_t3', 'import/report-import': 'open', 'invite/ask-invite': 'answered_in_dusk',
      'labels/ask-labels': 'open', 'labels/ask-older': 'asked_again_later',
      'review/request-review': 't3_request_completed', 'sizes/ask-sizes': 'open', 'stock/ask-stock': 'open',
      'totals/ask-totals': 'answered_in_t3',
    };
    await vi.waitFor(() => expect(inbox.asks()).toEqual(settled), { timeout: 5000 });
    // One card for each, and none for the snoozed thread.
    const back = ['access', 'backup', 'colour', 'import', 'labels', 'stock'];
    expect(await inbox.cards()).toEqual(back);
    await inbox.sync.syncNow(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(inbox.alerts).toEqual([]);

    // A new ask is news: it alerts, once.
    const now = new Date().toISOString();
    t3.hold({ ...t3.rows.get('totals')!, updatedAt: now }, [{ ...said('ask-new', 'assistant', NEEDS('send it'), 0), createdAt: now, updatedAt: now }]);
    t3.send(t3.updated(t3.rows.get('totals')!));
    await vi.waitFor(() => expect(inbox.alerts).toEqual(['@studio/totals/ask-new']), { timeout: 5000 });

    // A restart shows the same cards and alerts for none of them.
    await inbox.close();
    const again = await dusk(t3, dbPath);
    await vi.waitFor(async () => expect(await again.threads()).toHaveLength(12), { timeout: 5000 });
    await vi.waitFor(() => expect(t3.state.reads.filter((id) => id === 'stock')).toHaveLength(2), { timeout: 5000 });
    await again.sync.syncNow(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await again.cards()).toEqual([...back, 'totals'].sort());
    expect(again.asks()).toEqual({ ...settled, 'totals/ask-new': 'open' });
    expect(again.alerts).toEqual([]);
  }, 30_000);

  it('raise no alert for anything written before the first start of the new version, also after the last sync', async () => {
    const t3 = await anotherMachine();
    // The earlier version last synced at minute 40. One ask was lost right after, and one it never saw.
    t3.hold(listed('colour', 'Header colour'), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 50)]);
    t3.hold(listed('stock', 'Stock count'), [said('ask-stock', 'assistant', NEEDS('count again'), 51)]);
    const inbox = await dusk(t3, earlier([[ask('colour', 'ask-colour', 50), LOST]]));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'stock']), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(inbox.alerts).toEqual([]);
    // A later start does not move that moment: an ask written since the first one is news.
    await inbox.close();
    const now = new Date().toISOString();
    t3.hold(listed('labels', 'Order labels', { updatedAt: now }), [{ ...said('ask-labels', 'assistant', NEEDS('print them'), 0), createdAt: now, updatedAt: now }]);
    const again = await dusk(t3, inbox.dbPath);
    await vi.waitFor(() => expect(again.alerts).toEqual(['@studio/labels/ask-labels']), { timeout: 5000 });
  }, 20_000);

  it('come back, without an alert, when a row older than the thread\'s own messages had closed them', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('import', 'Nightly import', { status: 'failed', latestRunStartedAt: at(2), latestRunCompletedAt: at(4), updatedAt: at(4) }));
    const asked = { id: 'request-1', kind: 'permission', createdAt: at(3) };
    t3.hold(listed('labels', 'Order labels', { status: 'waiting', activeRunId: 'run:labels:1', pendingRuntimeRequest: asked, updatedAt: at(3) }), [], [{ ...asked, status: 'pending' }]);
    const inbox = await dusk(t3, earlier([
      [ask('import', 'failed:run:import:1', 4, { kind: 'failed', runId: 'run:import:1', runStartedAt: at(2) }), 'run_recovered'],
      [ask('labels', 'request-1', 3, { kind: 'request' }), 't3_request_completed'],
    ]));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['import', 'labels']), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await later();
    expect(inbox.alerts).toEqual([]);
  }, 20_000);

  it('raise no alert for a run that failed before that start, also when its thread was only renamed since', async () => {
    const t3 = await anotherMachine();
    const renamed = new Date(Date.now() + 60_000).toISOString();
    t3.hold(listed('import', 'Nightly import', { status: 'failed', latestRunStartedAt: at(2), latestRunCompletedAt: at(4), updatedAt: renamed }), []);
    const inbox = await dusk(t3, earlier([]));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['import']), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await later();
    expect(inbox.alerts).toEqual([]);
  }, 20_000);

  it('stay hidden while their thread is snoozed, also after a restart while the machine is away', async () => {
    const t3 = await anotherMachine();
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    t3.hold(listed('colour', 'Header colour', { snoozedUntil: tomorrow }), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    t3.hold(listed('totals', 'Order totals', { snoozedUntil: tomorrow }), [said('ask-totals', 'assistant', NEEDS('up or down'), 1)]);
    t3.hold(listed('stock', 'Stock count'), [said('ask-stock', 'assistant', NEEDS('count again'), 1)]);
    const inbox = await dusk(t3, earlier([
      [ask('colour', 'ask-colour', 1), LOST], [ask('totals', 'ask-totals', 1), LOST], [ask('stock', 'ask-stock', 1), LOST]]));
    await vi.waitFor(() => expect(inbox.asks()).toEqual({ 'colour/ask-colour': 'open', 'stock/ask-stock': 'open', 'totals/ask-totals': 'open' }), { timeout: 5000 });
    expect(await inbox.cards()).toEqual(['stock']);
    // One snooze is taken back in T3, and another thread is snoozed there.
    t3.send(t3.updated({ ...t3.rows.get('totals')!, snoozedUntil: null }), t3.updated({ ...t3.rows.get('stock')!, snoozedUntil: tomorrow }));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['totals']), { timeout: 5000 });

    await inbox.close();
    t3.state.away = true;
    const again = await dusk(t3, inbox.dbPath);
    expect(await again.cards()).toEqual(['totals']);
    await again.sync.syncNow(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([await again.threads(), await again.cards(), again.alerts]).toEqual([[], ['totals'], []]);
    // The snoozes end while the machine is still away.
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(tomorrow) + 1);
    expect(await again.cards()).toEqual(['colour', 'stock', 'totals']);
  }, 20_000);

  it('take no answer once nothing T3 sends says whether somebody answered', async () => {
    const t3 = await anotherMachine();
    const progress = Array.from({ length: 75 }, (_, i) => said('progress-' + i, 'assistant', 'Printed more', 25 + i));
    t3.hold(listed('labels', 'Order labels'), progress);
    const inbox = await dusk(t3, earlier([[ask('labels', 'ask-labels', 1), LOST]]));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['labels']), { timeout: 5000 });
    // The person answered in T3, and so much came after it that T3 sends neither the ask nor the answer.
    // The row that says so cannot be read, so the one Dusk holds is older.
    t3.send(t3.updated({ ...t3.rows.get('labels')!, status: { state: 'completed' }, latestUserAuthoredMessageAt: at(23) }));
    await later();
    expect(await inbox.answer('labels', 'Print them all')).toEqual([409, expect.stringContaining('Look in T3, and answer there.')]);
    expect(t3.state.answers).toEqual([]);
  }, 20_000);

  it('files no second card for a failed run while T3 has sent only the list', async () => {
    const t3 = await anotherMachine();
    // Every read of the thread fails, so all Dusk has is the list, which holds no messages.
    t3.state.failReads = Infinity;
    t3.hold(listed('import', 'Nightly import', { status: 'failed', latestRunStartedAt: at(2), latestRunCompletedAt: at(4), updatedAt: at(4) }), [said('report-import', 'assistant', FAILED('check the file'), 3)]);
    t3.hold(listed('colour', 'Header colour'), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    const inbox = await dusk(t3, earlier([
      [ask('import', 'report-import', 3, { kind: 'failed', runId: 'run:import:1', runStartedAt: at(2) }), LOST], [ask('colour', 'ask-colour', 1), LOST],
    ]));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['import']), { timeout: 5000 });
    // The list says nothing about what came after the other ask, so its card waits for the read.
    expect(inbox.asks()).toEqual({ 'import/report-import': 'open', 'colour/ask-colour': LOST });
    expect(inbox.alerts).toEqual([]);
  }, 20_000);

  it('come back when a thread is unarchived, without a second alert', async () => {
    const t3 = await anotherMachine();
    const now = new Date().toISOString();
    t3.hold(listed('colour', 'Header colour', { updatedAt: now }), [{ ...said('ask-colour', 'assistant', NEEDS('pick a colour'), 1), createdAt: now, updatedAt: now }]);
    const inbox = await dusk(t3);
    await vi.waitFor(() => expect(inbox.alerts).toEqual(['@studio/colour/ask-colour']), { timeout: 5000 });
    t3.send({ kind: 'thread.removed', sequence: 9, location: 'active', threadId: 'colour' });
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual([]), { timeout: 5000 });
    t3.send(t3.updated(t3.rows.get('colour')!));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour']), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(inbox.alerts).toEqual(['@studio/colour/ask-colour']);
  }, 20_000);
});

describe('A failed run on another machine', () => {
  /** A run that failed just now, and the agent's own report on it. */
  const failedNow = () => {
    const now = new Date().toISOString();
    return {
      row: { status: 'failed', activeRunId: null, latestRunCompletedAt: now, updatedAt: now },
      report: (id: string) => ({ ...said(id, 'assistant', FAILED('check the file'), 0), createdAt: now, updatedAt: now }),
    };
  };
  /** What the cards say, by the ask each one shows. A run and the agent's report on it share one card. */
  const words = async (inbox: Awaited<ReturnType<typeof dusk>>) => Object.fromEntries(
    (await inbox.feed()).cards.map((c) => [shownAsk(linkedSource(c)!).replace('@studio/', ''), c.summary]));

  it('alerts once when T3 lists the failed run before the agent\'s report arrives', async () => {
    const t3 = await anotherMachine();
    const { row, report } = failedNow();
    t3.hold(listed('import', 'Nightly import', row), [report('report')]);
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect(await words(inbox)).toEqual({ 'import/report': 'check the file' }), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await later();
    expect(inbox.alerts).toEqual(['@studio/import/failed:run:import:1']);
    // Another run that fails is another failure.
    const next = failedNow();
    t3.hold(listed('import', 'Nightly import', { ...next.row, latestRunId: 'run:import:2', latestRunStartedAt: new Date().toISOString() }), []);
    t3.send(t3.updated(t3.rows.get('import')!));
    await vi.waitFor(() => expect(inbox.alerts).toEqual(['@studio/import/failed:run:import:1', '@studio/import/failed:run:import:2']), { timeout: 5000 });
  }, 20_000);

  it('alerts once when Dusk starts again before the report arrives', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('other', 'Other'), []);
    const inbox = await dusk(t3);
    await inbox.shows('Other');
    const { row, report } = failedNow();
    t3.hold(listed('import', 'Nightly import', row), [report('report')]);
    t3.state.failReads = Infinity;
    t3.send(t3.updated(t3.rows.get('import')!));
    await vi.waitFor(() => expect(inbox.alerts).toEqual(['@studio/import/failed:run:import:1']), { timeout: 5000 });
    await inbox.close();
    t3.state.failReads = 0;
    const again = await dusk(t3, inbox.dbPath);
    await vi.waitFor(async () => expect(await words(again)).toEqual({ 'import/report': 'check the file' }), { timeout: 5000 });
    await again.sync.syncNow(true);
    await later();
    expect(again.alerts).toEqual([]);
  }, 20_000);

  it('still alerts after a restart when the alert was on its way as the report came', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('other', 'Other'), []);
    const inbox = await dusk(t3);
    await inbox.shows('Other');
    // The push service has not answered when Dusk stops.
    const sending = vi.mocked(webpush.sendNotification).mockImplementationOnce(() => new Promise(() => {}));
    const { row, report } = failedNow();
    t3.hold(listed('import', 'Nightly import', row), [report('report')]);
    t3.state.failReads = Infinity;
    t3.send(t3.updated(t3.rows.get('import')!));
    await vi.waitFor(() => expect(sending).toHaveBeenCalledOnce(), { timeout: 5000 });
    t3.state.failReads = 0;
    t3.send(t3.updated({ ...t3.rows.get('import')!, updatedAt: new Date().toISOString() }));
    await vi.waitFor(async () => expect(await words(inbox)).toEqual({ 'import/report': 'check the file' }), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await later();
    expect(sending).toHaveBeenCalledOnce();
    await inbox.close();
    const again = await dusk(t3, inbox.dbPath);
    await again.sync.syncNow(true);
    await vi.waitFor(() => expect(again.alerts).toEqual(['@studio/import/failed:run:import:1']), { timeout: 5000 });
    await again.sync.syncNow(true);
    await later();
    expect(again.alerts).toHaveLength(1);
  }, 20_000);

  it('alerts once when the report comes first, also after a restart', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('import', 'Nightly import', { status: 'running', activeRunId: 'run:import:1', latestRunCompletedAt: null }), [said('u1', 'user', 'Run it', 0)]);
    const inbox = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['import']), { timeout: 5000 });
    const { row, report } = failedNow();
    t3.live('import', 'message.updated', report('report'));
    t3.live('import', 'run.updated', { id: 'run:import:1', status: 'failed', startedAt: at(0) });
    t3.hold(listed('import', 'Nightly import', row), [report('report')]);
    t3.send(t3.updated(t3.rows.get('import')!));
    await vi.waitFor(() => expect(inbox.alerts).toEqual(['@studio/import/report']), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await later();
    expect(inbox.alerts).toHaveLength(1);
    // After a restart the list names the run alone, and no read says more.
    await inbox.close();
    t3.state.failReads = Infinity;
    const again = await dusk(t3, inbox.dbPath);
    await again.shows('Nightly import');
    await again.sync.syncNow(true);
    await later();
    expect([await words(again), again.alerts]).toEqual([{ 'import/report': 'check the file' }, []]);
  }, 20_000);

  /** The other machine with one running thread, which Dusk follows live. */
  async function watched() {
    const t3 = await anotherMachine();
    const running = listed('import', 'Nightly import', { status: 'running', activeRunId: 'run:import:1', latestRunCompletedAt: null });
    t3.hold(running, [said('u1', 'user', 'Run it', 0)]);
    const inbox = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['import']), { timeout: 5000 });
    return { t3, inbox, running };
  }

  it.each<[string, (id: string) => Said[], Record<string, string>]>([
    ['without a report', () => [], { 'import/failed:run:import:1': 'The run stopped' }],
    ['with the agent\'s report', (now) => [{ ...said('report', 'assistant', FAILED('check the file'), 0), createdAt: now, updatedAt: now }], { 'import/report': 'check the file' }],
  ])('keeps its card %s when T3\'s list is a moment behind the thread\'s own messages', async (_which, report, card) => {
    const { t3, inbox, running } = await watched();
    const { row } = failedNow();
    const before = t3.state.sequence;
    for (const message of report(row.updatedAt)) t3.live('import', 'message.updated', message);
    t3.live('import', 'run.updated', { id: 'run:import:1', status: 'failed', startedAt: at(0), completedAt: row.latestRunCompletedAt });
    await vi.waitFor(async () => expect(await words(inbox)).toEqual(card), { timeout: 5000 });
    // The row from just before the run failed, and then the one that says so too.
    t3.send(t3.updated({ ...running, title: 'Nightly import, row 12' }, before));
    await inbox.shows('Nightly import, row 12');
    expect(await words(inbox)).toEqual(card);
    t3.hold(listed('import', 'Nightly import, stopped', row), report(row.updatedAt));
    t3.send(t3.updated(t3.rows.get('import')!));
    await inbox.shows('Nightly import, stopped');
    expect(await words(inbox)).toEqual(card);
    await inbox.sync.syncNow(true);
    await later();
    expect([await words(inbox), inbox.alerts]).toEqual([card, [`@studio/${Object.keys(card)[0]}`]]);
  }, 20_000);

  /** The other machine with a thread that its list calls running, while the thread's own stream opens with these runs. */
  async function opensWith(...runs: { id: string; status: string; startedAt: string | null }[]) {
    const t3 = await anotherMachine();
    const running = listed('import', 'Nightly import', { status: 'running', activeRunId: 'run:import:1', latestRunCompletedAt: null });
    t3.hold(running, []);
    t3.state.runs.set('import', runs);
    t3.state.sequence = 14;
    return { t3, inbox: await dusk(t3), running };
  }

  it('keeps its card when the message that opens the thread\'s stream already says that it failed', async () => {
    // What waits for its turn, or never had one, is no newer run.
    const { t3, inbox, running } = await opensWith({ id: 'run:import:3', status: 'queued', startedAt: null },
      { id: 'run:import:2', status: 'cancelled', startedAt: null }, { id: 'run:import:1', status: 'failed', startedAt: at(0) });
    const card = { 'import/failed:run:import:1': 'The run stopped' };
    await vi.waitFor(async () => expect(await words(inbox)).toEqual(card), { timeout: 5000 });
    t3.send(t3.updated({ ...running, title: 'Nightly import, row 12' }, 12));
    await inbox.shows('Nightly import, row 12');
    expect(await words(inbox)).toEqual(card);
    // T3 tries the run again: that row is newer.
    t3.send(t3.updated({ ...running, title: 'Nightly import, row 15' }));
    await inbox.shows('Nightly import, row 15');
    expect(await words(inbox)).toEqual({});
  }, 20_000);

  it.each([['is running', 'running'], ['has ended', 'completed']])(
    'has no card when the message that opens the thread\'s stream says that a newer run %s, until T3\'s list says otherwise', async (_which, status) => {
      const { t3, inbox, running } = await opensWith({ id: 'run:import:2', status, startedAt: at(2) }, { id: 'run:import:1', status: 'failed', startedAt: at(0) });
      await vi.waitFor(async () => expect((await inbox.feed()).threads.map((t) => t.status)).toEqual([status]), { timeout: 5000 });
      await later();
      expect([await words(inbox), inbox.alerts]).toEqual([{}, []]);
      // The row of that moment comes after it, and names the run that counts for T3.
      t3.send(t3.updated({ ...running, ...failedNow().row, title: 'Nightly import, row 13' }, 13));
      await inbox.shows('Nightly import, row 13');
      expect(await words(inbox)).toEqual({ 'import/failed:run:import:1': 'The run stopped' });
    }, 20_000);

  it('has its card back when T3 tries the same run again and it fails again, and the card can be answered', async () => {
    const { t3, inbox, running } = await watched();
    const card = { 'import/failed:run:import:1': 'The run stopped' };
    t3.send(t3.updated(listed('import', 'Nightly import', failedNow().row)));
    await vi.waitFor(async () => expect(await words(inbox)).toEqual(card), { timeout: 5000 });
    t3.send(t3.updated({ ...running, status: 'preparing', updatedAt: new Date().toISOString() }));
    await vi.waitFor(async () => expect(await words(inbox)).toEqual({}), { timeout: 5000 });
    // The person writes while it runs. That is no answer to what comes after it.
    const wrote = new Date().toISOString();
    await later();
    t3.hold(listed('import', 'Nightly import', failedNow().row), [{ ...said('u2', 'user', 'Take the new file', 0), createdAt: wrote, updatedAt: wrote }]);
    t3.send(t3.updated(t3.rows.get('import')!));
    await vi.waitFor(async () => expect(await words(inbox)).toEqual(card), { timeout: 5000 });
    expect(await inbox.answer('import', 'Run it again')).toEqual([200, undefined]);
  }, 20_000);

  it('has its card when T3\'s list still names the run before it', async () => {
    const { t3, inbox } = await watched();
    const first = failedNow().row;
    t3.live('import', 'run.updated', { id: 'run:import:1', status: 'failed', startedAt: at(0), completedAt: first.latestRunCompletedAt });
    await vi.waitFor(() => expect(inbox.alerts).toEqual(['@studio/import/failed:run:import:1']), { timeout: 5000 });
    const before = t3.state.sequence;
    t3.live('import', 'run.updated', { id: 'run:import:2', status: 'running', startedAt: first.updatedAt, completedAt: null });
    const { row } = failedNow();
    t3.live('import', 'run.updated', { id: 'run:import:2', status: 'failed', startedAt: first.updatedAt, completedAt: row.latestRunCompletedAt });
    const card = { 'import/failed:run:import:2': 'The run stopped' };
    await vi.waitFor(async () => expect(await words(inbox)).toEqual(card), { timeout: 5000 });
    // The row from when the first run had failed, and then the one that names the second.
    t3.send(t3.updated(listed('import', 'Nightly import, row 12', first), before));
    await inbox.shows('Nightly import, row 12');
    expect(await words(inbox)).toEqual(card);
    t3.hold(listed('import', 'Nightly import, stopped', { ...row, latestRunId: 'run:import:2', latestRunStartedAt: first.updatedAt }), []);
    t3.send(t3.updated(t3.rows.get('import')!));
    await inbox.shows('Nightly import, stopped');
    await inbox.sync.syncNow(true);
    await later();
    expect([await words(inbox), inbox.alerts]).toEqual([card, ['@studio/import/failed:run:import:1', '@studio/import/failed:run:import:2']]);
  }, 20_000);

  it('has one card and one alert when it failed right after the run before it, ahead of T3\'s list', async () => {
    const { t3, inbox } = await watched();
    const { row } = failedNow();
    t3.live('import', 'run.updated', { id: 'run:import:1', status: 'completed', startedAt: at(0), completedAt: at(1) });
    t3.live('import', 'run.updated', { id: 'run:import:2', status: 'running', startedAt: at(2), completedAt: null });
    t3.live('import', 'run.updated', { id: 'run:import:2', status: 'failed', startedAt: at(2), completedAt: row.latestRunCompletedAt });
    const card = { 'import/failed:run:import:2': 'The run stopped' };
    await vi.waitFor(async () => expect(await words(inbox)).toEqual(card), { timeout: 5000 });
    t3.hold(listed('import', 'Nightly import, stopped', { ...row, latestRunId: 'run:import:2', latestRunStartedAt: at(2) }), []);
    t3.send(t3.updated(t3.rows.get('import')!));
    await inbox.shows('Nightly import, stopped');
    await inbox.sync.syncNow(true);
    await later();
    expect([await words(inbox), inbox.alerts]).toEqual([card, ['@studio/import/failed:run:import:2']]);
  }, 20_000);
});

describe('A question or an approval on another machine', () => {
  const asked = { id: 'request-1', kind: 'permission', createdAt: new Date().toISOString() };
  const running = listed('import', 'Nightly import', { status: 'running', activeRunId: 'run:import:1', latestRunCompletedAt: null });
  const waiting = (title: string) => listed('import', title, { ...running, title, status: 'waiting', pendingRuntimeRequest: asked });

  it('keeps its card when T3\'s list is a moment behind the thread\'s own messages', async () => {
    const t3 = await anotherMachine();
    t3.hold(running, []);
    const inbox = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['import']), { timeout: 5000 });
    let before = t3.state.sequence;
    t3.live('import', 'runtime-request.updated', { ...asked, status: 'pending' });
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['import']), { timeout: 5000 });
    // The row from just before the thread asked, and then the one that says so too.
    t3.send(t3.updated({ ...running, title: 'Nightly import, row 12' }, before));
    await inbox.shows('Nightly import, row 12');
    expect(await inbox.cards()).toEqual(['import']);
    t3.send(t3.updated(waiting('Nightly import, waiting')));
    await inbox.shows('Nightly import, waiting');
    await inbox.sync.syncNow(true);
    await later();
    expect([await inbox.cards(), inbox.alerts]).toEqual([['import'], ['@studio/import/request-1']]);

    // Answered in T3. The row from just before that does not bring the card back.
    before = t3.state.sequence;
    t3.live('import', 'runtime-request.updated', { ...asked, status: 'resolved' });
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual([]), { timeout: 5000 });
    t3.send(t3.updated(waiting('Nightly import, row 14'), before));
    await inbox.shows('Nightly import, row 14');
    expect(inbox.asks()).toEqual({ 'import/request-1': 't3_request_completed' });

    // Another question. A T3 that sends no numbers can still name the answered one a moment later.
    t3.live('import', 'runtime-request.updated', { ...asked, id: 'request-2', status: 'pending' });
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['import']), { timeout: 5000 });
    const { sequence: _none, ...unnumbered } = t3.updated(waiting('Nightly import, no number'));
    t3.send(unnumbered);
    await inbox.shows('Nightly import, no number');
    expect(inbox.asks()).toEqual({ 'import/request-1': 't3_request_completed', 'import/request-2': 'open' });
  }, 20_000);
});

describe('A machine that ended its pairing', () => {
  /** Dusk with Studio linked, on a clock that `wait` and `sleep` put forward. */
  async function linked() {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'));
    let inbox = await dusk(t3);
    await inbox.shows('Header colour');
    let ahead = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => performance.timeOrigin + performance.now() + ahead);
    const ask = () => inbox.call('POST', '/environments/probe-all');
    const status = (wanted: string) => vi.waitFor(async () => {
      await ask();
      expect((await inbox.feed()).environments).toMatchObject([{ status: wanted }]);
    }, { timeout: 5000 });
    return {
      t3, status, call: (...args: Parameters<typeof inbox.call>) => inbox.call(...args),
      card: async () => (await inbox.feed()).cards.find((card) => card.id === '@signin/studio')!,
      end: async () => { t3.state.signedOut = true; t3.drop(); await status('sign_in'); },
      connect: async () => { t3.state.signedOut = false; await status('online'); },
      restart: async (meanwhile = () => {}) => {
        await inbox.close();
        meanwhile();
        inbox = await dusk(null, inbox.dbPath);
      },
      signUp: (name: string) => inbox.store.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/' + name, p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER }),
      /** The computer sleeps, so nothing is asked. */
      sleep: (hours: number) => { ahead += hours * 3_600_000; },
      /** What alerts in a sync so many minutes later. The machine is asked all the time, as Dusk does. */
      alerts: async (minutes: number) => {
        for (let i = 0; i < minutes; i++) {
          ahead += 60_000;
          await ask();
        }
        await inbox.sync.syncNow(true);
        await new Promise((resolve) => setTimeout(resolve, 100));
        return inbox.alerts.splice(0);
      },
    };
  }

  it('alerts once for each time, when T3 still refuses it after some minutes', async () => {
    const { t3, status, card, end, connect, restart, signUp, sleep, alerts } = await linked();
    // It refuses for a moment only, and once more much later.
    await end();
    expect(await alerts(1)).toEqual([]);
    await connect();
    expect(await alerts(7)).toEqual([]);
    const ended = Date.now();
    await end();
    expect(await alerts(0)).toEqual([]);
    // The card is as old as the end of the pairing, not as the machine.
    const { askCreatedAt } = await card();
    expect(Math.abs(Date.parse(askCreatedAt) - ended)).toBeLessThan(60_000);
    // A check that gets no answer says nothing about the pairing, so the wait goes on.
    expect(await alerts(4)).toEqual([]);
    t3.state.away = true;
    await status('degraded');
    t3.state.away = false;
    await status('sign_in');
    expect(await alerts(3)).toEqual(['@signin/studio']);
    expect(await alerts(7)).toEqual([]);
    await restart();
    await status('sign_in');
    expect(await alerts(7)).toEqual([]);
    expect((await card()).askCreatedAt).toBe(askCreatedAt);

    // The person connected it again. That pairing ends too, while Dusk is not running.
    await connect();
    await restart(() => { t3.state.signedOut = true; sleep(1); });
    // One more browser gets alerts by now, after T3 last took the pairing and before it refuses it.
    signUp('phone');
    await status('sign_in');
    expect(await alerts(0)).toEqual([]);
    // A night is no refusal, so the wait starts over.
    expect(await alerts(4)).toEqual([]);
    sleep(8);
    expect(await alerts(0)).toEqual([]);
    expect(await alerts(5)).toEqual([]);
    expect(await alerts(3)).toEqual(['@signin/studio', '@signin/studio']);
    expect(await alerts(7)).toEqual([]);
  }, 20_000);

  it('does not alert when that was while alerts were off, also after a restart', async () => {
    const { call, end, status, restart, alerts } = await linked();
    const turn = (humanBlockingAsks: boolean) => call('PATCH', '/alerts', { alerts: { humanBlockingAsks } });
    expect((await turn(false)).status).toBe(200);
    await end();
    expect(await alerts(7)).toEqual([]);
    await turn(true);
    expect(await alerts(7)).toEqual([]);
    await restart();
    await status('sign_in');
    expect(await alerts(7)).toEqual([]);
  }, 20_000);

  it('is not one that something in front of its T3 lets nobody through to', async () => {
    const t3 = await anotherMachine();
    const inbox = await dusk(t3);
    const machine = async () => (await inbox.feed()).environments[0].status;
    await vi.waitFor(async () => expect(await machine()).toBe('online'), { timeout: 5000 });
    t3.state.walled = true;
    t3.drop();
    // Its address is asked again, and more than once.
    for (let i = 0; i < 3; i++) await inbox.call('POST', '/environments/probe-all');
    // To connect it again would not help, so it is offline and has no card that asks for it.
    expect(await machine()).toBe('degraded');
    expect((await inbox.feed()).cards).toEqual([]);
  }, 20_000);

  it.each([['offline', 'sign_in'], ['healthy', 'degraded']])('with another address that is %s counts as %s', (health, status) => {
    const routes = [{ kind: 'lan', health: 'unauthorized' }, { kind: 'tailscale', health }];
    const host = { id: 'studio', name: 'Studio', enabled: true, activeRoute: null, routes } as Environment;
    expect(new T3HostAdapter(host, {} as RuntimeConfig, {} as EnvironmentStore, () => undefined).status).toBe(status);
  });
});

describe('The first list of a machine', () => {
  async function twoThreads() {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    t3.hold(listed('totals', 'Order totals'), [said('done-totals', 'assistant', DONE, 1)]);
    return t3;
  }
  /** Dusk's connection alone, with its clock in the test's hands: a heartbeat every twelve seconds, eight for an answer. */
  async function connect(t3: Machine) {
    const real = setTimeout;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    cleanup.push(() => { vi.useRealTimers(); });
    const states: string[] = [];
    const lists: string[][] = [];
    const reads: string[] = [];
    const client = new RpcClient({
      environmentId: t3.id, target: { origin: t3.origin, kind: 'local' }, session: t3.session, owner: () => 'person',
      onEvent: (event) => {
        if (event.type === 'snapshot') lists.push(event.threads.map((t) => t.id).sort());
        if (event.type === 'projection') reads.push(event.threadId);
      },
      onChange: (up) => states.push(up ? 'up' : 'lost'),
    });
    cleanup.push(() => client.stop());
    client.start();
    await vi.waitFor(() => expect(t3.state.listOptions).toHaveLength(1), { timeout: 5000 });
    /** Lets time pass, once everything T3 sent so far has arrived. Without a number, up to the next heartbeat. */
    const pass = async (ms = 12_000) => {
      await new Promise((resolve) => real(resolve, 20));
      vi.advanceTimersByTime(ms);
    };
    return { client, states, lists, reads, pass };
  }

  it('is asked for without the threads the inbox never shows', async () => {
    const t3 = await twoThreads();
    await connect(t3);
    // The checks that a real T3 has to pass ask for the same list.
    expect(t3.state.listOptions).toEqual([SHORT_LIST]);
  }, 20_000);

  it('gets all the time it needs while it is arriving', async () => {
    const t3 = await twoThreads();
    t3.state.pieces = 10;
    const { client, states, lists, pass } = await connect(t3);
    // Nearly two minutes, in which no answer to a heartbeat gets through.
    for (let i = 0; i < 9; i++) {
      t3.piece();
      await pass();
      expect(client.arriving).toBe(true);
    }
    expect(states).toEqual([]);
    t3.piece();
    await vi.waitFor(() => expect(states).toEqual(['up']), { timeout: 5000 });
    expect(lists).toEqual([['colour', 'totals']]);
    expect(t3.state.sockets).toBe(1);
  }, 20_000);

  it('brings a card for each thread that waits, and rings only for what came after the machine was connected', async () => {
    const t3 = await twoThreads();
    t3.hold(listed('labels', 'Order labels', { status: 'failed' }));
    t3.asks(listed('import', 'Nightly import', { latestRunCompletedAt: null }), [{ id: 'which', question: 'Which file?', options: [] }]);
    const dbPath = database();
    pair(dbPath, { local: t3 }, at(5));
    const inbox = await dusk(null, dbPath);
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import', 'labels']), { timeout: 5000 });
    t3.hold({ ...t3.rows.get('totals')!, updatedAt: at(6), latestUserAuthoredMessageAt: at(5) }, [
      said('u4', 'user', 'One more', 5), said('ask-totals', 'assistant', NEEDS('round up or down'), 6)]);
    t3.send(t3.updated(t3.rows.get('totals')!));
    await vi.waitFor(async () => expect(await inbox.cards()).toEqual(['colour', 'import', 'labels', 'totals']), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await vi.waitFor(() => expect(inbox.alerts.map((id) => id.split('/')[1])).toContain('totals'), { timeout: 5000 });
    await later();
    expect(inbox.alerts).toHaveLength(1);

    // The agent asks again what waited before, word for word. The card stays, and it rings once.
    t3.hold({ ...t3.rows.get('colour')!, updatedAt: at(7) }, [
      said('ask-colour', 'assistant', NEEDS('pick a colour'), 1), said('ask-again', 'assistant', NEEDS('pick a colour'), 7)]);
    t3.send(t3.updated(t3.rows.get('colour')!));
    await vi.waitFor(() => expect(inbox.asks()).toMatchObject({ 'colour/ask-again': 'open' }), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await vi.waitFor(() => expect(inbox.alerts.map((id) => id.split('/')[1])).toEqual(['totals', 'colour']), { timeout: 5000 });
    await inbox.sync.syncNow(true);
    await later();
    expect(inbox.alerts).toHaveLength(2);
    expect(await inbox.cards()).toEqual(['colour', 'import', 'labels', 'totals']);
  }, 20_000);

  it('is given up when nothing more of it came for a minute', async () => {
    const t3 = await twoThreads();
    t3.state.pieces = 10;
    const { client, states, pass } = await connect(t3);
    for (let i = 0; i < 3; i++) {
      t3.piece();
      await pass();
    }
    for (let i = 0; i < 4; i++) await pass();
    expect(client.arriving).toBe(false);
    expect(states).toEqual([]);
    await pass();
    expect(states).toEqual(['lost']);
    t3.state.pieces = 0;
    await vi.waitFor(() => expect(states).toEqual(['lost', 'up']), { timeout: 5000 });
  }, 20_000);

  it('is given up when T3 only answers heartbeats for a minute', async () => {
    const t3 = await twoThreads();
    t3.state.firstMessage = { kind: 'synchronized' };
    t3.state.detailsAfterList = false;
    const { client, states, pass } = await connect(t3);
    // The first one still finds T3's other first messages. They are no list, so none counts as arriving.
    for (let i = 0; i < 5; i++) {
      await pass();
      expect(client.arriving).toBe(false);
    }
    expect(states).toEqual([]);
    await pass();
    expect(states).toEqual(['lost']);
  }, 20_000);

  it('is not cut off by a check of its route, and the machine counts as connecting meanwhile', async () => {
    const t3 = await twoThreads();
    t3.state.pieces = 3;
    const inbox = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.listOptions).toHaveLength(1), { timeout: 5000 });
    t3.piece();
    // The list fills the line, so a check of the route gets no answer.
    t3.state.away = true;
    const { environments } = (await inbox.app.inject({ method: 'POST', url: '/api/environments/probe-all' })).json();
    expect(environments).toMatchObject([{ status: 'connecting', activeRoute: 'local' }]);
    t3.piece();
    t3.piece();
    await inbox.shows('Header colour');
    expect(t3.state.sockets).toBe(1);
  }, 20_000);

  it('is not started over when the person has the machine checked again meanwhile', async () => {
    const t3 = await twoThreads();
    t3.state.pieces = 3;
    const inbox = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.listOptions).toHaveLength(1), { timeout: 5000 });
    t3.piece();
    await inbox.app.inject({ method: 'POST', url: '/api/environments/probe-all' });
    t3.piece();
    t3.piece();
    await inbox.shows('Header colour');
    expect(t3.state.sockets).toBe(1);
  }, 20_000);

  it('is followed by reads of its threads, which get their time on a slow line too', async () => {
    const t3 = await twoThreads();
    for (const [id, row] of t3.rows) t3.hold(row, [said('report-' + id, 'assistant', 'A long report. '.repeat(500), 1)]);
    t3.state.readPieces = 8;
    const { states, reads, pass } = await connect(t3);
    await vi.waitFor(() => expect(t3.state.reads).toHaveLength(2), { timeout: 5000 });
    // A piece every seven seconds, so close to a minute for both.
    for (let i = 0; i < 8; i++) {
      expect(reads).toEqual([]);
      t3.piece();
      await pass(7_000);
    }
    await vi.waitFor(() => expect(reads.sort()).toEqual(['colour', 'totals']), { timeout: 5000 });
    expect([t3.state.reads.length, states]).toEqual([2, ['up']]);
  }, 20_000);

  it('gives up on a read that T3 never answers, although the line brings other news', async () => {
    const t3 = await twoThreads();
    const { client, reads, pass } = await connect(t3);
    await vi.waitFor(() => expect(reads).toHaveLength(2), { timeout: 5000 });
    t3.state.readPieces = 1;
    let ended = '';
    client.timeline('colour').catch((error: Error) => { ended = error.message; });
    for (let i = 0; i < 4; i++) {
      expect(ended).toBe('');
      t3.sendAnyway(t3.updated(t3.rows.get('totals')!));
      await pass(8_000);
    }
    await vi.waitFor(() => expect(ended).toBe('T3 is not answering right now.'));

    // Without other news it is given up at once.
    ended = '';
    client.timeline('colour').catch((error: Error) => { ended = error.message; });
    await pass(8_000);
    await vi.waitFor(() => expect(ended).toBe('T3 is not answering right now.'));
  }, 20_000);

  it('leaves an open connection up while a long message holds back the answers to its heartbeats', async () => {
    const t3 = await twoThreads();
    const { states, pass } = await connect(t3);
    await vi.waitFor(() => expect(states).toEqual(['up']), { timeout: 5000 });
    t3.sendSlowly(6, t3.updated(t3.rows.get('colour')!));
    for (let i = 0; i < 6; i++) {
      t3.piece();
      await pass();
    }
    await pass();
    expect(states).toEqual(['up']);
    // Without an answer and without anything else, it ends. A relay between the two may still send a Ping of its own.
    t3.sendSlowly(6, t3.updated(t3.rows.get('colour')!));
    expect(states).toEqual(['up']);
    for (let i = 0; i < 2; i++) {
      t3.ping();
      await pass();
    }
    expect(states).toEqual(['up', 'lost']);
  }, 20_000);
});

describe('A check of the route in use', () => {
  const silent = () => new Promise<never>(() => undefined);
  const refuses = async () => { throw new AuthError(); };
  /** A relay on the way answers in T3's place. */
  const errorPage = async () => { throw new HostError('No T3 answers at that address.', 502); };
  /** A machine in use over Tailscale, where a check ends as `check` does. Its LAN address answers. */
  function machine(check: () => Promise<unknown>, line: { brings: boolean; loading: boolean }) {
    const route = (kind: 'tailscale' | 'lan'): Route => ({ kind, origin: 'https://' + kind, latencyMs: null, mode: 'rpc', health: 'healthy',
      successes: 1, checkedAt: null, lastSuccessAt: null });
    const host: Environment = { id: 'studio', name: 'Studio', kind: 'desktop', preferredRoute: null, activeRoute: 'tailscale', enabled: true,
      localFallback: false, linkOut: 'app', addedAt: at(0), t3Version: null, switchedAt: 0, routes: [route('tailscale'), route('lan')] };
    const manager = new RouteManager(host, (r) => (r.kind === 'tailscale' ? check() : Promise.resolve()), () => undefined, 30);
    let heard = 1;
    manager.connection = (r) => (r.kind === 'tailscale' ? { heard: line.brings ? heard++ : heard, loading: line.loading } : undefined);
    return { host, manager };
  }

  it.each([
    ['says nothing when no answer comes while the connection brings something', silent, { brings: true, loading: false }, 'tailscale'],
    ['says nothing when no answer comes while T3 puts its first list together', silent, { brings: false, loading: true }, 'tailscale'],
    ['says nothing when a relay answers with an error while the connection brings something', errorPage, { brings: true, loading: true }, 'tailscale'],
    ['ends the route when a relay answers with an error and nothing else comes', errorPage, { brings: false, loading: true }, 'lan'],
    ['ends the route when neither an answer nor anything else comes', silent, { brings: false, loading: false }, 'lan'],
    ['ends the route when T3 refuses the pairing, whatever the connection brings', refuses, { brings: true, loading: true }, 'lan'],
  ] as const)('%s', async (_what, check, line, active) => {
    const { host, manager } = machine(check, line);
    await manager.refresh();
    expect(host.activeRoute).toBe(active);
  });

  it.each([
    ['opens', undefined],
    ['is replaced by a new one, which has brought less so far,', 5_000_000],
  ] as const)('says nothing when no answer comes while the connection %s', async (_what, before) => {
    const { host, manager } = machine(silent, { brings: false, loading: false });
    let heard: number | undefined = before;
    manager.connection = (r) => (r.kind === 'tailscale' && heard !== undefined ? { heard, loading: false } : undefined);
    const checked = manager.refresh();
    heard = 400;
    await checked;
    expect(host.activeRoute).toBe('tailscale');
  });

  it.each([
    ['stays on it while the connection brings something', { brings: true, loading: true }, 'tailscale'],
    ['moves on when it brings nothing', { brings: false, loading: true }, 'lan'],
  ] as const)('%s, although another route answers', async (_what, line, active) => {
    const { answerMs } = ROUTE_BOUNDS;
    cleanup.push(() => { ROUTE_BOUNDS.answerMs = answerMs; });
    ROUTE_BOUNDS.answerMs = [20, 20];
    const { host, manager } = machine(silent, line);
    await manager.watch();
    expect(host.activeRoute).toBe(active);
  });
});

describe('A machine whose T3 is newer', () => {
  const relay = { kind: 'relay', httpBaseUrl: 'https://studio.example.net' };
  it.each<[string, object]>([
    ['name a new kind of address', { directEndpoints: [relay] }],
    ['list its addresses in a new shape', { directEndpoints: { relay } }],
    ['list its providers in a new shape', { providers: { claudeAgent: {} } }],
    ['name the machine in a new shape', { environment: 'studio' }],
  ])('keeps its connection, threads and cards when its settings %s', async (_what, settings) => {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    t3.state.settings = settings;
    const inbox = await dusk(t3);
    await vi.waitFor(async () => expect([(await inbox.feed()).environments.map((e) => e.status), await inbox.cards()])
      .toEqual([['online'], ['colour']]), { timeout: 5000 });
    // The same as news later, and news without any shape.
    t3.sendSettings({ type: 'providerStatuses', payload: settings }, { type: 7 }, 'nothing');
    t3.send(t3.updated({ ...t3.rows.get('colour')!, title: 'Header colour, lighter', updatedAt: at(5) }));
    await inbox.shows('Header colour, lighter');
    expect([await inbox.cards(), t3.state.sockets]).toEqual([['colour'], 1]);
    // The stand-in answers the check without naming itself.
    expect(await inbox.call('POST', '/environments/studio/test-dispatch')).toMatchObject({ status: 200, body: { canDispatch: true } });
  }, 20_000);

  it('keeps the providers it named when later news of them cannot be read', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'));
    t3.state.settings = { providers: [{ instanceId: 'claudeAgent', driver: 'claude', enabled: true, status: 'ready' }, { instanceId: 7 }] };
    const inbox = await dusk(t3);
    const providers = async () => (await inbox.feed()).providers.map((p) => p.instanceId);
    await vi.waitFor(async () => expect(await providers()).toEqual(['claudeAgent']), { timeout: 5000 });
    t3.sendSettings({ type: 'providerStatuses', payload: { providers: { claudeAgent: {} } } },
      { type: 'providerStatuses', payload: { providers: [{ claudeAgent: {} }] } });
    t3.send(t3.updated({ ...t3.rows.get('colour')!, title: 'Header colour, lighter', updatedAt: at(5) }));
    await inbox.shows('Header colour, lighter');
    expect(await providers()).toEqual(['claudeAgent']);
  }, 20_000);

  it('is not taken for the paired one when its settings name another machine', async () => {
    const t3 = await anotherMachine();
    t3.state.settings = { environment: { environmentId: 'laptop' } };
    const inbox = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.sockets).toBeGreaterThan(1), { timeout: 5000 });
    expect((await inbox.feed()).environments.map((e) => e.status)).not.toContain('online');
  }, 20_000);
});

describe('A machine whose clock is an hour behind', () => {
  it('is connected all the same', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'));
    t3.state.behindMs = 3_600_000;
    const inbox = await dusk(t3);
    await inbox.shows('Header colour');
    expect((await inbox.feed()).environments).toMatchObject([{ status: 'online' }]);
  });
});

describe('Reads of idle threads', () => {
  it('are tried again when one fails, and a thread that left is left alone', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    t3.hold(listed('totals', 'Order totals'), [said('done-totals', 'assistant', DONE, 1)]);
    // Both reads fail, and one of the threads is archived right after.
    t3.state.failReads = 2;
    t3.state.afterRead = (threadId) => {
      if (threadId === 'totals') t3.send({ kind: 'thread.removed', sequence: 9, location: 'active', threadId });
    };
    const events: StreamEvent[] = [];
    const client = new RpcClient({
      environmentId: t3.id, target: { origin: t3.origin, kind: 'local' }, session: t3.session, owner: () => 'person',
      onEvent: (event) => events.push(event), onChange: () => {}, readAgainMs: [200, 200],
    });
    cleanup.push(() => client.stop());
    client.start();
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'projection').map((e) => 'threadId' in e && e.threadId)).toEqual(['colour']), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(t3.state.reads.toSorted()).toEqual(['colour', 'colour', 'totals']);
    expect(t3.state.sockets).toBe(1);
  }, 20_000);

  it('stop after three failures', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    t3.state.failReads = Infinity;
    const client = new RpcClient({
      environmentId: t3.id, target: { origin: t3.origin, kind: 'local' }, session: t3.session, owner: () => 'person',
      onEvent: () => {}, onChange: () => {}, readAgainMs: [20, 40],
    });
    cleanup.push(() => client.stop());
    client.start();
    await vi.waitFor(() => expect(t3.state.reads).toHaveLength(3), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(t3.state.reads).toHaveLength(3);
    // News of the thread starts over.
    t3.send(t3.updated({ ...t3.rows.get('colour')!, updatedAt: at(5) }));
    await vi.waitFor(() => expect(t3.state.reads).toHaveLength(6), { timeout: 5000 });
  }, 20_000);

  it('stop after three when T3 answers and the inbox cannot take the read', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'), [said('ask-colour', 'assistant', NEEDS('pick a colour'), 1)]);
    const client = new RpcClient({
      environmentId: t3.id, target: { origin: t3.origin, kind: 'local' }, session: t3.session, owner: () => 'person',
      onEvent: (event) => { if (event.type === 'projection') throw new Error('database or disk is full'); },
      onChange: () => {}, readAgainMs: [20, 40],
    });
    cleanup.push(() => client.stop());
    client.start();
    await vi.waitFor(() => expect(t3.state.reads).toHaveLength(3), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(t3.state.reads).toHaveLength(3);
  }, 20_000);
});

describe('The scan in setup', () => {
  it('names each machine, how many threads came from it and how far it is', async () => {
    const t3 = await anotherMachine();
    t3.hold(listed('colour', 'Header colour'), [said('u1', 'user', 'Pick one', 0)]);
    t3.hold(listed('totals', 'Order totals'), [said('u2', 'user', 'Check them', 0)]);
    // Connected, and its list has not come yet.
    t3.state.firstMessage = { kind: 'synchronized' };
    t3.state.detailsAfterList = false;
    const inbox = await dusk(t3);
    vi.spyOn(inbox.environments, 'settled').mockResolvedValue(undefined);
    const says = (threads: number, state: string) => vi.waitFor(async () => {
      const { preview } = (await inbox.app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: {} })).json();
      expect(preview.machines).toEqual([{ id: 'studio', name: 'Studio', thisDevice: false, threads, state }]);
      expect(preview.totals.userThreads).toBe(threads);
    }, { timeout: 8000 });
    await vi.waitFor(() => expect(t3.state.acks).toBeGreaterThan(0));
    await says(0, 'sending');
    t3.state.firstMessage = null;
    t3.drop();
    await says(2, 'read');
    t3.state.away = true;
    t3.drop();
    await says(2, 'offline');
    t3.state.away = false;
    await says(2, 'read');
    t3.state.signedOut = true;
    t3.drop();
    await says(2, 'signed_out');
    await inbox.app.inject({ method: 'PATCH', url: '/api/environments/studio', payload: { enabled: false } });
    await says(0, 'off');
  }, 30_000);

  it.each([['unknown', 'sending'], ['healthy', 'sending'], ['offline', 'signed_out']])(
    'counts a machine whose other route is %s as %s after one route refused the pairing', (health, state) => {
      const store = { bringDraftsBack: () => 0, listCards: () => [] as InboxCard[] } as unknown as Store;
      const machines = new EnvironmentAggregator({} as RuntimeConfig, {} as EnvironmentAskStore, store);
      const routes = [{ kind: 'lan', health: 'unauthorized' }, { kind: 'tailnet', health }];
      machines.attach({ status: 'sign_in', host: { id: 'studio', name: 'Studio', enabled: true, routes } } as unknown as T3HostAdapter);
      expect(machines.threadLists()).toEqual([{ environmentId: 'studio', label: 'Studio', state, threads: [], waiting: 0, unread: 0 }]);
    });
});
