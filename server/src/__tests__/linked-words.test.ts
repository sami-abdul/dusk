import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hashDecisionItem, type ClosedByWords, type StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { AnswerReader } from '../answers/reader.js';
import { Store } from '../db.js';
import { extractDecisionProgress } from '../services/decisions.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore } from '../t3-host/asks.js';
import { shownAsk } from '../t3-host/linked-cards.js';
import { linkedSource } from '../t3-host/linked-source.js';
import { forAsk, replyIds } from '../t3-host/reply-ids.js';
import type { StreamEvent } from '../t3-host/types.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import { changedLists, checkLater, checkRepeat, movedTo, original, queuedReply, repeats } from './fixtures/repeated-questions.js';
import { plan, TUESDAY } from './fixtures/answers.js';
import { anotherMachine, at, cleanup, NEEDS, cleanUp, database, dusk as server, listed, ownHistory, said, type Said } from './fixtures/linked-machine.js';

afterEach(cleanUp);

/** Dusk as it was when it showed a list below "Needs operator:" as one question. */
const older = vi.hoisted(() => ({ is: false }));
vi.mock('../collectors/closing-lines.js', async (original) => {
  const now = await original<typeof import('../collectors/closing-lines.js')>();
  const { asBefore } = await import('./fixtures/older-lists.js');
  return { ...now, readClosingPairs: (...args: Parameters<typeof now.readClosingPairs>) => (older.is ? asBefore(now) : now.readClosingPairs)(...args) };
});

type Run = { id: string; status: string; startedAt: string | null; completedAt: string | null; userMessageId?: string };

/** Closing lines that ask for these, with a default for none. */
const ASKS = (...asks: string[]) => `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${asks.map((ask, i) => `${i + 1}. ${ask}`).join(' ')}\nDefault: wait`;
const FIVE = ['Accept A, B and C', 'Send it to Dana Reyes?', 'Sign in to the shop once', 'Pick a colour', 'Say who checks it'];
const ONE = 'Merge the branch?';
const PLAIN = 'The new start page is ready.\n\nShould I publish it now, or wait until Monday?';
/** What T3 calls an answer from the card of this ask, whichever Dusk it was sent from. */
const answerTo = (askId: string, name = 'lines') => forAsk(replyIds('reply', name), askId).messageId;

/** One thread of another machine, as its T3 tells of it. Every step is some minutes after the last. */
function thread(id = 'shop') {
  const messages: Said[] = [];
  const runs: Run[] = [];
  let sequence = 1;
  const heard = new Set<(event: object) => void>();
  let isAway = false;
  const send = (event: object) => { for (const hear of isAway ? [] : heard) hear({ ...event, sequence: ++sequence }); };
  const isActive = (run: Run) => ['preparing', 'starting', 'running', 'waiting'].includes(run.status);
  const row = () => {
    const latest = runs.at(-1)!;
    const active = runs.find(isActive);
    // T3 goes by when a message was last changed, and one that waits can be changed.
    const changed = (which: (m: Said) => boolean) => messages.filter((m) => m.role === 'user' && which(m)).map((m) => m.updatedAt).sort().at(-1) ?? null;
    return listed(id, 'New shop', {
      status: active?.status ?? latest.status, activeRunId: active?.id ?? null,
      latestRunId: latest.id, latestRunStartedAt: latest.startedAt, latestRunCompletedAt: latest.completedAt,
      updatedAt: messages.reduce((last, m) => (m.updatedAt > last ? m.updatedAt : last), at(0)),
      latestUserMessageAt: changed(() => true), latestUserAuthoredMessageAt: changed((m) => m.createdBy === 'user'),
    });
  };
  const t3 = {
    id, messages, runs,
    /** What happens while the machine has no connection. Dusk hears of it with the next list and the next read. */
    away(happens: () => void) { isAway = true; happens(); isAway = false; },
    /** Sends the row of the list, as T3 does after each step. */
    lists: () => send({ type: 'thread.updated', thread: row() }),
    /** Sends the thread whole, as T3 does when Dusk reads it. */
    shows: (all = messages) => send({ type: 'projection', threadId: id, projection: { messages: all, runs, runtimeRequests: [] } }),
    snapshot: () => ({ type: 'snapshot', threads: [row()] }),
    says(message: Said) {
      const known = messages.findIndex((m) => m.id === message.id);
      if (known < 0) messages.push(message);
      else messages[known] = message;
      send({ type: 'message.updated', threadId: id, message });
    },
    /** A run begins, waits or ends. */
    run(run: Partial<Run> & { id: string }) {
      const known = runs.find((one) => one.id === run.id);
      const now: Run = { status: 'running', startedAt: null, completedAt: null, ...known, ...run };
      if (known) Object.assign(known, now);
      else runs.push(now);
      send({ type: now.status === 'queued' ? 'queue.updated' : 'run.updated', threadId: id, run: { ...now } });
    },
    /** The agent begins to work by itself, such as when a command of its is over. */
    begins(run: string, minute: number) { t3.run({ id: run, startedAt: at(minute) }); t3.lists(); },
    /** The agent writes this as the last of its run. */
    ends(message: string, text: string, minute: number, run = runs.find(isActive)!.id) {
      t3.says({ ...said(message, 'assistant', text, minute), runId: run });
      t3.run({ id: run, status: 'completed', completedAt: at(minute) });
      t3.lists();
    },
    /** The person types this in T3 while the agent is at work, so it waits for a run of its own. */
    queues(message: string, text: string, minute: number, run: string, extra: Partial<Said> = {}) {
      t3.says({ ...said(message, 'user', text, minute), runId: run, ...extra });
      t3.run({ id: run, status: 'queued', userMessageId: message });
      t3.lists();
    },
  };
  t3.runs.push({ id: 'run-1', status: 'running', startedAt: at(0), completedAt: null, userMessageId: 'start' });
  t3.messages.push({ ...said('start', 'user', 'Please begin.', 0), runId: 'run-1' });
  return { ...t3, hear: (listen: (event: object) => void) => { heard.add(listen); return () => void heard.delete(listen); } };
}
type Thread = ReturnType<typeof thread>;

/**
 * Dusk without a server, connected to the machine of that thread, with a plan that answers when the test says so. `isRead`:
 * T3 has sent the thread whole, as it does right after its list. `since`: when the version began that reads answers, or null
 * for the one before it.
 */
function dusk(t3: Thread, { withPlan = true, waitMs = 60_000, store = new Store(':memory:'), isRead = true, since = at(0) as string | null } = {}) {
  if (since) store.setMeta('answers_read_since', since);
  store.setMeta('done_rule_from', at(0));
  const reads = plan();
  const alerts: string[] = [];
  const news: string[] = [];
  const answers = new AnswerReader({
    store, waitMs, canRead: () => withPlan, isBusy: () => false, asksBack: (_, words) => words.trim().endsWith('?'), read: reads.readAnswer,
    changed: (key) => { news.push(key); machines.heard(key); }, answered: (card) => machines.answered(shownAsk(linkedSource(card)!)),
  });
  const none = path.join(path.dirname(database()), 'none');
  const machines = new EnvironmentAggregator({ t3EnvironmentId: 'this-device', workspaces: [], wattsonDir: none } as unknown as RuntimeConfig,
    new EnvironmentAskStore(store.db), store, undefined, since ? answers : null);
  machines.onOpened = (card) => alerts.push(card.askMessageId!);
  machines.attach({ host: { id: 'studio', name: 'Studio', kind: 'desktop', enabled: true, addedAt: at(0) }, status: 'online' } as unknown as T3HostAdapter);
  const hears = (event: object) => { machines.update('studio', event as StreamEvent); };
  hears(t3.snapshot());
  const leave = t3.hear(hears);
  if (isRead) t3.shows();
  const stop = () => { leave(); answers.close(); machines.stop(); };
  cleanup.push(stop);
  const cards = () => store.listCards().filter((card) => card.threadId === `@studio/${t3.id}`);
  /** The card of an ask, whatever became of it. */
  const card = (askMessageId: string) => cards().find((one) => one.askMessageId === askMessageId);
  /** What is on the list: the message that asks, and the numbers of its items that are still open. */
  const list = () => cards().filter(({ status }) => status === 'open').map((one) => [one.askMessageId, openItems(one)]);
  const ask = (askId: string) => (store.db.prepare('SELECT coalesce(resolution_note, status) AS how FROM environment_asks WHERE ask_id = ?')
    .get(askId) as { how: string } | undefined)?.how;
  /** Moves a card as a person does by hand. */
  const move = (id: string, status: 'done' | 'open') => {
    const before = store.getCardById(id)!;
    store.updateCardStatus(id, status, { resolutionNote: status === 'done' ? 'marked_done_in_inbox' : null });
    store.movedByHand([id]);
    if (status === 'open') answers.takenBack(before);
    machines.check();
  };
  return { store, machines, answers, asked: reads.asked, says: reads.says, alerts, news, card, list, ask, move, hears, stop };
}
/** The thread has asked, and the agent goes on by itself in another run. */
function waiting(text: string, how: Parameters<typeof dusk>[1] = {}) {
  const t3 = thread();
  const d = dusk(t3, how);
  t3.ends('ask-1', text, 1);
  t3.begins('run-2', 3);
  return { t3, d };
}
const soon = (check: () => void) => vi.waitFor(check, { timeout: 3000 });
/** Long enough for whatever a reading sets off. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 60));
const closedBy = (card: InboxCard | undefined) => (card?.metadata.closedByWords as ClosedByWords | undefined)?.words;
const folded = (card: InboxCard) => (card.metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined)?.items ?? {};
/** The numbers of the items of a card that are still open. */
const openItems = (card: InboxCard) => card.items.map((_, i) => i + 1).filter((n) => !folded(card)[n - 1]);

describe('Words typed in the T3 of another machine', () => {
  it('fold what they settle at once, and it stays so when the agent repeats the ask before it had them', async () => {
    const { t3, d } = waiting(ASKS(...FIVE));
    expect(d.list()).toEqual([['ask-1', [1, 2, 3, 4, 5]]]);
    t3.queues('words-1', 'accept on all', 5, 'run-3');
    // Nothing closes while a plan reads them, and it is asked once.
    expect(d.list()).toEqual([['ask-1', [1, 2, 3, 4, 5]]]);
    expect(d.asked.map(({ question }) => [question.words, question.items.length])).toEqual([['accept on all', 5]]);
    d.says({ 1: 'accept on all' });
    await soon(() => expect(d.list()).toEqual([['ask-1', [2, 3, 4, 5]]]));

    t3.ends('ask-2', ASKS(...FIVE), 15);
    expect(d.list()).toEqual([['ask-2', [2, 3, 4, 5]]]);
    t3.run({ id: 'run-3', status: 'running', startedAt: at(16) });
    t3.lists();
    await settled();
    expect(d.list()).toEqual([['ask-2', [2, 3, 4, 5]]]);
    t3.ends('ask-3', ASKS(...FIVE.slice(1)), 24);
    expect(d.list()).toEqual([['ask-3', [1, 2, 3, 4]]]);
    expect(d.asked).toHaveLength(1);
  });

  it('come back as open when the agent asks once more after it had read them', async () => {
    const { t3, d } = waiting(ASKS(...FIVE));
    t3.queues('words-1', 'accept on all', 5, 'run-3');
    d.says({ 1: 'accept on all' });
    await soon(() => expect(d.list()).toEqual([['ask-1', [2, 3, 4, 5]]]));
    t3.ends('note', 'The build is through.', 15);
    t3.run({ id: 'run-3', status: 'running', startedAt: at(16) });
    t3.ends('ask-2', ASKS(...FIVE), 24);
    expect(d.list()).toEqual([['ask-2', [1, 2, 3, 4, 5]]]);
    expect(d.asked).toHaveLength(1);
  });

  it('close the card with the last item, and a repeated ask that they settle is filed as done without an alert', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.queues('words-1', 'accept on all, and take blue', 5, 'run-3');
    d.says({ 1: 'accept on all', 2: 'take blue' });
    await soon(() => expect(d.card('ask-1')).toMatchObject({ status: 'done' }));
    expect(closedBy(d.card('ask-1'))).toBe('accept on all, and take blue');
    expect(d.ask('ask-1')).toMatch(/^answered/);

    t3.ends('ask-2', ASKS('Accept A, B and C', 'Pick a colour'), 15);
    await settled();
    expect(d.list()).toEqual([]);
    expect(d.card('ask-2')).toMatchObject({ status: 'done' });
    expect(closedBy(d.card('ask-2'))).toBe('accept on all, and take blue');
    expect(d.alerts).toEqual(['ask-1']);
    expect(d.asked).toHaveLength(1);

    // The agent has them now, and asks all the same.
    t3.run({ id: 'run-3', status: 'running', startedAt: at(16) });
    t3.ends('ask-3', ASKS('Accept A, B and C', 'Pick a colour'), 24);
    expect(d.list()).toEqual([['ask-3', [1, 2]]]);
    expect(d.alerts).toEqual(['ask-1', 'ask-3']);
  });

  it('are each read for the whole ask when there are two or three in a row', async () => {
    const { t3, d } = waiting(ASKS(...FIVE.slice(0, 3)));
    t3.queues('words-1', 'accept on all', 5, 'run-3');
    t3.queues('words-2', 'yes, send it', 6, 'run-4');
    t3.queues('words-3', 'I am signed in', 7, 'run-5');
    // One after the other, since a later message goes on from what the earlier ones settled.
    const asked = () => d.asked.map(({ question }) => question.words);
    expect(asked()).toEqual(['accept on all']);
    d.says({ 1: 'accept on all' });
    await soon(() => expect(asked()).toEqual(['accept on all', 'yes, send it']));
    d.says({ 2: 'yes, send it' });
    await soon(() => expect(asked()).toEqual(['accept on all', 'yes, send it', 'I am signed in']));
    expect(d.list()).toEqual([['ask-1', [3]]]);
    t3.ends('ask-2', ASKS(...FIVE.slice(0, 3)), 15);
    expect(d.list()).toEqual([['ask-2', [3]]]);
    d.says({ 3: 'I am signed in' });
    await soon(() => expect(d.list()).toEqual([]));
    expect(d.card('ask-2')).toMatchObject({ status: 'done' });
    expect(d.asked).toHaveLength(3);
  });

  it('leave the card closed that they settled one after the other, also when a question back opened it in between', async () => {
    const { t3, d } = waiting(ASKS(...FIVE.slice(0, 3)));
    t3.queues('words-1', 'all of it', 5, 'run-3');
    d.says({ 1: 'all of it', 2: 'all of it', 3: 'all of it' });
    await soon(() => expect(d.list()).toEqual([]));
    t3.queues('words-2', 'wait, what does the first one cost?', 6, 'run-4');
    d.says({}, { again: [1] });
    await soon(() => expect(d.list()).toEqual([['ask-1', [1]]]));
    t3.queues('words-3', 'fine, accept on all', 7, 'run-5');
    d.says({ 1: 'accept on all' });
    await soon(() => expect(d.list()).toEqual([]));
    t3.lists();
    t3.shows();
    await settled();
    expect(d.list()).toEqual([]);
    expect(d.ask('ask-1')).toMatch(/^answered/);
  });

  it('are read for the ask that was there first when both come at once, after the machine was away', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.away(() => {
      t3.queues('words-1', 'accept on all', 5, 'run-3');
      t3.ends('ask-2', ASKS('Accept A, B and C', 'Pick a colour'), 15);
    });
    d.hears(t3.snapshot());
    t3.shows();
    expect(d.list()).toEqual([['ask-2', [1, 2]]]);
    expect(d.answers.readingOf(d.card('ask-2')!)).toBeDefined();
    d.says({ 1: 'accept on all' });
    await soon(() => expect(d.list()).toEqual([['ask-2', [2]]]));
    expect(d.asked).toHaveLength(1);
  });

  it('settle nothing any more once they are taken out of the queue', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.queues('words-1', 'accept on all, and take blue', 5, 'run-3');
    d.says({ 1: 'accept on all', 2: 'take blue' });
    await soon(() => expect(d.list()).toEqual([]));
    t3.run({ id: 'run-3', status: 'cancelled', completedAt: at(8) });
    t3.lists();
    await soon(() => expect(d.list()).toEqual([['ask-1', [1, 2]]]));
    expect(d.ask('ask-1')).toBe('open');
    // T3 does not list that run any more.
    t3.runs.splice(t3.runs.findIndex(({ id }) => id === 'run-3'), 1);
    t3.shows();
    await settled();
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    expect(d.asked).toHaveLength(1);
  });

  it('settle nothing when their run failed before it began, and both cards are there', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.ends('note', 'The build is through.', 4);
    t3.queues('words-1', 'accept on all, and take blue', 5, 'run-3');
    d.says({ 1: 'accept on all', 2: 'take blue' });
    await soon(() => expect(d.list()).toEqual([]));
    t3.run({ id: 'run-3', status: 'failed', completedAt: at(6) });
    t3.lists();
    await soon(() => expect(d.list().length).toBe(2));
    expect(d.card('ask-1')).toMatchObject({ status: 'open' });
    expect(d.store.listCards('open').map(({ kind }) => kind).sort()).toEqual(['decision', 'failed_run']);
  });

  it('still count when T3 hands them to the run under way, whichever it tells first', async () => {
    for (const first of ['run', 'message']) {
      const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
      t3.queues('words-1', 'accept on all, and take blue', 5, 'run-3');
      d.says({ 1: 'accept on all', 2: 'take blue' });
      await soon(() => expect(d.list()).toEqual([]));
      const moves = [() => t3.run({ id: 'run-3', status: 'cancelled', completedAt: at(6) }),
        () => t3.says({ ...t3.messages.find(({ id }) => id === 'words-1')!, runId: 'run-2', updatedAt: at(6) })];
      for (const move of first === 'run' ? moves : moves.reverse()) move();
      t3.lists();
      await settled();
      expect(d.list()).toEqual([]);
      expect(d.asked).toHaveLength(1);
    }
  });

  it('settle a question in plain words too, also when the agent asks it once more before it had them', async () => {
    const { t3, d } = waiting(PLAIN);
    t3.queues('words-1', 'publish it now', 5, 'run-3');
    d.says({ 1: 'publish it now' });
    await settled();
    expect(d.list()).toEqual([]);
    t3.ends('ask-2', PLAIN, 15);
    t3.run({ id: 'run-3', status: 'running', startedAt: at(16) });
    t3.ends('note', 'It is online now.', 20);
    await settled();
    expect(d.list()).toEqual([]);
    expect(d.alerts).toEqual(['ask-1']);
    expect(d.asked).toHaveLength(1);
  });

  it('are read anew when the person edits them while they wait', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.queues('words-1', 'accept on all, and take blue', 5, 'run-3');
    d.says({ 1: 'accept on all', 2: 'take blue' });
    await soon(() => expect(d.list()).toEqual([]));
    t3.says({ ...t3.messages.find(({ id }) => id === 'words-1')!, text: 'take blue', updatedAt: at(6) });
    t3.lists();
    await soon(() => expect(d.asked).toHaveLength(2));
    d.says({ 2: 'take blue' });
    await soon(() => expect(d.list()).toEqual([['ask-1', [1]]]));
    // It is no newer message, although T3's list gives a later time for it.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    d.machines.check();
    expect(d.list()).toEqual([['ask-1', [1]]]);
    t3.run({ id: 'run-3', status: 'cancelled', completedAt: at(8) });
    t3.lists();
    await soon(() => expect(d.list()).toEqual([['ask-1', [1, 2]]]));
    expect(d.asked).toHaveLength(2);
  });
});

describe('Words typed into a thread that nobody follows', () => {
  const TWO = ASKS('Accept A, B and C', 'Pick a colour');
  /** The thread has asked and is quiet. The person types, and T3's list says so before the words are here. */
  const typed = (text: string, how: Parameters<typeof dusk>[1] = {}) => {
    const t3 = thread();
    const d = dusk(t3, how);
    t3.ends('ask-1', TWO, 1);
    t3.messages.push({ ...said('words-1', 'user', text, 5), runId: 'run-2' });
    t3.runs.push({ id: 'run-2', status: 'running', startedAt: at(5), completedAt: null, userMessageId: 'words-1' });
    t3.lists();
    return { t3, d };
  };

  it('are waited for, and read once they are here', async () => {
    const { t3, d } = typed('take blue');
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    t3.shows();
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    d.says({ 2: 'take blue' });
    await soon(() => expect(d.list()).toEqual([['ask-1', [1]]]));
    expect(d.asked).toHaveLength(1);
  });

  it('close it as before when they never come, or when no plan reads them', async () => {
    const { d } = typed('take blue');
    d.machines.check();
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    d.machines.check();
    expect(d.list()).toEqual([]);
    expect(d.ask('ask-1')).toBe('answered_in_t3');

    const { t3, d: without } = typed('take blue', { withPlan: false });
    expect(without.list()).toEqual([['ask-1', [1, 2]]]);
    t3.shows();
    expect(without.list()).toEqual([]);
    expect(without.ask('ask-1')).toBe('answered_in_t3');
  });
});

describe('What the word rules decide meanwhile', () => {
  it('closes the only item of an ask at once, and it is open again only when the plan is sure that nothing was settled', async () => {
    for (const text of [ASKS(ONE), PLAIN]) {
      const { t3, d } = waiting(text);
      expect(d.list()).toHaveLength(1);
      t3.queues('words-1', 'I look at it tonight', 5, 'run-3');
      expect(d.list()).toEqual([]);
      d.says({});
      await soon(() => expect(d.list()).toHaveLength(1));
      expect(d.ask('ask-1')).toBe('open');
      // Also while the agent works on those words.
      t3.ends('note', 'The build is through.', 15);
      t3.run({ id: 'run-3', status: 'running', startedAt: at(16) });
      t3.lists();
      await settled();
      expect(d.list()).toHaveLength(1);
      // Nothing tells what is meant, so it is as it was without a plan.
      t3.queues('words-2', 'hm', 17, 'run-4');
      expect(d.list()).toEqual([]);
      d.says({}, { rest: 'unsure' });
      await settled();
      expect(d.list()).toEqual([]);
    }
  });

  it('closes several items once the plan takes too long, and what it says then still counts', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'), { waitMs: 40 });
    t3.queues('words-1', 'take blue', 5, 'run-3');
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    await soon(() => expect(d.list()).toEqual([]));
    expect(d.ask('ask-1')).toBe('answered_in_t3');
    d.says({ 2: 'take blue' });
    await soon(() => expect(d.list()).toEqual([['ask-1', [1]]]));
  });

  it('closes all of it when no plan can read the words, as before', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.queues('words-1', 'take blue', 5, 'run-3');
    d.asked[0].answer(null);
    await soon(() => expect(d.list()).toEqual([]));
    expect(d.ask('ask-1')).toBe('answered_in_t3');
    const without = waiting(ASKS('Accept A, B and C', 'Pick a colour'), { withPlan: false });
    without.t3.queues('words-1', 'take blue', 5, 'run-3');
    expect(without.d.list()).toEqual([]);
    // One that is taken out of the queue answers nothing, also without a plan.
    without.t3.run({ id: 'run-3', status: 'cancelled', completedAt: at(6) });
    await soon(() => expect(without.d.list()).toEqual([['ask-1', [1, 2]]]));
  });

  it('ends a failed run, whatever the person writes, and no plan is asked about that', async () => {
    const t3 = thread();
    const d = dusk(t3);
    t3.run({ id: 'run-1', status: 'failed', completedAt: at(1) });
    t3.lists();
    t3.shows();
    expect(d.store.listCards('open').map(({ kind }) => kind)).toEqual(['failed_run']);
    t3.says({ ...said('words-1', 'user', 'what happened?', 5), runId: 'run-2' });
    t3.run({ id: 'run-2', status: 'running', startedAt: at(5), userMessageId: 'words-1' });
    t3.lists();
    await settled();
    expect(d.store.listCards('open')).toEqual([]);
    expect(d.asked).toEqual([]);
  });
});

describe('What is never taken for the person\'s answer', () => {
  it('is a message of another agent', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.queues('other', 'accept on all, and take blue', 5, 'run-3', { createdBy: 'agent', senderThreadId: 'elsewhere' });
    t3.run({ id: 'run-3', status: 'running', startedAt: at(6) });
    await settled();
    expect(d.asked).toEqual([]);
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
  });

  it.each([true, false])('is their yes for the ask before that went out while the agent was writing this one (a plan can read: %s)', async (withPlan) => {
    for (const how of ['open', 'closed by hand']) {
      const { t3, d } = waiting(ASKS(ONE), { withPlan });
      if (how === 'closed by hand') d.move(d.card('ask-1')!.id, 'done');
      t3.queues(answerTo('ask-1', 'yes'), 'Yes', 5, 'run-3');
      t3.says({ ...said('ask-2', 'assistant', ASKS('Publish the page now?'), 4), updatedAt: at(8), runId: 'run-2' });
      t3.run({ id: 'run-2', status: 'completed', completedAt: at(8) });
      t3.run({ id: 'run-3', status: 'running', startedAt: at(9) });
      t3.lists();
      t3.shows();
      await settled();
      expect([how, d.list()]).toEqual([how, [['ask-2', [1]]]]);
      t3.ends('done', 'All set.\n\nDONE\nNeeds operator: none\nDefault: none', 10, 'run-3');
      await settled();
      expect([how, d.ask('ask-2')]).toEqual([how, 'open']);
    }
  });

  it('is what they took back with Undo, until they write again', async () => {
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'));
    t3.queues('words-1', 'accept on all, and take blue', 5, 'run-3');
    d.says({ 1: 'accept on all', 2: 'take blue' });
    await soon(() => expect(d.list()).toEqual([]));
    d.move(d.card('ask-1')!.id, 'open');
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    t3.lists();
    t3.shows();
    await settled();
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    expect(d.asked).toHaveLength(1);
  });

  it('brings no card back that the person closed by hand', async () => {
    const { t3, d } = waiting(ASKS(ONE));
    d.move(d.card('ask-1')!.id, 'done');
    t3.queues('words-1', 'not yet', 5, 'run-3');
    await settled();
    t3.run({ id: 'run-3', status: 'cancelled', completedAt: at(6) });
    t3.lists();
    await settled();
    expect(d.list()).toEqual([]);
    expect(d.asked).toEqual([]);
  });
});

describe('A start of Dusk in between', () => {
  it('closes nothing that the words had left open, before they are read again', async () => {
    const store = new Store(':memory:');
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'), { store });
    t3.queues('words-1', 'what does B cost?', 5, 'run-3');
    d.says({});
    await soon(() => expect(d.news).toHaveLength(1));
    await settled();
    d.stop();
    const again = dusk(t3, { store, isRead: false });
    expect(again.list()).toEqual([['ask-1', [1, 2]]]);
    t3.shows();
    expect(again.list()).toEqual([['ask-1', [1, 2]]]);
    expect(again.asked).toEqual([]);
  });

  it('has the plan read once more what it was reading', async () => {
    const store = new Store(':memory:');
    const { t3, d } = waiting(ASKS('Accept A, B and C', 'Pick a colour'), { store });
    t3.queues('words-1', 'take blue', 5, 'run-3');
    d.stop();
    const again = dusk(t3, { store, isRead: false });
    expect(again.list()).toEqual([['ask-1', [1, 2]]]);
    t3.shows();
    expect(again.asked).toHaveLength(1);
    again.says({ 2: 'take blue' });
    await soon(() => expect(again.list()).toEqual([['ask-1', [1]]]));
    // Nothing goes round in circles once that is written down.
    await settled();
    const { length } = again.news;
    await settled();
    expect(again.news).toHaveLength(length);
  });
});

describe('Lines with the numbers of the items', () => {
  const POINTS = ['Who checks the new shop?', 'Pick the colour of the door', 'Merge the branch?', 'Choose a size for the sign', 'Keep the old page?'];
  const LINES = '1. Dana Reyes\n2. green\n3. yes\n4. the large one\n5. no';
  const NEXT = ASKS('Approve the new price list?', ...POINTS);
  /** The person answers all five while the agent works. It ends that run with five of its six points answered, and reads the lines after that. */
  const asksOnceMore = (t3: Thread) => {
    t3.queues('lines', LINES, 20, 'run-3');
    t3.ends('ask-2', NEXT, 27);
    t3.run({ id: 'run-3', status: 'running', startedAt: at(28) });
    // T3 lists a message where its run began.
    t3.messages.push(...t3.messages.splice(t3.messages.findIndex(({ id }) => id === 'lines'), 1));
    t3.lists();
    t3.shows();
  };
  const onlyNewIsOpen = (d: ReturnType<typeof dusk>) => {
    expect(d.list()).toEqual([['ask-2', [1]]]);
    expect(folded(d.card('ask-2')!)).toMatchObject({ 1: { text: 'Dana Reyes' }, 2: { text: 'green' }, 3: { text: 'yes' }, 4: { text: 'the large one' }, 5: { text: 'no' } });
    expect(d.card('ask-1')?.status ?? 'done').toBe('done');
    expect(d.asked).toEqual([]);
  };

  it('answer the ask they were written for, and of the next one only what is new stays open', async () => {
    const { t3, d } = waiting(ASKS(...POINTS));
    t3.queues('lines', LINES, 20, 'run-3');
    expect(d.list()).toEqual([]);
    expect(d.card('ask-1')).toMatchObject({ status: 'done' });
    t3.ends('ask-2', NEXT, 27);
    onlyNewIsOpen(d);
    t3.run({ id: 'run-3', status: 'running', startedAt: at(28) });
    t3.messages.push(...t3.messages.splice(t3.messages.findIndex(({ id }) => id === 'lines'), 1));
    t3.lists();
    t3.shows();
    await settled();
    onlyNewIsOpen(d);
    expect(d.alerts).toEqual(['ask-1', 'ask-2']);
  });

  it.each(['the machine was away', 'Dusk was not running'])('say the same when %s meanwhile', async (what) => {
    const store = new Store(':memory:');
    const { t3, d } = waiting(ASKS(...POINTS), { store });
    if (what === 'Dusk was not running') d.stop();
    t3.away(() => asksOnceMore(t3));
    const now = d.answers && what === 'Dusk was not running' ? dusk(t3, { store, since: at(60) }) : d;
    if (now === d) {
      d.hears(t3.snapshot());
      t3.shows();
    }
    await settled();
    onlyNewIsOpen(now);
  });

  it.each(['with', 'without'])('are read after an update too, %s the card that the version before it left', async (how) => {
    const store = new Store(':memory:');
    const t3 = thread();
    const before = how === 'with' ? dusk(t3, { store, since: null }) : null;
    t3.ends('ask-1', ASKS(...POINTS), 11);
    t3.begins('run-2', 13);
    asksOnceMore(t3);
    if (before) expect(before.list()).toEqual([['ask-2', [1, 2, 3, 4, 5, 6]]]);
    before?.stop();
    const d = dusk(t3, { store, since: at(60) });
    await settled();
    onlyNewIsOpen(d);
  });
});

/** The same below a word that says that the agent does not wait for it. */
const PASSING = (state: string, ...asks: string[]) => ASKS(...asks).replace('NEEDS YOU', state);

describe('What the agent asks in passing, while it goes on or once it is done', () => {
  const [COLOUR, SIZE] = ['Pick the colour of the door', 'Choose a size for the sign'];
  /** The agent has stopped for these, and its next run ends with a report that asks for two more. */
  const besideReport = (asks: string[], how: Parameters<typeof dusk>[1] = {}) => {
    const { t3, d } = waiting(ASKS(...asks), how);
    t3.ends('report', PASSING('RUNNING', COLOUR, SIZE), 15);
    return { t3, d };
  };
  /** The person writes, and that starts a run. */
  const writes = (t3: Thread, text: string, minute = 20) => {
    t3.says({ ...said(`words-${minute}`, 'user', text, minute), runId: `run-${minute}` });
    t3.run({ id: `run-${minute}`, status: 'running', startedAt: at(minute), userMessageId: `words-${minute}` });
    t3.lists();
  };

  it.each(['RUNNING', 'DONE'])('under %s is settled by the words, also when the agent asks it once more before it had them', async (state) => {
    const { t3, d } = waiting(PASSING(state, ...FIVE));
    t3.queues('words-1', 'accept on all', 5, 'run-3');
    expect(d.asked.map(({ question }) => [question.words, question.items.length])).toEqual([['accept on all', 5]]);
    d.says({ 1: 'accept on all' });
    await soon(() => expect(d.list()).toEqual([['ask-1', [2, 3, 4, 5]]]));
    const { id } = d.card('ask-1')!;

    t3.ends('ask-2', PASSING(state, ...FIVE), 15);
    expect([d.list(), d.card('ask-2')?.id]).toEqual([[['ask-2', [2, 3, 4, 5]]], id]);
    t3.run({ id: 'run-3', status: 'running', startedAt: at(16) });
    t3.ends('ask-3', PASSING(state, ...FIVE.slice(1)), 24);
    expect([d.list(), d.card('ask-3')?.id]).toEqual([[['ask-3', [1, 2, 3, 4]]], id]);
    expect(d.asked).toHaveLength(1);
  });

  it.each([true, false])('gets the lines with its numbers, and the question that the agent stopped for waits (a plan can read: %s)', async (withPlan) => {
    const { t3, d } = besideReport(['Merge the branch?', 'Say who checks it', 'Keep the old page?'], { withPlan });
    expect(d.list().sort()).toEqual([['ask-1', [1, 2, 3]], ['report', [1, 2]]]);
    writes(t3, '1. green\n2. the large one');
    await settled();
    expect(d.list()).toEqual([['ask-1', [1, 2, 3]]]);
    expect(d.card('report')).toMatchObject({ status: 'done' });
    // Lines with a number that it lacks are for the question, although the report came later.
    writes(t3, '1. yes\n2. Dana Reyes\n3. no', 30);
    await settled();
    expect(d.list()).toEqual([]);
    expect(d.asked).toEqual([]);
  });

  it('gets no bare yes beside a question that the agent stopped for, and a plan hears of that question', async () => {
    const { t3, d } = besideReport([ONE]);
    writes(t3, 'yes');
    await soon(() => expect(d.asked.length).toBeGreaterThan(0));
    for (const { question, answer } of d.asked) {
      if (question.items.length === 2) expect(question.later.join()).toContain(ONE);
      answer({ asksBack: false, items: question.items.map(({ number, ask }) => ({ number, settled: ask === ONE ? 'yes' as const : 'unsure' as const, words: ask === ONE ? 'yes' : '' })) });
    }
    await settled();
    expect(d.list()).toEqual([['report', [1, 2]]]);

    const without = besideReport([ONE], { withPlan: false });
    writes(without.t3, 'yes');
    await settled();
    expect(without.d.list()).toEqual([['report', [1, 2]]]);
  });

  it('is settled by words that are about it, and the question waits', async () => {
    const { t3, d } = besideReport([ONE, 'Say who checks it']);
    writes(t3, 'The door is green and the sign is the large one.');
    await soon(() => expect(d.asked.length).toBeGreaterThan(0));
    // One after the other, whichever comes first.
    for (let at = 0; at < 2; at += 1) {
      await soon(() => expect(d.asked.length).toBeGreaterThan(at));
      const { question, answer } = d.asked[at];
      const mine = question.items.some(({ ask }) => ask === COLOUR);
      answer({ asksBack: false, items: question.items.map(({ number }) => ({ number, settled: mine ? 'yes' as const : 'no' as const, words: mine ? 'The door is green and the sign is the large one' : '' })) });
    }
    await soon(() => expect(d.list()).toEqual([['ask-1', [1, 2]]]));
    expect(d.card('report')).toMatchObject({ status: 'done' });
  });
});

describe('An ask with a message to somebody among its items', () => {
  const [EMAIL, COLOUR] = ['Send the email to the client', 'Pick a colour'];
  /** The agent asks for both, and waits. `sends` is what comes into its thread then. */
  const asking = (how: Parameters<typeof dusk>[1] = {}) => {
    const t3 = thread();
    const d = dusk(t3, how);
    t3.ends('ask-1', ASKS(EMAIL, COLOUR), 1);
    expect(d.card('ask-1')).toMatchObject({ kind: 'outbound_draft', status: 'open' });
    const sends = async (text: string, minute: number, id = `typed-${minute}`) => {
      t3.says({ ...said(id, 'user', text, minute), runId: `run-${minute}` });
      t3.run({ id: `run-${minute}`, status: 'running', startedAt: at(minute), userMessageId: id });
      t3.lists();
      await settled();
    };
    return { d, sends };
  };

  it.each([true, false])('is answered one by one with their numbers, on a card of another computer or in T3 (a plan can read: %s)', async (withPlan) => {
    const { d, sends } = asking({ withPlan });
    await sends(`[Re: ${EMAIL}]\n\n1. Done.`, 5, answerTo('ask-1'));
    expect([d.list(), d.ask('ask-1')]).toEqual([[['ask-1', [2]]], 'open']);
    await sends('2. The blue one', 6);
    expect([d.list(), d.card('ask-1')?.status]).toEqual([[], 'done']);
    expect(d.asked).toEqual([]);
  });

  it('has a plan read any other words, and only what they answer closes', async () => {
    const { d, sends } = asking();
    await sends('take the blue one', 5);
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    d.says({ 2: 'take the blue one' });
    await soon(() => expect(d.list()).toEqual([['ask-1', [1]]]));
    expect(d.ask('ask-1')).toBe('open');
  });
});

describe('An ask that the person moves to another day', () => {
  const POINTS = original;
  /** The day so many days after the thread began, as T3 and a card write it, and as a person does. */
  const day = (ahead: number) => new Date(Date.parse(at(0)) + ahead * 86_400_000).toISOString().slice(0, 10);
  /** The next Tuesday that is not tomorrow. */
  const TUESDAY = [2, 3, 4, 5, 6, 7, 8].map(day).find((date) => new Date(date).getUTCDay() === 2)!;
  const inWords = (date: string) => `${Number(date.slice(8))} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[Number(date.slice(5, 7)) - 1]}`;
  /** As a card sends it: Defer on the first point, and the lines that the person typed. */
  const MOVES = `[Re: ${POINTS[0]}]\n\n1. Defer for now. Do not act on this yet.\n\n1. Move to Tuesday next week.\n2. Move to Tuesday next week.\n3. Move to ${inWords(day(9))}.`;
  const DONE = 'All three are moved.\n\nDONE\nNeeds operator: nothing until Tuesday\nDefault: none';
  /** The agent waits. Their message starts a run, and that ends with a DONE two minutes later. */
  const moves = (t3: Thread, id = answerTo('ask-1')) => {
    t3.says({ ...said(id, 'user', MOVES, 20), runId: 'run-2' });
    t3.run({ id: 'run-2', status: 'running', startedAt: at(20), userMessageId: id });
    t3.lists();
    t3.ends('done', DONE, 22, 'run-2');
  };
  const asking = (how: Parameters<typeof dusk>[1] = {}) => {
    const t3 = thread();
    const d = dusk(t3, how);
    t3.ends('ask-1', ASKS(...POINTS), 11);
    return { t3, d };
  };
  /** The plan has read the lines: two points wait for the Tuesday, and the third one a little longer. */
  const reads = async (d: ReturnType<typeof dusk>) => {
    await soon(() => expect(d.asked).toHaveLength(1));
    const until = (number: number, words: string, date: string) => ({ number, settled: 'moved' as const, words, day: date, time: '' });
    d.asked[0].answer({ asksBack: false, items: [until(1, 'Move to Tuesday next week', TUESDAY), until(2, 'Move to Tuesday next week', TUESDAY),
      until(3, `Move to ${inWords(day(9))}`, day(9))] });
  };
  const days = (d: ReturnType<typeof dusk>) => {
    const { moved } = (d.card('ask-1')?.metadata.answeredDecisions ?? {}) as { moved?: Record<string, { day: string }> };
    return Object.entries(moved ?? {}).map(([index, by]) => [Number(index) + 1, by.day]);
  };
  const MOVED = [[1, TUESDAY], [2, TUESDAY], [3, day(9)]];
  /** The card is on the list with all its points, and nothing has closed it. */
  const stays = (d: ReturnType<typeof dusk>) => {
    expect([d.list(), d.ask('ask-1')]).toEqual([[['ask-1', [1, 2, 3]]], 'open']);
    expect(closedBy(d.card('ask-1'))).toBeUndefined();
  };
  /** It is under its new days, whatever comes from T3 once more. */
  const isMoved = async (d: ReturnType<typeof dusk>, t3: Thread) => {
    await soon(() => expect(days(d)).toEqual(MOVED));
    stays(d);
    t3.lists();
    t3.shows();
    await settled();
    stays(d);
    expect(days(d)).toEqual(MOVED);
    expect(d.asked).toHaveLength(1);
  };

  it('stays under its new days, also after the DONE', async () => {
    const { t3, d } = asking();
    moves(t3);
    stays(d);
    await reads(d);
    await isMoved(d, t3);
    expect(d.alerts).toEqual(['ask-1']);
  });

  it('stays when the plan takes longer than the DONE', async () => {
    const { t3, d } = asking({ waitMs: 40 });
    moves(t3);
    await new Promise((resolve) => setTimeout(resolve, 150));
    stays(d);
    await reads(d);
    await isMoved(d, t3);
  });

  it('comes back when the rules on words had closed it before the plan was done', async () => {
    const { t3, d } = asking({ waitMs: 40 });
    t3.says({ ...said('typed', 'user', 'All of that on Tuesday next week, please.', 20), runId: 'run-2' });
    t3.run({ id: 'run-2', status: 'running', startedAt: at(20), userMessageId: 'typed' });
    t3.lists();
    await soon(() => expect([d.list(), d.ask('ask-1')]).toEqual([[], 'answered_in_t3']));
    t3.ends('done', DONE, 22, 'run-2');
    d.asked[0].answer({ asksBack: false, items: [1, 2, 3].map((number) => ({ number, settled: 'moved' as const, words: 'on Tuesday next week', day: TUESDAY, time: '' })) });
    await soon(() => expect(days(d)).toEqual([1, 2, 3].map((number) => [number, TUESDAY])));
    stays(d);
    expect(d.alerts).toEqual(['ask-1']);
  });

  it('stays when no plan can read it, with the one day that needs no plan', async () => {
    const { t3, d } = asking({ withPlan: false });
    moves(t3);
    await settled();
    stays(d);
    expect([days(d), d.asked]).toEqual([[[3, day(9)]], []]);
    t3.shows();
    stays(d);
  });

  it.each(['the machine was away', 'Dusk was not running'])('stays when %s meanwhile', async (what) => {
    const store = new Store(':memory:');
    const { t3, d } = asking({ store });
    if (what === 'Dusk was not running') d.stop();
    t3.away(() => moves(t3));
    const now = what === 'Dusk was not running' ? dusk(t3, { store, since: at(60) }) : d;
    if (now === d) {
      d.hears(t3.snapshot());
      t3.shows();
    }
    await reads(now);
    await isMoved(now, t3);
  });

  it('gets its days after an update, when the version before it had sent the words', async () => {
    const store = new Store(':memory:');
    const t3 = thread();
    const before = dusk(t3, { store, since: null });
    t3.ends('ask-1', ASKS(...POINTS), 11);
    store.recordDispatchedReply('@studio/shop', before.card('ask-1')!.id, 'hash', at(20), 'lines', 'ask-1');
    store.replyLeavesOpen('@studio/shop', 'lines', 'ask-1');
    moves(t3, 'lines');
    stays(before);
    before.stop();
    const d = dusk(t3, { store, since: at(60) });
    await reads(d);
    await isMoved(d, t3);
  });

  it('is found by a Dusk that first sees the thread after the DONE', async () => {
    const t3 = thread();
    t3.ends('ask-1', ASKS(...POINTS), 11);
    moves(t3);
    const d = dusk(t3, { since: at(60) });
    await reads(d);
    await isMoved(d, t3);
  });

  it('leaves room for what the agent asks next, and goes once that is the same', async () => {
    const { t3, d } = asking();
    moves(t3);
    await reads(d);
    await isMoved(d, t3);
    t3.begins('run-3', 30);
    t3.ends('ask-2', PLAIN, 31);
    expect(d.list().sort()).toEqual([['ask-1', [1, 2, 3]], ['ask-2', [1]]]);
    t3.begins('run-4', 40);
    t3.ends('ask-3', ASKS('Pick a colour'), 41);
    expect(d.list().map(([id]) => id)).toEqual(expect.arrayContaining(['ask-1', 'ask-3']));
    t3.begins('run-5', 50);
    t3.ends('ask-4', ASKS('Pick a size', ...POINTS), 51);
    expect(d.list().map(([id]) => id)).toEqual(['ask-4']);
  });

  it.each(['RUNNING', 'DONE'])('stays there under its days when the agent asks something else and then the same under %s', async (state) => {
    const { t3, d } = asking();
    moves(t3);
    await reads(d);
    await isMoved(d, t3);
    t3.begins('run-3', 30);
    t3.ends('ask-2', PASSING(state, 'Pick a colour'), 31);
    expect([d.list().sort(), days(d)]).toEqual([[['ask-1', [1, 2, 3]], ['ask-2', [1]]], MOVED]);
    t3.begins('run-4', 40);
    t3.ends('ask-3', PASSING(state, ...POINTS), 41);
    await isMoved(d, t3);
  });

  it.each(['RUNNING', 'DONE'])('stays there when the agent asked it under %s, whatever it asks next', async (state) => {
    for (const next of ['NEEDS YOU', 'RUNNING', 'DONE']) {
      const t3 = thread();
      const d = dusk(t3);
      t3.ends('ask-1', PASSING(state, ...POINTS), 11);
      moves(t3);
      await reads(d);
      await isMoved(d, t3);
      // Another question, although it is about a lease too.
      const other = 'Cancel the lease of the old shop?';
      t3.begins('run-3', 30);
      t3.ends('ask-2', PASSING(next, other), 31);
      expect([d.list().sort(), days(d)]).toEqual([[['ask-1', [1, 2, 3]], ['ask-2', [1]]], MOVED]);
      // Each report names what is open. An agent that stops for all of it asks it anew.
      t3.begins('run-4', 40);
      t3.ends('ask-3', PASSING(next, other, ...POINTS), 41);
      expect(d.list().sort()).toEqual(next === 'NEEDS YOU' ? [['ask-3', [1, 2, 3, 4]]] : [['ask-1', [1, 2, 3]], ['ask-3', [1]]]);
      expect(days(d)).toEqual(MOVED);
    }
  });

  it.each([true, false])('is not answered by lines for a newer ask that Dusk sees together with them (a plan can read: %s)', async (withPlan) => {
    const { t3, d } = asking({ withPlan });
    moves(t3);
    if (withPlan) await reads(d);
    await settled();
    const [moved, asked] = [days(d), d.asked.length];
    t3.away(() => {
      t3.begins('run-3', 30);
      t3.ends('ask-3', ASKS('Pick a colour', 'Pick a day'), 31);
      t3.says({ ...said('lines-2', 'user', '1. the blue one\n2. Friday is fine', 35), runId: 'run-4' });
      t3.run({ id: 'run-4', status: 'running', startedAt: at(35), userMessageId: 'lines-2' });
    });
    d.hears(t3.snapshot());
    t3.shows();
    await settled();
    expect([d.list(), days(d)]).toEqual([[['ask-1', [1, 2, 3]]], moved]);
    // A plan that reads them for the older ask too hears what the newer one asked.
    for (const { question, answer } of d.asked.slice(asked)) {
      if (question.items.length === 3) expect(question.later.join()).toContain('Pick a colour');
      answer(null);
    }
    await settled();
    expect([d.list(), days(d)]).toEqual([[['ask-1', [1, 2, 3]]], moved]);
  });

  /** The person moved something of the first ask, so it stands next to `newer`. Then `sends` is what comes from the cards of another Dusk. */
  const beside = async (newer: string[], how: Parameters<typeof dusk>[1] = {}) => {
    const { t3, d } = asking(how);
    moves(t3);
    if (how.withPlan !== false) await reads(d);
    t3.begins('run-3', 30);
    t3.ends('ask-3', ASKS(...newer), 31);
    await settled();
    expect(d.list().sort()).toEqual([['ask-1', [1, 2, 3]], ['ask-3', newer.map((_, i) => i + 1)]]);
    const sends = async (id: string, text: string, minute: number) => {
      t3.says({ ...said(id, 'user', text, minute), runId: `run-${minute}` });
      t3.run({ id: `run-${minute}`, status: 'running', startedAt: at(minute), userMessageId: id });
      t3.lists();
      await settled();
    };
    return { t3, d, sends };
  };

  it('opens and rings again after the agent reads the reply, even if the person closed the card', async () => {
    const { t3, d } = asking({ withPlan: false });
    t3.begins('run-2', 15);
    t3.queues('typed', queuedReply, 20, 'run-3');
    await soon(() => expect(days(d)).toEqual([[2, movedTo]]));
    d.move(d.card('ask-1')!.id, 'done');
    const was = d.alerts.length;
    t3.ends('done', 'Done.', 21, 'run-2');
    t3.run({ id: 'run-3', status: 'running', startedAt: at(22) });
    t3.lists();
    t3.ends('ask-3', ASKS(...POINTS), 23);
    expect(d.list()).toEqual([['ask-3', [1, 2, 3]]]);
    expect(days(d)).toEqual([]);
    expect(d.alerts.slice(was)).toEqual(['ask-3']);
  });

  it('keeps the moved item beside a newer question when the thread returns to the list', async () => {
    const { d, t3 } = await beside([POINTS[0], POINTS[1]], { withPlan: false });
    const before = [d.list().sort(), days(d)];
    d.hears({ type: 'snapshot', threads: [] });
    expect(d.list()).toEqual([]);
    d.hears(t3.snapshot());
    t3.shows();
    expect([d.list().sort(), days(d)]).toEqual(before);
  });

  it.each(['steps', 'together', 'restart'])('keeps the open list when a repeat also asks for a closed list, %s', async (when) => {
    const store = new Store(':memory:');
    const { t3, d } = asking({ withPlan: false, store });
    t3.begins('run-2', 15);
    t3.queues('typed', queuedReply, 20, 'run-3');
    await soon(() => expect(days(d)).toEqual([[2, movedTo]]));
    const other = ['Pick a colour', 'Pick a size'];
    t3.ends('ask-b', ASKS(...other), 21);
    t3.begins('run-4', 22);
    t3.queues(answerTo('ask-b'), `1. Move to ${movedTo}.`, 23, 'run-5');
    await soon(() => expect(d.card('ask-b')?.items[0].needed?.day).toBe(movedTo));
    d.move(d.card('ask-b')!.id, 'done');
    const was = d.alerts.length;
    if (when === 'restart') d.stop();
    const go = () => t3.ends('ask-2', ASKS(...POINTS, ...other), 24);
    if (when === 'steps') go();
    else t3.away(go);
    const now = when === 'restart' ? dusk(t3, { withPlan: false, store }) : d;
    if (when === 'together') { t3.lists(); t3.shows(); }
    expect(now.list()).toEqual([['ask-2', [2, 3, 4, 5]]]);
    expect(now.card('ask-2')!.items[1].needed?.day).toBe(movedTo);
    expect(now.alerts.slice(now === d ? was : 0)).toEqual(['ask-2']);
  });

  /** T3 on this computer, with or without its history reader. */
  async function onThisComputer(talk: Thread, first: string, dbPath = database(), readers: Parameters<typeof server>[4] = {}) {
    const t3 = await anotherMachine('studio');
    const history = ownHistory();
    let write = 0;
    const hold = () => {
      const [row] = talk.snapshot().threads;
      t3.hold(row, [...talk.messages]);
      t3.state.runs.set(talk.id, talk.runs.map((run) => ({ ...run })));
      history.hold(row, talk.messages, talk.runs);
      history.stores(++write * 5000);
      return row;
    };
    hold();
    if (first === 'history returns') history.breaks();
    const config = first === 'link alone' ? { t3EnvironmentId: 'studio' } : history.config;
    const d = await server(t3, dbPath, config, undefined, readers);
    const heard = vi.spyOn(EnvironmentAggregator.prototype, 'update');
    await d.sync.syncNow(true);
    await d.environments.checkLocal();
    await d.shows('New shop');
    const both = async (messageId?: string) => {
      const row = hold();
      const send = async () => {
        const update = t3.updated(row);
        t3.send(update);
        await soon(() => expect(heard).toHaveBeenCalledWith('studio', expect.objectContaining({
          type: 'thread.updated', sequence: update.sequence,
        })));
        if (messageId) await soon(() => expect(heard.mock.calls.some(([, event]) =>
          event.type === 'projection' && event.projection.messages.some((m) => m.id === messageId))).toBe(true));
      };
      if (first === 'local first') await d.sync.syncNow(true);
      await send();
      if (first !== 'local first') await d.sync.syncNow(true);
    };
    const cards = () => d.store.listCards('open').filter((one) => one.threadTitle === 'New shop');
    return { t3, history, d, both, cards };
  }

  const monday = [1, 2, 3, 4, 5, 6, 7].map(day).find((date) => new Date(date).getUTCDay() === 1)!;
  const plain = 'Should I remove the redirect?';
  const orders = ['link alone', 'local first', 'link first'];

  async function beforeReport(first: string, initial: 'list' | 'ordinary' | 'report') {
    const list = initial === 'list';
    const talk = thread();
    talk.ends('ask-1', list ? ASKS(...POINTS) : initial === 'ordinary' ? plain : 'The page is ready.', 1);
    const dbPath = database();
    const seed = new Store(dbPath);
    for (const key of ['done_rule_from', 'answers_read_since', 'agent_turns_quiet_before', 'plain_questions_quiet_before', 'discovery_start']) {
      seed.setMeta(key, at(0));
    }
    seed.close();
    const reads = plan();
    const { d, both, cards } = await onThisComputer(talk, first, dbPath, list ? {} : { readAnswer: reads.readAnswer });
    const start = (id: string, minute: number) => {
      talk.says({ ...said(id, 'user', 'Check the page too.', minute), createdBy: 'agent', senderThreadId: 'lead', runId: id });
      talk.run({ id, startedAt: at(minute), userMessageId: id });
    };
    // The thread can appear before the link delivers its first question and alert.
    if (initial !== 'report') await soon(() => expect(d.alerts).toEqual([cards()[0]?.id]));
    if (list) {
      start('repeat', 4);
      talk.queues(answerTo('ask-1'), queuedReply, 5, 'reply');
      await both();
      await soon(() => expect(cards()[0]?.items[1].needed?.day).toBe(movedTo));
      talk.ends('ask-2', ASKS(...[...POINTS].reverse()), 7);
      await both();
      talk.run({ id: 'reply', status: 'running', startedAt: at(8) });
      talk.ends('on', 'I noted the day.', 9);
      await both();
      await soon(() => expect(cards()[0]?.askMessageId).toBe('ask-2'));
    }
    const moveToMonday = async (ask: string, minute: number) => {
      const id = answerTo(ask);
      talk.says({ ...said(id, 'user', 'Wait until Monday.', minute), runId: 'reply' });
      talk.run({ id: 'reply', userMessageId: id, startedAt: at(minute) });
      talk.ends('on', 'I noted the day.', minute + 1);
      await both();
      await soon(() => expect(reads.asked).toHaveLength(1));
      reads.says({}, { moved: { 1: { words: 'Wait until Monday', day: monday } } });
      await soon(() => expect(cards()[0]?.items[0].needed?.day).toBe(monday));
    };
    return { d, talk, both, cards, moveToMonday, start };
  }

  function filePlainAtOnce() {
    // The history reader never files a plain question. Let the link file it straight away.
    const { askWaitMs } = READER_BOUNDS;
    Object.assign(READER_BOUNDS, { askWaitMs: 0 });
    cleanup.push(() => { Object.assign(READER_BOUNDS, { askWaitMs }); });
  }

  async function withReport(first: string, list: boolean) {
    const { d, talk, both, cards, moveToMonday, start } = await beforeReport(first, list ? 'list' : 'report');
    filePlainAtOnce();
    start('report', 10);
    talk.ends('plain', plain, 11);
    await both();
    await soon(() => expect(cards().some((card) => card.askMessageId === 'plain')).toBe(true));
    expect(new EnvironmentAskStore(d.store.db).get('@studio/shop/plain')?.content.agentTurn).toBe(true);
    return { d, talk, both, cards, moveToMonday };
  }

  it.each(orders.flatMap((first) => [false, true].map((another) => ({ first, another }))))(
    'keeps Monday after a Still open reminder, $first, later question: $another', async ({ first, another }) => {
      filePlainAtOnce();
      const { d, talk, both, cards, moveToMonday, start } = await beforeReport(first, 'ordinary');
      await soon(() => expect(cards()[0]?.askMessageId).toBe('ask-1'));
      const [card] = cards();
      await moveToMonday('ask-1', 3);
      start('report', 6);
      talk.ends('reminder', 'Still open: ' + plain, 7);
      await both();
      await soon(() => expect(d.asks()['shop/reminder']).toBe('repeated_question'));
      expect(cards().map((one) => one.id)).toEqual([card.id]);
      expect(d.alerts).toEqual([card.id]);
      if (another) {
        talk.says({ ...said('check', 'user', 'Check the lights.', 8), scheduledTaskId: 'lights', runId: 'next' });
        talk.run({ id: 'next', startedAt: at(8), userMessageId: 'check' });
        talk.ends('lamp', 'Which lamp do you want?', 9);
        await both();
        await soon(() => expect(cards().some((one) => one.askMessageId === 'lamp')).toBe(true));
      }
      await both();
      expect(cards().map((one) => one.askMessageId).sort()).toEqual(another ? ['ask-1', 'lamp'] : ['ask-1']);
      expect(d.store.getCardById(card.id)?.items[0].needed?.day).toBe(monday);
      expect(d.alerts).toHaveLength(another ? 2 : 1);
    });

  it.each(orders)('keeps the moved list and its answers after a Still open reminder, %s', async (first) => {
    const { d, talk, both, cards, start } = await beforeReport(first, 'list');
    const [card] = cards();
    const second = [...POINTS].reverse();
    filePlainAtOnce();
    start('report', 10);
    talk.ends('reminder', 'Still open:\n' + second.map((item, i) => `${i + 1}. ${item}`).join('\n'), 11);
    await both('reminder');
    await both();
    expect(cards().map((one) => one.id)).toEqual([card.id]);
    const [list] = cards();
    expect(list.items.map((item) => item.ask)).toEqual(second);
    expect(list.items[1].needed?.day).toBe(movedTo);
    expect(extractDecisionProgress(list).items[2]?.text).toBe('Done.');
    expect(d.alerts).toHaveLength(1);
  });

  it.each(orders)('keeps the repeated list beside a question from another agent’s turn, %s', async (first) => {
    const { d, both, cards } = await withReport(first, true);
    await both();
    expect(cards().map((card) => card.askMessageId).sort()).toEqual(['ask-2', 'plain']);
    const list = cards().find((card) => card.askMessageId === 'ask-2')!;
    expect(list.items.map((item) => item.ask)).toEqual([...POINTS].reverse());
    expect(list.items[1].needed?.day).toBe(movedTo);
    expect(extractDecisionProgress(list).items[2]?.text).toBe('Done.');
    expect(d.alerts).toHaveLength(2);
  });

  it.each([...orders.map((first) => ({ first, how: 'Wait until Monday.' })), { first: 'link alone', how: 'Later' }])(
    'keeps a question from another agent’s turn moved when RUNNING repeats it, $how, $first', async ({ first, how }) => {
      const { d, talk, both, cards, moveToMonday } = await withReport(first, false);
      const [card] = cards();
      if (how === 'Later') {
        const res = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/status`, {
          status: 'snoozed', snoozedUntil: '2099-01-01T00:00:00.000Z',
        });
        expect(res.status).toBe(200);
      } else await moveToMonday('plain', 12);
      talk.begins('work', 14);
      talk.ends('again', `I checked it.\n\nRUNNING\nNeeds operator: ${plain}\nDefault: wait`, 15);
      await both();
      await soon(() => expect(d.asks()['shop/again']).toBe('open'));
      await both();
      const waiting = [...cards(), ...d.store.listCards('snoozed')];
      expect(waiting.map((one) => one.id)).toEqual([card.id]);
      if (how === 'Later') expect(waiting[0].status).toBe('snoozed');
      else expect(waiting[0].items[0].needed?.day).toBe(monday);
      expect(d.alerts).toEqual([card.id]);
    });

  async function repeatWithBoth(first: string, second: string[], closed = false) {
    const talk = thread();
    talk.ends('ask-1', ASKS(...POINTS), 1);
    talk.says({ ...said('go', 'user', 'Look at the lights too.', 2), createdBy: 'agent', runId: 'run-2' });
    talk.run({ id: 'run-2', startedAt: at(2), userMessageId: 'go' });
    const { t3, history, d, both, cards } = await onThisComputer(talk, first);
    const close = () => d.call('POST', `/cards/${encodeURIComponent(cards()[0].id)}/status`, { status: 'done' });
    talk.queues('typed', queuedReply, 5, 'run-3');
    await both();
    if (first === 'history returns') {
      await soon(() => expect(cards()[0]?.askMessageId).toBe('ask-1'));
      history.works();
      await d.sync.syncNow(true);
      await d.environments.checkLocal();
    }
    await soon(() => expect(cards()[0]?.items[1].needed?.day).toBe(movedTo));
    if (closed) await close();
    const was = d.alerts.length;
    talk.ends('ask-2', ASKS(...second), 7);
    await both();
    await soon(() => expect(cards()[0]?.items.map((item) => item.ask)).toEqual(second));
    return { d, t3, talk, history, both, cards, close, was };
  }

  it.each(['local first', 'link first'].flatMap((first) => changedLists.map((row) => ({ first, ...row }))))(
    'stays in Later after a repeat with $name until the day comes, $first', async ({ first, second }) => {
      const { d, history, both, cards } = await repeatWithBoth(first, second);
      const [card] = cards();
      expect(card.askMessageId).toBe('ask-2');
      const was = d.alerts.length;
      const res = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/status`, {
        status: 'snoozed', snoozedUntil: '2099-01-01T00:00:00.000Z',
      });
      expect(res.status).toBe(200);
      await both();
      checkLater(d.store, card, 'snoozed');
      expect.soft(d.alerts.slice(was)).toEqual([]);
      await d.close();
      const again = await server(null, d.dbPath, history.config);
      await again.sync.syncNow(true);
      await again.environments.checkLocal();
      await again.shows('New shop');
      await again.sync.syncNow(true);
      checkLater(again.store, card, 'snoozed');
      expect.soft(again.alerts).toEqual([]);
      again.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: new Date(Date.now() - 1000).toISOString() });
      await again.sync.syncNow(true);
      checkLater(again.store, card, 'open');
    });

  async function bothReaders(first: string, closed = false) {
    const second = closed ? [...POINTS, 'Pick a colour'] : POINTS.slice(1);
    const readers = await repeatWithBoth(first, second, closed);
    const { d, talk, both } = readers;
    talk.run({ id: 'run-3', status: 'running', startedAt: at(8) });
    talk.ends('on', 'I go on with the stand.', 9);
    await both();
    await soon(() => expect(d.asks()['shop/ask-2']).toBe('open'));
    await d.sync.syncNow(true);
    return readers;
  }

  it('keeps a changed repeat open when both readers see it after a manual close', async () => {
    const { d, cards, was } = await bothReaders('local first', true);
    expect(cards().map((card) => card.askMessageId)).toEqual(['ask-2']);
    expect(d.alerts.slice(was)).toEqual([cards()[0].id]);
  });

  it.each(['local first', 'link first', 'history returns'].flatMap((first) =>
    ['answer', 'close', 'work', 'return'].map((action) => ({ first, action }))))(
    'never brings the old list back after a shorter repeat, $first, $action then restart', async ({ first, action }) => {
      const { d, t3, talk, history, both, cards, close, was } = await bothReaders(first);
      const visible = (inbox: typeof d) => inbox.store.listCards('open').filter((card) => card.threadTitle === 'New shop')
        .map((card) => [card.askMessageId, ...card.items.map((item) => item.ask), card.items[0].needed?.day]);
      const kept = [['ask-2', ...POINTS.slice(1), movedTo]];
      expect(visible(d)).toEqual(kept);
      if (action === 'answer') {
        const id = answerTo('ask-2');
        talk.says({ ...said(id, 'user', '1. Done.\n2. Done.', 10), runId: 'run-4' });
        talk.run({ id: 'run-4', userMessageId: id, startedAt: at(10) });
        talk.ends('said-4', 'I have both answers.', 11);
        await both();
        await soon(() => expect(cards()).toHaveLength(0));
      } else if (action === 'close') await close();
      else if (action === 'work') {
        talk.begins('run-4', 10);
        talk.ends('said-4', 'The doors are fine.', 11);
        await both();
      } else {
        t3.rows.delete(talk.id);
        t3.send({ kind: 'thread.removed', sequence: ++t3.state.sequence, location: 'active', threadId: talk.id });
        await vi.waitFor(async () => expect(await d.threads()).not.toContain(talk.id));
        await both();
        await d.shows('New shop');
      }
      await d.sync.syncNow(true);
      const expected = action === 'answer' || action === 'close' ? [] : kept;
      expect(visible(d)).toEqual(expected);
      expect(d.alerts.slice(was)).toEqual([]);
      await d.close();
      const again = await server(null, d.dbPath, history.config);
      await again.sync.syncNow(true);
      await again.environments.checkLocal();
      await again.shows('New shop');
      await again.sync.syncNow(true);
      expect(visible(again)).toEqual(expected);
      expect(again.alerts).toEqual([]);
    });

  it.each(repeats)('keeps a queued reply on the repeated items: $name, $when', async (row) => {
    const { name, when, second, third, state } = row;
    const store = new Store(':memory:');
    const { t3, d } = asking({ withPlan: false, store });
    t3.begins('run-2', 15);
    t3.queues('typed', queuedReply, 20, 'run-3');
    await soon(() => expect(days(d)).toEqual([[2, movedTo]]));
    const id = d.card('ask-1')!.id;
    if (state === 'done') d.move(id, 'done');
    if (state === 'hidden' || state === 'snoozed') {
      store.updateCardStatus(id, state, { snoozedUntil: state === 'snoozed' ? '2099-01-01T00:00:00.000Z' : null, resolutionNote: null });
      if (state === 'hidden') store.movedByHand([id]);
      d.machines.check();
    }
    const was = d.alerts.length;
    const go = () => {
      if (name === 'another turn while queued') {
        t3.ends('said-2', 'The lights are fine.', 20.2, 'run-2');
        t3.begins('run-2b', 20.5);
      }
      t3.ends('ask-2', ASKS(...second), 21);
      t3.run({ id: 'run-3', status: 'running', startedAt: at(22) });
      t3.lists();
      t3.ends('ask-3', !third.length ? 'I go on with the stand.' : third.length === 1 ? NEEDS(third[0]) : ASKS(...third), 23, 'run-3');
      if (name === 'approval') t3.begins('run-4', 24);
    };
    if (when === 'restart') d.stop();
    if (when === 'steps') go();
    else t3.away(go);
    const now = when === 'restart' ? dusk(t3, { withPlan: false, store, isRead: false }) : d;
    if (when === 'together') t3.lists();
    const request = (status: string) => ({ id: 'req-1', kind: 'command', status, createdAt: at(24), resolvedAt: status === 'pending' ? null : at(25) });
    now.hears({ type: 'projection', threadId: t3.id, sequence: 900, projection: {
      messages: t3.messages, runs: t3.runs, runtimeRequests: name === 'approval' ? [request('pending')] : [],
    } });
    if (name === 'approval') {
      expect(now.ask('req-1')).toBe('open');
      now.hears({ type: 'runtime-request.updated', threadId: t3.id, sequence: 901, request: request('resolved') });
      t3.run({ id: 'run-4', status: 'completed', completedAt: at(26) });
      t3.lists();
      t3.shows();
    }
    const alerts = [...d.alerts.slice(was), ...(now === d ? [] : now.alerts)].filter((id) => id !== 'req-1');
    checkRepeat(row, store.listCards(), 'linked', alerts, 'ask-2', 'ask-3');
  });

  it('keeps the day of an item only the repeat has when the link brings both asks together', async () => {
    const { t3, d } = asking({ withPlan: false });
    t3.begins('run-2', 15);
    t3.queues('typed', `1. Done.\n2. Move to ${day(9)}.`, 20, 'run-3');
    await soon(() => expect(days(d)).toEqual([[2, day(9)]]));
    t3.away(() => {
      t3.ends('ask-2', ASKS(...POINTS), 21, 'run-2');
      t3.run({ id: 'run-3', status: 'running', startedAt: at(22) });
      t3.ends('ask-3', ASKS(POINTS[0], POINTS[2]), 23, 'run-3');
    });
    t3.lists();
    t3.shows();
    expect(d.list().sort()).toEqual([['ask-2', [2, 3]], ['ask-3', [1, 2]]]);
    expect(d.card('ask-2')!.items[1].needed?.day).toBe(day(9));
    // This time the agent has seen the reply and asks for everything again.
    t3.begins('run-4', 24);
    t3.ends('ask-4', ASKS(...POINTS), 25);
    expect(d.list()).toEqual([['ask-4', [1, 2, 3]]]);
    expect(d.card('ask-4')!.items[1].needed).toBeFalsy();
  });

  it.each([true, false])('gets the answer that Dusk on another computer sends for it, and a newer ask with the same items does not (a plan can read: %s)', async (withPlan) => {
    // Nothing is in the newer one that is not in the older one too. The line above the words would do for both.
    const { d, sends } = await beside([POINTS[0], POINTS[1]], { withPlan });
    await sends(answerTo('ask-1', 'there'), `[Re: ${POINTS[0]}]\n\n1. Done.\n2. Done.`, 35);
    expect(d.list().sort()).toEqual([['ask-1', [3]], ['ask-3', [1, 2]]]);
    await sends(answerTo('ask-3', 'there'), `[Re: ${POINTS[0]}]\n\n1. Done.`, 36);
    expect(d.list().sort()).toEqual([['ask-1', [3]], ['ask-3', [2]]]);
    // One that names its question itself has no line above it.
    await sends(answerTo('ask-3', 'there too'), '2. Done.', 37);
    expect(d.list()).toEqual([['ask-1', [3]]]);
  });

  it('is closed by an answer in free words from there also without a plan, and a newer ask is not', async () => {
    const { t3, d } = asking({ withPlan: false });
    t3.says({ ...said('typed', 'user', `3. Move to ${inWords(day(9))}.`, 20), runId: 'run-2' });
    t3.run({ id: 'run-2', status: 'running', startedAt: at(20), userMessageId: 'typed' });
    t3.lists();
    t3.ends('ask-3', ASKS(POINTS[0]), 31, 'run-2');
    await settled();
    expect(d.list().sort()).toEqual([['ask-1', [1, 2, 3]], ['ask-3', [1]]]);
    t3.says({ ...said(answerTo('ask-3'), 'user', 'Yes, that is done.', 35), runId: 'run-4' });
    t3.run({ id: 'run-4', status: 'running', startedAt: at(35), userMessageId: answerTo('ask-3') });
    t3.lists();
    await soon(() => expect(d.list()).toEqual([['ask-1', [1, 2, 3]]]));
  });

  it('gets no answer that does not say so in its ID, such as one from a Dusk that is not updated, and neither does a newer ask', async () => {
    const { t3, d, sends } = await beside(['Pick a colour', POINTS[0], 'Pick a day'], { withPlan: false });
    const both = [['ask-1', [1, 2, 3]], ['ask-3', [1, 2, 3]]];
    // The line can be the one of the newer ask alone, and still nobody knows whether another one has it too.
    for (const [i, line] of [POINTS[0], POINTS[1], 'Pick a colour'].entries()) {
      await sends(replyIds('reply', `older-${i}`).messageId, `[Re: ${line}]\n\n1. Done.\n2. Done.\n3. Done.`, 35 + i);
      expect(d.list().sort()).toEqual(both);
    }
    // What they move stays in both, also when the agent says that it is done.
    await sends(replyIds('reply', 'older').messageId, `[Re: ${POINTS[0]}]\n\n2. Move to Tuesday next week.`, 40);
    t3.ends('done-2', DONE, 41, 'run-40');
    await settled();
    expect(d.list().sort()).toEqual(both);
  });

  it.each([
    ['has only a line above it', replyIds('reply', 'older').messageId],
    ['names an ask that is not known here', answerTo('ask-gone', 'there')],
  ])('leaves a newer draft of a message as it is when the answer from there %s', async (_, id) => {
    const { d, sends } = await beside(['Send the email to the client', 'Pick a colour'], { withPlan: false });
    // No plan reads what is written for a draft, and any later message would close it.
    expect(d.card('ask-3')?.kind).toBe('outbound_draft');
    await sends(id, `[Re: ${POINTS[0]}]\n\n1. Done.`, 35);
    expect(d.list().sort()).toEqual([['ask-1', [1, 2, 3]], ['ask-3', [1, 2]]]);
    expect(d.ask('ask-3')).toBe('open');
  });

  it.each(['a while later', 'after a start'])('leaves a newer ask as it is when somebody answers it there that had closed it here, %s', async (when) => {
    const store = new Store(':memory:');
    const { t3, d, sends } = await beside([POINTS[0], 'Pick a colour', 'Pick a day'], { store, withPlan: false });
    d.move(d.card('ask-1')!.id, 'done');
    // T3 no longer sends what it asked.
    t3.messages.splice(t3.messages.findIndex(({ id }) => id === 'ask-1'), 1);
    if (when === 'after a start') d.stop();
    const now = when === 'after a start' ? dusk(t3, { store, withPlan: false }) : d;
    if (now === d) t3.shows();
    for (const [i, words] of ['1. Done.\n2. Done.', '1. Done.\n2. Done.\n3. Move to Tuesday next week.', 'Yes, all of it is done.'].entries()) {
      await sends(answerTo('ask-1', `there-${i}`), `[Re: ${POINTS[0]}]\n\n${words}`, 40 + i);
      expect(now.list()).toEqual([['ask-3', [1, 2, 3]]]);
    }
    expect(now.answers.isPutOff({ threadId: '@studio/shop', askMessageId: 'ask-3' })).toBe(false);
  });

  it.each(['1. Done.\n2. Done.\n3. Done.', 'Yes, all of that is done.'].flatMap((words) => [[words, 'ask-1'], [words, 'ask-2']]))(
    'is closed by an answer from there also when the agent has asked it once more: %j to %s', async (words, askId) => {
      const { t3, d } = asking({ withPlan: false });
      t3.begins('run-2', 20);
      t3.ends('ask-2', ASKS(...POINTS), 21);
      expect(d.list()).toEqual([['ask-2', [1, 2, 3]]]);
      // The other one had not heard yet that the agent asked again.
      t3.says({ ...said(answerTo(askId), 'user', `[Re: ${POINTS[0]}]\n\n${words}`, 22), runId: 'run-3' });
      t3.run({ id: 'run-3', status: 'running', startedAt: at(22), userMessageId: answerTo(askId) });
      t3.lists();
      await soon(() => expect(d.list()).toEqual([]));
    });

  it.each(['while Dusk was not running', 'before Dusk saw the thread', 'since then'])('stays without a new day when a Dusk that is not updated sent the words from there, %s', async (when) => {
    const store = new Store(':memory:');
    const t3 = thread();
    const first = when === 'before Dusk saw the thread' ? null : dusk(t3, { store });
    t3.ends('ask-1', ASKS(...POINTS), 11);
    if (when !== 'since then') first?.stop();
    moves(t3, replyIds('reply', 'older').messageId);
    const d = when === 'since then' ? first! : dusk(t3, { store, since: at(60) });
    const stands = async (...others: [string, number[]][]) => {
      await settled();
      expect([d.list().sort(), days(d)]).toEqual([[['ask-1', [1, 2, 3]], ...others], []]);
    };
    await stands();
    t3.begins('run-3', 70);
    t3.ends('ask-3', ASKS('Pick a colour'), 71);
    await stands(['ask-3', [1]]);
    t3.begins('run-4', 80);
    t3.ends('done-2', 'All set.\n\nDONE\nNeeds operator: none\nDefault: none', 81);
    await settled();
    expect(d.list()).toContainEqual(['ask-1', [1, 2, 3]]);
  });

  it('stays next to a newer ask also when no plan can tell the day', async () => {
    const { t3, d } = asking({ withPlan: false });
    t3.says({ ...said('lines', 'user', POINTS.map((_, i) => `${i + 1}. Move to Tuesday next week.`).join('\n'), 20), runId: 'run-2' });
    t3.run({ id: 'run-2', status: 'running', startedAt: at(20), userMessageId: 'lines' });
    t3.lists();
    t3.ends('done', DONE, 22, 'run-2');
    await settled();
    stays(d);
    t3.begins('run-3', 30);
    t3.ends('ask-3', ASKS('Pick a colour'), 31);
    t3.shows();
    await settled();
    expect(d.list().map(([id]) => id).sort()).toEqual(['ask-1', 'ask-3']);
  });

  it('keeps what a message moves, puts off or does not name, and Hold takes back an answer from before', async () => {
    const { t3, d } = waiting(ASKS(...FIVE), { withPlan: false });
    t3.queues('words-1', `4. blue\n5. Move to ${inWords(day(9))}.\n1. Not now. Do not act on this yet.`, 5, 'run-3');
    await settled();
    expect([d.list(), days(d)]).toEqual([[['ask-1', [1, 2, 3, 5]]], [[5, day(9)]]]);
    t3.ends('done', DONE, 8, 'run-2');
    t3.begins('run-3', 9);
    await settled();
    expect([d.list(), days(d)]).toEqual([[['ask-1', [1, 2, 3, 5]]], [[5, day(9)]]]);
    t3.queues('words-2', '4. Not now. Do not act on this yet.', 12, 'run-4');
    await soon(() => expect([d.list(), days(d)]).toEqual([[['ask-1', [1, 2, 3, 4, 5]]], [[5, day(9)]]]));
    t3.shows();
    await settled();
    expect(d.list()).toEqual([['ask-1', [1, 2, 3, 4, 5]]]);
  });

  /** An ask with this one item, which the person moved in T3, and the agent is done with. `sends` is what comes into its thread then. */
  const movedAlone = async (item: string, withPlan: boolean) => {
    const t3 = thread();
    const d = dusk(t3, { withPlan });
    const sends = async (text: string, minute: number, id = `typed-${minute}`) => {
      t3.says({ ...said(id, 'user', text, minute), runId: `run-${minute}` });
      t3.run({ id: `run-${minute}`, status: 'running', startedAt: at(minute), userMessageId: id });
      t3.lists();
      await settled();
    };
    t3.ends('ask-1', ASKS(item), 11);
    await sends('Move it to Tuesday next week.', 20);
    if (withPlan) d.asked[0].answer({ asksBack: false, items: [{ number: 1, settled: 'moved', words: 'Move it to Tuesday next week.', day: TUESDAY, time: '' }] });
    t3.ends('done', DONE, 22, 'run-20');
    await settled();
    expect([d.list(), days(d)]).toEqual([[['ask-1', [1]]], withPlan ? [[1, TUESDAY]] : []]);
    return { t3, d, sends };
  };

  it.each([true, false])('stays also when it has nothing but a message to somebody (a plan can read: %s)', async (withPlan) => {
    const { t3, d, sends } = await movedAlone('Reply to Dana Reyes about the offer', withPlan);
    expect(d.card('ask-1')?.kind).toBe('outbound_draft');
    t3.lists();
    t3.shows();
    await settled();
    expect(d.list()).toEqual([['ask-1', [1]]]);
    // No plan reads what else is said of it, and that it went out closes it.
    const asked = d.asked.length;
    await sends('1. Done.', 30);
    expect([d.list(), d.asked.length]).toEqual([[], asked]);
  });

  it('is closed by an answer without a number from the card of its only item, also without a plan, and by no words in T3', async () => {
    const { d, sends } = await movedAlone('Publish the page now?', false);
    for (const [i, words] of ['Great, thanks.', 'Yes, publish it.'].entries()) {
      await sends(words, 30 + i);
      expect(d.list()).toEqual([['ask-1', [1]]]);
    }
    // One that it cannot tell leaves it open too, and so does one that moves it once more.
    for (const [i, words] of ['Not yet', 'Move it to Friday next week.'].entries()) {
      await sends(`[Re: Publish the page now?]\n\n${words}`, 40 + i, answerTo('ask-1', words));
      expect(d.list()).toEqual([['ask-1', [1]]]);
    }
    await sends('[Re: Publish the page now?]\n\nYes, publish it.', 50, answerTo('ask-1', 'yes'));
    expect([d.list(), d.card('ask-1')?.status]).toEqual([[], 'done']);
    // The button for its default does the same, whatever that says.
    const other = await movedAlone('Publish the page now?', false);
    await other.sends('Your default is fine: wait. Leave it so and ask again only when something changes.', 50, answerTo('ask-1', 'default'));
    expect(other.d.list()).toEqual([]);
  });

  it('stays when that answer is from before the move, and Dusk hears of both at once', async () => {
    const t3 = thread();
    const d = dusk(t3, { withPlan: false });
    t3.ends('ask-1', ASKS('Publish the page now?'), 11);
    t3.away(() => {
      for (const [id, text, minute] of [[answerTo('ask-1'), 'Yes, publish it.', 15], ['typed', 'Move it to Tuesday next week.\n\nI am away until then.', 20]] as const) {
        t3.says({ ...said(id, 'user', text, minute), runId: `run-${minute}` });
        t3.run({ id: `run-${minute}`, status: 'completed', startedAt: at(minute), completedAt: at(minute + 1), userMessageId: id });
      }
    });
    for (let pass = 0; pass < 3; pass += 1) {
      d.hears(t3.snapshot());
      t3.shows();
      await settled();
      expect(d.list()).toEqual([['ask-1', [1]]]);
    }
  });

  it('takes an answer after the DONE', async () => {
    const { t3, d } = asking();
    moves(t3);
    await reads(d);
    await isMoved(d, t3);
    const source = linkedSource(d.card('ask-1')!)!;
    const live = { messages: t3.messages, runs: t3.runs, runtimeRequests: [] } as unknown as Parameters<ReturnType<typeof d.machines.closedBy>>[0];
    expect(d.machines.closedBy(source, 'reply-1', false)(live)).toBeNull();
    d.machines.answered(shownAsk(source));
    expect(d.list()).toEqual([]);
  });
});

describe('An answer that Dusk sends to another machine', () => {
  const RUN = (n: number) => `run:shop:${n}`;
  const TWO = ASKS('Accept A, B and C', 'Pick a colour');
  /** The thread has asked, and its agent goes on by itself. Dusk has the card. */
  async function studio(text: string) {
    const t3 = await anotherMachine();
    const reads = plan();
    const messages: Said[] = [{ ...said('start', 'user', 'Please begin.', 0), runId: RUN(1) }, { ...said('ask-1', 'assistant', text, 1), runId: RUN(1) }];
    const runs: Run[] = [{ id: RUN(1), status: 'completed', startedAt: at(0), completedAt: at(1), userMessageId: 'start' },
      { id: RUN(2), status: 'running', startedAt: at(3), completedAt: null }];
    const row = () => {
      const [latest, active] = [runs.at(-1)!, runs.find(({ status }) => status === 'running')];
      return listed('shop', 'New shop', { status: active ? 'running' : latest.status, activeRunId: active?.id ?? null, latestRunId: latest.id,
        latestRunStartedAt: latest.startedAt, latestRunCompletedAt: latest.completedAt, updatedAt: messages.at(-1)!.updatedAt,
        latestUserAuthoredMessageAt: messages.findLast((m) => m.role === 'user')!.createdAt });
    };
    const holds = () => { t3.hold(row(), messages); t3.state.runs.set('shop', runs); };
    /** What happened in the thread, as T3 sends it to whoever follows it, and then on its list. */
    const tells = (message: Said | null, ...changed: Run[]) => {
      if (message) messages.push(message);
      for (const run of changed) {
        const known = runs.findIndex(({ id }) => id === run.id);
        if (known < 0) runs.push(run);
        else runs[known] = run;
      }
      holds();
      if (message) t3.live('shop', 'message.updated', message);
      for (const run of changed) t3.live('shop', 'run.updated', run);
      t3.send(t3.updated(row()));
    };
    holds();
    const dbPath = database();
    const store = new Store(dbPath);
    store.setMeta('answers_read_since', at(0));
    store.close();
    const d = await server(t3, dbPath, {}, undefined, { readAnswer: reads.readAnswer });
    const card = async () => (await d.board())['New shop'];
    await vi.waitFor(async () => expect(await card()).toMatchObject({ status: 'open', askMessageId: 'ask-1' }), { timeout: 5000 });
    await vi.waitFor(() => expect(t3.state.subscribed).toContain('shop'));
    const reply = async (message: string, more: object = {}) => d.call('POST', `/cards/${encodeURIComponent((await card()).id)}/reply`,
      { message, clientRequestId: randomUUID(), expectedAskMessageId: (await card()).askMessageId, markDone: false, ...more });
    /** T3 has the last thing that Dusk sent, and holds it until the run under way is over. */
    const queues = (minute: number, run: string) => {
      const { messageId, text: words } = t3.state.commands.at(-1)!;
      tells({ ...said(messageId, 'user', words, minute), runId: run }, { id: run, status: 'queued', startedAt: null, completedAt: null, userMessageId: messageId });
    };
    /** The agent ends its run with this. */
    const ends = (id: string, words: string, minute: number, run: Run) => tells({ ...said(id, 'assistant', words, minute), runId: run.id },
      { ...run, status: 'completed', completedAt: at(minute) });
    const shows = (askMessageId: string, ...open: number[]) => vi.waitFor(async () => {
      const now = await card();
      expect([now.status, now.askMessageId, openItems(now)]).toEqual(['open', askMessageId, open]);
    }, { timeout: 5000 });
    return { t3, d, ...reads, runs, messages, holds, tells, card, reply, queues, ends, shows };
  }

  it('settles what it answers from then on, also when the agent ends its run with the same lines before it had it', async () => {
    const s = await studio(ASKS(...FIVE));
    expect(await s.reply('accept on all')).toMatchObject({ status: 200, body: { keptOpen: true } });
    s.queues(5, RUN(3));
    s.says({ 1: 'accept on all' });
    await s.shows('ask-1', 2, 3, 4, 5);
    s.ends('ask-2', ASKS(...FIVE), 15, s.runs[1]);
    await s.shows('ask-2', 2, 3, 4, 5);
    expect(s.d.alerts).toEqual(['@studio/shop/ask-1']);
    s.tells(null, { ...s.runs[2], status: 'running', startedAt: at(16) });
    s.ends('ask-3', ASKS(...FIVE.slice(1)), 24, s.runs[2]);
    await s.shows('ask-3', 1, 2, 3, 4);
    expect(s.asked).toHaveLength(1);
  });

  it('stays as it was pressed when the agent asks once more before it had that', async () => {
    const s = await studio(TWO);
    const { id, items } = await s.card();
    expect(await s.d.call('POST', `/cards/${encodeURIComponent(id)}/decide`, { clientRequestId: randomUUID(), expectedAskMessageId: 'ask-1',
      decisions: [{ index: 1, choice: 'override', expectedAsk: items[1].ask, overrideText: 'blue' }] })).toMatchObject({ status: 200 });
    s.queues(5, RUN(3));
    s.ends('ask-2', TWO, 15, s.runs[1]);
    await s.shows('ask-2', 1);
    expect(folded(await s.card())[1]).toMatchObject({ text: 'blue', choice: 'override' });
    expect(s.asked).toEqual([]);
  });

  it('does not go out when it waited, and T3 has newer words that Dusk only sees right before', async () => {
    const s = await studio(TWO);
    /** The person typed this in T3, which has not told Dusk yet. */
    const types = (id: string, words: string, minute: number) => { s.messages.push({ ...said(id, 'user', words, minute), runId: RUN(2) }); s.holds(); };
    /** An answer from a phone that had no connection, written after so many minutes. */
    const sentLate = (minute: number) => s.reply('wait with it', { waitedMs: (120 - minute) * 60_000 });
    const over = (words: string) => ({ status: 409, body: { error: expect.stringContaining(`You wrote “${words}” meanwhile`) } });
    types('typed-1', 'accept on all, and take blue', 110);
    expect(await sentLate(108)).toMatchObject(over('accept on all, and take blue'));
    // Those words close the card. An answer from after them still counts, up to what the person wrote next.
    s.says({ 1: 'accept on all', 2: 'take blue' });
    await vi.waitFor(async () => expect(await s.card()).toMatchObject({ status: 'done' }), { timeout: 5000 });
    types('typed-2', 'but call me first', 114);
    expect(await sentLate(112)).toMatchObject(over('but call me first'));
    expect(s.t3.state.commands).toEqual([]);
  });
});

describe('An ask that was one question before an update and is a list since', () => {
  const TASKS = ['Answer the offer of the printer', 'Sign the lease'];
  const TEXT = `Ready for you.\n\nNEEDS YOU\nNeeds operator: Two things:\n${TASKS.map((ask) => `- ${ask}`).join('\n')}\nDefault: wait`;
  const ONE_OF_ALL = `Two things: ${TASKS.map((ask) => `- ${ask}`).join(' ')}`;
  /** The version before the update shows it as one question. `meanwhile` is what happens before the update. */
  const updated = async (meanwhile: (t3: Thread, store: Store, before: ReturnType<typeof dusk>) => unknown, { text = TEXT, was = [ONE_OF_ALL], withPlan = false } = {}) => {
    const store = new Store(':memory:');
    const t3 = thread();
    older.is = true;
    const before = dusk(t3, { store, withPlan });
    t3.ends('ask-1', text, 11);
    expect([before.list(), before.card('ask-1')?.items.map(({ ask }) => ask)]).toEqual([[['ask-1', was.map((_, i) => i + 1)]], was]);
    await meanwhile(t3, store, before);
    await settled();
    const left = before.list();
    before.stop();
    older.is = false;
    return { t3, store, left };
  };
  afterEach(() => { older.is = false; });
  /** Dusk on another computer, which still has the one question, sends this for it. */
  const answers = (t3: Thread, words: string) => {
    t3.says({ ...said(answerTo('ask-1', 'there'), 'user', `[Re: ${ONE_OF_ALL}]\n\n${words}`, 20), runId: 'run-2' });
    t3.run({ id: 'run-2', status: 'running', startedAt: at(20), userMessageId: answerTo('ask-1', 'there') });
    t3.lists();
  };

  it.each(['shows the ask', 'no longer shows the ask'])('is closed by the answer to that one question from another Dusk, while T3 %s', async (what) => {
    const { t3, store, left } = await updated(() => {});
    expect(left).toEqual([['ask-1', [1]]]);
    if (what.includes('no longer')) t3.messages.splice(t3.messages.findIndex(({ id }) => id === 'ask-1'), 1);
    const d = dusk(t3, { store, withPlan: false });
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    answers(t3, 'Yes, do both.');
    await soon(() => expect([d.list(), d.ask('ask-1')]).toEqual([[], 'answered_in_t3']));
  });

  it.each(['Yes, do both.', '1. Done.'])('stays closed when that one question had its answer before: %s', async (words) => {
    const { t3, store, left } = await updated((there) => answers(there, words));
    expect(left).toEqual([]);
    const d = dusk(t3, { store, withPlan: false });
    t3.lists();
    t3.shows();
    await settled();
    expect([d.list(), d.card('ask-1')?.status]).toEqual([[], 'done']);
  });

  /** The person types this in T3, and a plan has read it before the update. */
  const typed = (words: string, reads: (before: ReturnType<typeof dusk>) => void) => updated(async (t3, _store, before) => {
    t3.says({ ...said('typed', 'user', words, 20), runId: 'run-2' });
    t3.run({ id: 'run-2', status: 'running', startedAt: at(20), userMessageId: 'typed' });
    t3.lists();
    t3.shows();
    await soon(() => expect(before.asked).toHaveLength(1));
    reads(before);
    await settled();
  }, { withPlan: true });
  /** After the update no plan can be asked. */
  const after = async ({ t3, store }: { t3: Thread; store: Store }) => {
    const d = dusk(t3, { store, withPlan: false });
    t3.lists();
    t3.shows();
    await settled();
    return d;
  };

  it.each<[string, (before: ReturnType<typeof dusk>) => void]>([
    ['settles it', (before) => before.says({ 1: 'Fine with me.' })],
    // The rules on words had closed it, and the plan does not take that back.
    ['may settle it', (before) => before.says({}, { rest: 'unsure' })],
  ])('stays closed when a plan had read that what the person typed in T3 %s', async (_what, reads) => {
    const before = await typed('Fine with me.', reads);
    expect(before.left).toEqual([]);
    const d = await after(before);
    expect([d.list(), d.card('ask-1')?.status]).toEqual([[], 'done']);
  });

  it('keeps the day that the person gave the one question, for all that it asks', async () => {
    const before = await typed('Move it to Tuesday, please.', (d) => d.says({}, { moved: { 1: { words: 'Move it to Tuesday', day: TUESDAY } } }));
    expect(before.left).toEqual([['ask-1', [1]]]);
    const d = await after(before);
    expect(d.list()).toEqual([['ask-1', [1, 2]]]);
    expect(d.card('ask-1')?.items.map(({ needed }) => needed?.day)).toEqual([TUESDAY, TUESDAY]);
  });

  it('keeps the answer to one of two questions that have a default since', async () => {
    const TWO = ['Paint the door?', 'Order the lamp?'];
    const before = await updated((_t3, store) => {
      const card = store.listCards('open')[0];
      const answeredAt = new Date().toISOString();
      store.updateCardMetadata(card.id, { ...card.metadata, answeredDecisions: { askMessageId: 'ask-1', revisions: { 0: answeredAt },
        items: { 0: { choice: 'override', text: 'yes, in blue', answeredAt, itemHash: hashDecisionItem(card.items[0]), itemNumber: 1 } } } });
    }, { text: `Ready for you.\n\nNEEDS YOU\nNeeds operator: (1) ${TWO[0]} (2) ${TWO[1]}\nDefault: I leave both for now`, was: TWO });
    const d = await after(before);
    expect([d.list(), folded(d.card('ask-1')!)[0]]).toEqual([[['ask-1', [2]]], expect.objectContaining({ text: 'yes, in blue' })]);
    expect(d.card('ask-1')!.items.map((item) => item.defaultAction)).toEqual(TWO.map(() => 'I leave both for now'));
  });

  it.each(['snoozed', 'hidden', 'done', 'open'] as const)('stays %s on the card that the person had put there', async (status) => {
    let id = '';
    const { t3, store } = await updated((_there, kept) => {
      id = kept.listCards('open')[0].id;
      kept.updateCardPriorityAndScore(id, 'urgent', 90, [], true);
      if (status !== 'open') kept.updateCardStatus(id, status, { snoozedUntil: status === 'snoozed' ? new Date(Date.now() + 3_600_000).toISOString() : null });
    });
    const d = dusk(t3, { store, withPlan: false });
    t3.lists();
    t3.shows();
    await settled();
    expect(d.list()).toEqual(status === 'open' ? [['ask-1', [1, 2]]] : []);
    expect((['open', 'snoozed', 'done', 'hidden'] as const).flatMap((one) => store.listCards(one))).toMatchObject([{ id, status, priority: 'urgent', manualPriorityOverride: true }]);
  });
});
