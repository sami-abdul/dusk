import { randomUUID } from 'node:crypto';
import type { ClosedByWords, StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnswerQuestion, AnswerReading, ReadAnswer } from '../answers/question.js';
import { SyncEngine } from '../sync.js';
import type { InboxCard } from '../types.js';
import { at, cleanUp, fakeT3, startInbox, type FakeT3, type Inbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

/** A plan that answers when the test says so. */
function plan() {
  const asked: { question: AnswerQuestion; signal: AbortSignal; answer: (reading: AnswerReading | null) => void }[] = [];
  const readAnswer: ReadAnswer = (question, signal) => new Promise((answer) => { asked.push({ question, signal, answer }); });
  /** Answers the newest question: these items are settled by these words, and the rest is not. */
  const says = (settled: Record<number, string>, { rest = 'no' as 'no' | 'unsure', asksBack = false } = {}) => {
    const { question, answer } = asked.at(-1)!;
    answer({ asksBack, items: question.items.map(({ number }) => (
      number in settled ? { number, settled: 'yes', words: settled[number] } : { number, settled: rest, words: '' })) });
  };
  return { asked, readAnswer, says };
}

const item = (ask: string, defaultAction = '') => ({ ask, defaultAction, hasDefault: Boolean(defaultAction), reversible: true, deadlinePkt: null });
const THREE = [item('Accept A, B and C', ''), item('Send it to Dana Reyes?', 'I keep it.'), item('Sign in to the shop once')];
const NEEDS = 'Ready.\n\nNEEDS YOU\n1. Accept A, B and C\n2. Send it to Dana Reyes?\n3. Sign in to the shop once';

/** The card this device's reader files for the thread's ask. */
const filed = (t3: FakeT3, over: Partial<InboxCard> = {}): never => ({
  fingerprint: 'ask-' + (over.askMessageId ?? t3.askId), kind: 'auth_grant', workspace: 'general', priority: 'normal', basePriority: 'normal', score: 50,
  status: 'open', title: 'The contract', summary: 'Accept A, B and C', body: NEEDS, recommendedDefault: null, defaultDeadlinePkt: null,
  reversibleDefault: false, items: THREE, threadId: 'thread-1', threadTitle: 'The contract', threadLink: null, sourceRef: 't3:thread-1', sender: null,
  channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(2), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  askMessageId: t3.askId, metadata: {}, ...over,
}) as never;

/** Dusk on the computer whose T3 asks, with a plan that can read. */
async function laptop(over: Partial<InboxCard> = {}, withPlan = true) {
  const t3 = await fakeT3('laptop', 'Accept A, B and C');
  const reads = plan();
  // The history here holds no thread, and a read of it would take the card for one of a thread that is gone.
  vi.spyOn(SyncEngine.prototype, 'weighAgain').mockReturnValue();
  const inbox = await startInbox(t3, { own: true, ...(withPlan ? { readAnswer: reads.readAnswer } : {}) });
  const { card } = inbox.store.upsertCard(filed(t3, over));
  return { t3, inbox, reads, ...about(inbox, card.id) };
}

function about(inbox: Inbox, id: string) {
  const url = `/api/cards/${encodeURIComponent(id)}`;
  const now = () => inbox.store.getCardById(id)!;
  const answered = () => Object.entries((now().metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined)?.items ?? {})
    .map(([index, { choice, text, by }]) => [Number(index) + 1, by ?? choice, text]);
  const reply = (message: string, more: object = {}) =>
    inbox.post(`${url}/reply`, { message, clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, ...more });
  const press = (index: number, choice: 'approve' | 'override', waitedMs?: number, more: object = {}) => inbox.post(`${url}/decide`, {
    decisions: [{ index, choice, expectedAsk: now().items[index].ask, ...(choice === 'override' ? { overrideText: 'no' } : {}), ...more }],
    clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, waitedMs });
  /** The card as a page gets it. */
  const shown = async () => (await inbox.app.inject('/api/snapshot')).json().cards.find((card: InboxCard) => card.id === id) as InboxCard;
  /** Undo, as the page sends it. */
  const undo = () => inbox.app.inject({ method: 'POST', url: '/api/cards/batch-restore', payload: { entries: [{
    id, status: 'open', expectedStatus: 'done', expectedResolutionNote: now().resolutionNote, expectedAskMessageId: now().askMessageId }] } });
  const closedBy = () => (now().metadata.closedByWords as ClosedByWords | undefined)?.words;
  return { id, now, answered, reply, press, shown, undo, closedBy };
}
const soon = (check: () => void) => vi.waitFor(check, { timeout: 3000 });

describe('What a person writes folds what it settles, at once', () => {
  it('reads the words while they go out, folds the item they settle, and leaves the others open', async () => {
    const { t3, reads, reply, now, answered, shown } = await laptop();
    expect(await reply('accept on all', { markDone: false })).toMatchObject({ status: 200, keptOpen: true });
    expect(t3.answers()).toEqual([expect.stringMatching(/\naccept on all$/)]);
    expect(reads.asked).toHaveLength(1);
    expect(reads.asked[0].question).toMatchObject({ words: 'accept on all', before: [], items: [
      { number: 1, ask: 'Accept A, B and C', default: null }, { number: 2, default: 'I keep it.' }, { number: 3 }] });
    expect((await shown()).reading?.since).toBeTruthy();
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'accept on all']]));
    expect(now()).toMatchObject({ status: 'open' });
    expect(await shown()).not.toHaveProperty('reading');
  });

  it('closes the card with the last item, and Undo takes back what those words settled', async () => {
    const { inbox, t3, reads, reply, now, answered, undo, closedBy } = await laptop();
    await reply('accept on all', { markDone: false });
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toHaveLength(1));
    await reply('send it, and I am signed in', { markDone: false });
    // What is settled is no part of the next question, and the words before go along.
    expect(reads.asked[1].question).toMatchObject({ before: ['accept on all'], items: [{ number: 2 }, { number: 3 }] });
    reads.says({ 2: 'send it', 3: 'I am signed in' });
    await soon(() => expect(now().status).toBe('done'));
    expect(closedBy()).toBe('send it, and I am signed in');
    expect(answered()).toEqual([[1, 'words', 'accept on all'], [2, 'words', 'send it'], [3, 'words', 'I am signed in']]);
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect(now().status).toBe('open');
    expect(closedBy()).toBeUndefined();
    expect(answered()).toEqual([[1, 'words', 'accept on all']]);
    // The reader of T3 comes by, and the same words settle nothing once more.
    const words = t3.answerIds().map((messageId, index) => ({ messageId, text: t3.answers()[index], at: at(3 + index) }));
    const look = inbox.answers.look(now(), words);
    expect([...look.words.values()]).toEqual(['read', 'read']);
    expect(Object.keys(look.answered!.items)).toEqual(['0']);
    expect(look.closed).toBeNull();
    expect(reads.asked).toHaveLength(2);
  });

  it('takes no word for an answer that the person did not write, and none that they only quoted', async () => {
    const { reads, reply, answered, shown } = await laptop();
    await reply('> Sign in to the shop once\nnot now', { markDone: false });
    reads.says({ 1: 'accepted', 3: 'Sign in to the shop once' });
    await vi.waitFor(async () => expect(await shown()).not.toHaveProperty('reading'));
    expect(answered()).toEqual([]);
  });

  it('settles nothing when the words did not reach the agent', async () => {
    const { t3, reads, reply, answered, shown } = await laptop();
    t3.state.next = 'refused';
    expect((await reply('accept on all', { markDone: false })).status).not.toBe(200);
    expect(reads.asked[0].signal.aborted).toBe(true);
    reads.says({ 1: 'accept on all' });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(answered()).toEqual([]);
    expect(await shown()).not.toHaveProperty('reading');
  });

  it('leaves it to the word rules when no plan can read, and closes no card with several open items by them until then', async () => {
    const { t3, reads, reply, now, undo, closedBy } = await laptop({ kind: 'decision' });
    expect(await reply('accept on all')).toMatchObject({ status: 200, keptOpen: true });
    expect(now().status).toBe('open');
    reads.asked[0].answer(null);
    // It leaves some time after the press, so the page says which words closed it, with Undo.
    await soon(() => expect(now()).toMatchObject({ status: 'done', resolutionNote: 'accept on all', metadata: {
      closedByWords: { words: 'accept on all', said: t3.answerIds()[0], at: expect.any(String) } } }));
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect(now()).toMatchObject({ status: 'open' });
    expect(closedBy()).toBeUndefined();

    const without = await laptop({ kind: 'decision' }, false);
    expect(await without.reply('accept on all')).toMatchObject({ status: 200, keptOpen: false });
    expect(without.now().status).toBe('done');
    expect(without.closedBy()).toBeUndefined();
  });

  it('is not asked about a confirmed draft, a draft at all, or a card of no agent', async () => {
    const { reads, reply } = await laptop({ kind: 'outbound_draft', items: [] });
    await reply('Make it shorter');
    expect(reads.asked).toHaveLength(0);
  });
});

describe('A card with one open item', () => {
  const ONE = { kind: 'decision' as const, items: [item('Merge the branch?', 'I leave it open.')] };

  it('closes at once by the word rules, and opens again only when the plan is sure that nothing was settled', async () => {
    const { reads, reply, now, closedBy } = await laptop(ONE);
    expect(await reply('I look at it tonight')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    reads.says({});
    await soon(() => expect(now().status).toBe('open'));
    // Nothing tells what is meant, so it is as it was without a plan.
    expect(await reply('hm')).toMatchObject({ keptOpen: false });
    reads.says({}, { rest: 'unsure' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(now().status).toBe('done');
    expect(closedBy()).toBeUndefined();
  });

  it('closes for a question that comes with an answer, which the word rules would keep open', async () => {
    const { reads, reply, now, closedBy } = await laptop(ONE);
    expect(await reply('what did it cost? fine by me either way')).toMatchObject({ status: 200, keptOpen: true });
    expect(now().status).toBe('open');
    reads.says({ 1: 'fine by me either way' }, { asksBack: true });
    await soon(() => expect(now().status).toBe('done'));
    expect(closedBy()).toBe('what did it cost? fine by me either way');
  });
});

describe('The person goes on while their words are read, or after they closed the card', () => {
  it('lets a press win over the words before it, and never over later ones', async () => {
    const { t3, reads, reply, press, answered, now, closedBy } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    const refused = { status: 409, error: expect.stringContaining('You wrote “all of it” about item 2') };
    // It waited on a phone since before they wrote, or nobody knows since when.
    expect(await press(1, 'override', 30_000)).toMatchObject(refused);
    expect(await press(1, 'override')).toMatchObject(refused);
    // The agent may have gone on with the words in the meantime.
    const revision = (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions![1];
    expect(await press(1, 'override', 90_000, { expectedPriorAnsweredAt: revision }))
      .toMatchObject({ status: 409, error: expect.stringContaining('closed with what you wrote: “all of it, I am signed in too”') });
    expect(t3.answers()).toHaveLength(1);

    // Pressed right after them, on a page that had not heard of it yet.
    expect(await press(1, 'override', 0)).toMatchObject({ status: 200, allResolved: true });
    expect(answered()).toEqual([[1, 'words', 'all of it'], [2, 'override', 'no'], [3, 'words', 'I am signed in too']]);
    expect(now().status).toBe('done');
    expect(closedBy()).toBeUndefined();
  });

  it('takes a second message on a card that the first one closed, and opens it for a question back', async () => {
    const { inbox, t3, reads, reply, answered, now } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    expect(await reply('thanks')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    reads.says({}, { rest: 'unsure' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(now().status).toBe('done');

    expect(await reply('wait, what does B cost?')).toMatchObject({ status: 200, keptOpen: false });
    expect(reads.asked.at(-1)!.question.items.map(({ number }) => number)).toEqual([1, 2, 3]);
    const { question, answer } = reads.asked.at(-1)!;
    answer({ asksBack: true, items: question.items.map(({ number }) => ({ number, settled: number === 1 ? 'no' : 'unsure', words: '' })) });
    await soon(() => expect(now().status).toBe('open'));
    expect(answered().map(([number]) => number)).toEqual([2, 3]);
    // What the first message had settled stays open for the reader of T3 too.
    const words = t3.answerIds().map((messageId, index) => ({ messageId, text: t3.answers()[index], at: at(3 + index) }));
    expect(inbox.answers.look(now(), words)).toMatchObject({ closed: null, answered: { items: { 1: {}, 2: {} } } });
    expect(t3.answers()).toHaveLength(3);
  });
});
