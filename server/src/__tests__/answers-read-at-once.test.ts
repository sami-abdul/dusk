import { randomUUID } from 'node:crypto';
import { hashDecisionItem, putOffWords, type ClosedByWords, type StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { momentOn } from '../answers/question.js';
import { endOfPersonDay } from '../person-time.js';
import { SyncEngine } from '../sync.js';
import type { InboxCard } from '../types.js';
import { askCard, dayIn, item, LAST, plan, TUESDAY } from './fixtures/answers.js';
import { at, cleanUp, fakeT3, startInbox, type Inbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

/** Dusk on the computer whose T3 asks, with a plan that can read. */
async function laptop(over: Partial<InboxCard> = {}, withPlan = true) {
  const t3 = await fakeT3('laptop', 'Accept A, B and C');
  const reads = plan();
  // The history here holds no thread, and a read of it would take the card for one of a thread that is gone.
  vi.spyOn(SyncEngine.prototype, 'weighAgain').mockReturnValue();
  const inbox = await startInbox(t3, { own: true, ...(withPlan ? { readAnswer: reads.readAnswer } : {}) });
  const { card } = inbox.store.upsertCard(askCard({ askMessageId: t3.askId, askCreatedAt: at(2), ...over }));
  return { t3, inbox, reads, ...about(inbox, card.id) };
}

function about(inbox: Inbox, id: string) {
  const url = `/api/cards/${encodeURIComponent(id)}`;
  const now = () => inbox.store.getCardById(id)!;
  const answered = () => Object.entries((now().metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined)?.items ?? {})
    .map(([index, { choice, text, by }]) => [Number(index) + 1, by ?? choice, text]);
  const reply = (message: string, more: object = {}) =>
    inbox.post(`${url}/reply`, { message, clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, ...more });
  const press = (index: number, choice: 'approve' | 'override' | 'hold', waitedMs?: number, more: object = {}) => inbox.post(`${url}/decide`, {
    decisions: [{ index, choice, expectedAsk: now().items[index].ask, ...(choice === 'override' ? { overrideText: 'no' } : {}), ...more }],
    clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, waitedMs });
  /** Presses Defer on the first item and types this below, in one message. */
  const defersAndTypes = (note: string) => inbox.post(`${url}/decide`, { decisions: [{ index: 0, choice: 'hold', expectedAsk: now().items[0].ask }],
    note, clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId });
  /** Presses these, one for each item by its number, and types `note` below, in one message. */
  const pressAll = (choices: Record<number, object>, note = '', more: object = {}) => inbox.post(`${url}/decide`, {
    decisions: Object.entries(choices).map(([number, choice]) => ({ index: Number(number) - 1, expectedAsk: now().items[Number(number) - 1].ask, ...choice })),
    ...(note ? { note } : {}), clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId, waitedMs: 0, ...more });
  /** The card as a page gets it. */
  const shown = async () => (await inbox.app.inject('/api/snapshot')).json().cards.find((card: InboxCard) => card.id === id) as InboxCard;
  /** Undo, as the page sends it. */
  const undo = () => inbox.app.inject({ method: 'POST', url: '/api/cards/batch-restore', payload: { entries: [{
    id, status: 'open', expectedStatus: 'done', expectedResolutionNote: now().resolutionNote, expectedAskMessageId: now().askMessageId }] } });
  const closedBy = () => (now().metadata.closedByWords as ClosedByWords | undefined)?.words;
  /** The day that the person gave each item, as its row says it. */
  const days = () => now().items.map(({ needed }) => (needed?.saidBy === 'person' ? needed.day : null));
  /** Gives an item its old day back, as the page asks for it. */
  const undoMove = async (index: number, over: object = {}) => {
    const { day, messageId } = now().items[index].needed ?? {};
    const res = await inbox.app.inject({ method: 'POST', url: `${url}/undo-move`, payload: { index, day, messageId, ...over } });
    return { status: res.statusCode, ...res.json() };
  };
  /** The words that keep the card open, as the page says them, and Undo beside them. */
  const keptBy = async () => (await shown()).keptBy?.quote;
  const movedNothing = async (messageId: unknown) => (await inbox.app.inject({ method: 'POST', url: `${url}/undo-move`, payload: { messageId } })).statusCode;
  return { id, now, answered, reply, press, pressAll, defersAndTypes, shown, undo, closedBy, days, undoMove, keptBy, movedNothing };
}
const soon = (check: () => void) => vi.waitFor(check, { timeout: 3000 });

it('takes a day off an item also when only the reading of the ask found it in the words of the person', async () => {
  const { inbox, id, now, days, undoMove } = await laptop();
  const { askMessageId, items } = now();
  const needed = { day: '2026-12-29', at: null, is: 'by', quote: 'Move it to Tuesday', messageId: 'moved', saidBy: 'person', itemHash: hashDecisionItem(items[0]), deadlinePkt: '29 Dec', deadlineAt: endOfPersonDay('2026-12-29') };
  inbox.store.updateCardMetadata(id, { ...now().metadata, askRead: { askMessageId, at: at(3), by: 'Haiku 5.5', needsYou: true, needed: { 0: needed } } });
  expect(days()).toEqual(['2026-12-29', null, null]);
  expect(await undoMove(0)).toMatchObject({ status: 200, ok: true });
  expect(now().items).toEqual(items);
});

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

  it('takes no words of the agent for an earlier answer, so that the person can still say another one', async () => {
    const { inbox, id, reads, reply, now } = await laptop();
    const { askMessageId, items } = now();
    const fold = { choice: 'override' as const, text: 'A, B and C are in.', answeredAt: at(3), itemHash: hashDecisionItem(items[0]), itemNumber: 1, by: 'words' as const, whose: 'agent' as const, said: 'later' };
    inbox.store.updateCardMetadata(id, { ...now().metadata, answeredDecisions: { askMessageId, items: { 0: fold }, revisions: { 0: at(3) } } });
    await reply('Who decided that? Leave B out.', { markDone: false });
    expect(reads.asked[0].question.items).toMatchObject([{ number: 1, settledBy: null }, { number: 2, settledBy: null }, { number: 3, settledBy: null }]);
  });

  it('closes the card with the last item, and Undo takes back what those words settled', async () => {
    const { inbox, t3, reads, reply, now, answered, undo, closedBy } = await laptop();
    await reply('accept on all', { markDone: false });
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toHaveLength(1));
    await reply('send it, and I am signed in', { markDone: false });
    // What is settled goes along as such, so that the person can take it back.
    expect(reads.asked[1].question).toMatchObject({ before: ['accept on all'], items: [
      { number: 1, settledBy: 'accept on all' }, { number: 2, settledBy: null }, { number: 3, settledBy: null }] });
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

  it('leaves all of a card with several open items open when no plan can read, as the word rules do', async () => {
    const { inbox, reads, reply, now, answered } = await laptop({ kind: 'decision' });
    expect(await reply('accept on all')).toMatchObject({ status: 200, keptOpen: true });
    expect(inbox.answers.readingOf(now())).toBeTruthy();
    reads.asked[0].answer(null);
    await soon(() => expect(inbox.answers.readingOf(now())).toBeUndefined());
    const without = await laptop({ kind: 'decision' }, false);
    expect(await without.reply('accept on all')).toMatchObject({ status: 200, keptOpen: true });
    for (const one of [{ now, answered }, without]) expect([one.now().status, one.answered()]).toEqual(['open', []]);
  });

  it('has the word rules close a card once no plan can read, where all but one item is about a draft that went out', async () => {
    const { inbox, t3, reads, reply, now, undo, closedBy } = await laptop({ kind: 'decision', items: [item('Which colour for the button?'), item('Shall I send the draft?')] });
    inbox.store.upsertCommsItem({ id: 'draft-1', workspace: 'general', channel: 'Mail', direction: 'outbound_draft', state: 'approved', contact: 'Dana Reyes',
      subject: '', preview: 'Hello', fullText: 'Hello', sourceFile: null, sourceMessageId: t3.askId, threadId: 'thread-1', threadLink: null, createdAt: at(2), updatedAt: at(2) });
    expect(await reply('the blue one')).toMatchObject({ status: 200, keptOpen: true });
    expect(now().status).toBe('open');
    reads.asked[0].answer(null);
    // It leaves some time after the press, so the page says which words closed it, with Undo.
    await soon(() => expect(now()).toMatchObject({ status: 'done', resolutionNote: 'the blue one', metadata: {
      closedByWords: { words: 'the blue one', said: t3.answerIds()[0], at: expect.any(String) } } }));
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect(now()).toMatchObject({ status: 'open' });
    expect(closedBy()).toBeUndefined();
  });

  it('settles one item after the other also on a card that has a message to somebody among them', async () => {
    const { reads, reply, now, answered } = await laptop({ kind: 'outbound_draft', items: [item('Send the email to the client'), item('Pick a colour')] });
    expect(await reply('take the blue one')).toMatchObject({ status: 200, keptOpen: true });
    reads.says({ 2: 'take the blue one' });
    await soon(() => expect(answered()).toEqual([[2, 'words', 'take the blue one']]));
    expect(now().status).toBe('open');
    await reply('1. Done.');
    await soon(() => expect(now().status).toBe('done'));
    expect(reads.asked).toHaveLength(1);
  });

  it('is not asked about a confirmed draft, a draft at all, or a card of no agent', async () => {
    const { reads, reply } = await laptop({ kind: 'outbound_draft', items: [] });
    await reply('Make it shorter');
    expect(reads.asked).toHaveLength(0);
  });
});

const FIVE = ['Which colour?', 'Rename the folder?', 'Which day?', 'Keep the logo?', 'How many seats?'];
const LINES = ['1. blue', '2. yes', '3. Tuesday', '4. no', '5. 12'];
const TASKS = ['Call the bank about the new card', 'Sign the lease of the hall', 'Pay the deposit for the band'];
const MOVED = ['1. Move to Tuesday next week.', '2. Move to Tuesday next week.', `3. Move to ${LAST}.`];
/** What a plan reads in the first two lines. */
const TO_TUESDAY = Object.fromEntries([1, 2].map((number) => [number, { words: 'Move to Tuesday next week.', day: TUESDAY }]));

describe('Lines with the numbers of the items', () => {
  const ASKED = { kind: 'decision' as const, items: FIVE.map((ask) => item(ask)) };

  it.each([true, false])('closes the only question on delivery of a numbered reply without a button, with a plan: %s', async (withPlan) => {
    const { reads, reply, now } = await laptop({ kind: 'decision', items: [item('Which colour?')] }, withPlan);
    expect(await reply('1. blue', { markDone: true })).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    expect(reads.asked).toHaveLength(0);
  });

  it.each([['a plan can read', true], ['none can', false]])('close the card as soon as T3 has them, where %s, and Undo brings it back', async (_plan, withPlan) => {
    const { t3, reads, reply, now, answered, closedBy, undo } = await laptop(ASKED, withPlan);
    expect(await reply(LINES.join('\n'))).toMatchObject({ status: 200, keptOpen: true });
    await soon(() => expect(now().status).toBe('done'));
    expect(answered()).toEqual([[1, 'words', 'blue'], [2, 'words', 'yes'], [3, 'words', 'Tuesday'], [4, 'words', 'no'], [5, 'words', '12']]);
    expect(closedBy()).toBe(LINES.join('\n'));
    expect(t3.answers()).toHaveLength(1);
    expect(reads.asked).toHaveLength(0);
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect([now().status, answered()]).toEqual(['open', []]);
  });

  it('settle nothing when they did not reach the agent', async () => {
    const { t3, reply, now, answered } = await laptop(ASKED);
    t3.state.next = 'refused';
    expect((await reply(LINES.join('\n'))).status).not.toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect([now().status, answered()]).toEqual(['open', []]);
  });

  it('count together with the buttons for other items, and more than one for the same item', async () => {
    const { t3, reads, defersAndTypes, now, answered } = await laptop(ASKED);
    expect(await defersAndTypes('2. yes\n3. later')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toEqual([expect.stringMatching(/\n1\. Not now\. Do not act on this yet\.\n\n2\. yes\n3\. later$/)]);
    expect(answered()).toEqual([[2, 'override', 'yes']]);
    expect(await defersAndTypes('1. blue\n3. Tuesday\n4. no\n5. 12')).toMatchObject({ status: 200, allResolved: true });
    expect(t3.answers()[1]).toMatch(/\n\n1\. blue\n3\. Tuesday\n4\. no\n5\. 12$/);
    expect(t3.answers()[1]).not.toContain('Not now');
    expect(now().status).toBe('done');
    // Only a plan can say what "later" is. Nobody has to read anything for the first item, which the button puts off.
    expect(reads.asked.map(({ question }) => question.items.map(({ number }) => number))).toEqual([[3, 4, 5]]);
  });

  it('count more than a button also when they ask something or put the item off, and leave it open then', async () => {
    const { t3, inbox, id, now, answered } = await laptop(ASKED);
    const approves = (note: string) => inbox.post(`/api/cards/${encodeURIComponent(id)}/decide`, { note, clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId,
      decisions: [{ index: 0, choice: 'override', overrideText: 'red', expectedAsk: FIVE[0], expectedPriorAnsweredAt: now().metadata.answeredDecisions
        ? (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions?.[0] ?? null : null }] });
    expect(await approves('1. which one is cheaper?')).toMatchObject({ status: 200, allResolved: false });
    expect(await approves('1. wait, not yet')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toEqual([expect.stringMatching(/\n\n1\. which one is cheaper\?$/), expect.stringMatching(/\n\n1\. wait, not yet$/)]);
    expect(t3.answers().join()).not.toContain('red');
    expect([now().status, answered()]).toEqual(['open', []]);
    // Any other text says nothing against the button.
    expect(await approves('Take your time.\n1. blue')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()[2]).toMatch(/\n1\. Answer: red\n\nTake your time\.\n1\. blue$/);
    expect(answered()).toEqual([[1, 'override', 'red']]);
  });
});

describe('An item that the person moves to another day', () => {
  // The agent wants the first one today, and calls it urgent.
  const today = new Date(Date.now() + 60_000).toISOString();
  const DUE = { kind: 'decision' as const, items: TASKS.map((ask, index) => ({ ...item(ask), ...(index ? {} : { deadlinePkt: 'today', deadlineAt: today, priority: 'urgent' as const }) })) };

  it('stands under that day and is not due before, with the words as they were typed, until Undo', async () => {
    const { t3, reads, reply, now, days, undoMove, shown } = await laptop(DUE);
    const before = now();
    expect(await reply(MOVED.join('\n'))).toMatchObject({ status: 200, keptOpen: true });
    expect(t3.answers()[0].split('\n').slice(-3)).toEqual(MOVED);
    reads.says({}, { moved: TO_TUESDAY });
    await soon(() => expect(days()).toEqual([TUESDAY, TUESDAY, LAST]));
    const [first, , third] = (await shown()).items;
    expect(first).toMatchObject({ deadlineAt: endOfPersonDay(TUESDAY), deadlinePkt: expect.stringMatching(/^\d{1,2} [A-Z][a-z]{2}$/), needed: {
      day: TUESDAY, at: null, is: 'from', quote: 'Move to Tuesday next week.', messageId: t3.answerIds()[0], saidBy: 'person' } });
    expect(third).toMatchObject({ deadlineAt: endOfPersonDay(LAST) });
    expect(await shown()).toMatchObject({ status: 'open', dueAt: endOfPersonDay(TUESDAY) });

    // Undo names the move that the person sees. Another one stays.
    expect(await undoMove(0, { day: LAST })).toMatchObject({ status: 409 });
    expect(await undoMove(0, { messageId: 'another' })).toMatchObject({ status: 409 });
    expect(await undoMove(0)).toMatchObject({ status: 200, ok: true, snapshot: { cards: expect.any(Array) } });
    expect(days()).toEqual([null, TUESDAY, LAST]);
    expect(now().items[0]).toEqual(before.items[0]);
    expect(now().dueAt).toBe(today);
    expect(await undoMove(0, { day: TUESDAY, messageId: t3.answerIds()[0] })).toMatchObject({ status: 409 });
    expect(t3.answers()).toHaveLength(1);
  });

  it('has a time only when they name one, stays put off for a Hold, and an answer ends it', async () => {
    const { reads, reply, press, now, days, answered } = await laptop(DUE);
    await reply('the first one on Tuesday next week at 09:30, and the hall is signed');
    reads.says({ 2: 'the hall is signed' }, { moved: { 1: { words: 'on Tuesday next week at 09:30', day: TUESDAY, time: '09:30' } } });
    await soon(() => expect(days()).toEqual([TUESDAY, null, null]));
    expect(answered()).toEqual([[2, 'words', 'the hall is signed']]);
    const at = new Date(momentOn(TUESDAY, '09:30')).toISOString();
    expect(now().items[0]).toMatchObject({ deadlineAt: at, deadlinePkt: expect.stringMatching(/ 09:30$/), needed: { at } });
    expect(await press(0, 'hold', 0)).toMatchObject({ status: 200 });
    expect(days()).toEqual([TUESDAY, null, null]);
    const { revisions } = now().metadata.answeredDecisions as StoredAnsweredDecisionsState;
    expect(await press(0, 'override', 0, { expectedPriorAnsweredAt: revisions![0] })).toMatchObject({ status: 200 });
    expect(days()).toEqual([null, null, null]);
    expect(answered().map(([number]) => number)).toEqual([1, 2]);
  });

  it('gets its day from the button "Not now" too, with the same Undo, and an answer or "Without a day" takes it off', async () => {
    const { t3, reads, press, now, days, answered, undoMove, shown } = await laptop(DUE);
    const revision = () => (now().metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined)?.revisions?.[0] ?? null;
    const holds = (until?: string | null) => press(0, 'hold', 0, { until, expectedPriorAnsweredAt: revision() });
    expect(await holds(TUESDAY)).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toEqual([expect.stringMatching(new RegExp(`\\n1\\. ${putOffWords(TUESDAY)}$`))]);
    expect(days()).toEqual([TUESDAY, null, null]);
    expect((await shown()).items[0]).toMatchObject({ deadlineAt: endOfPersonDay(TUESDAY), needed: {
      day: TUESDAY, at: null, is: 'from', quote: '', messageId: null, saidBy: 'person' } });
    // The others have no date, so nothing on the card presses any more.
    expect(now()).toMatchObject({ status: 'open', dueAt: null, priority: 'normal' });

    expect(await undoMove(0)).toMatchObject({ status: 200, ok: true });
    expect([days(), now().items[0].deadlineAt]).toEqual([[null, null, null], today]);
    // A page from before this knows of no day, and changes none.
    expect(await holds(LAST)).toMatchObject({ status: 200 });
    expect(await holds()).toMatchObject({ status: 200 });
    expect(days()).toEqual([LAST, null, null]);
    expect(await holds(dayIn(-1))).toMatchObject({ status: 400, error: 'Pick another day for question 1. That one is over, or more than a year away.' });
    expect(await holds('Tuesday')).toMatchObject({ status: 400 });
    expect(days()).toEqual([LAST, null, null]);
    expect(await holds(null)).toMatchObject({ status: 200 });
    expect(days()).toEqual([null, null, null]);
    expect(await holds(TUESDAY)).toMatchObject({ status: 200 });
    expect(await press(0, 'override', 0, { expectedPriorAnsweredAt: revision() })).toMatchObject({ status: 200 });
    expect([days(), answered().map(([number]) => number)]).toEqual([[null, null, null], [1]]);
    expect(reads.asked).toHaveLength(0);
  });

  it('loses the day of the button when its message leaves the queue of T3 before the agent has it, unless a later press gave the same, and has it once more when the agent gets it', async () => {
    const { t3, inbox, press, now, days } = await laptop(DUE);
    const state = () => now().metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined;
    const holds = () => press(0, 'hold', 0, { until: TUESDAY, expectedPriorAnsweredAt: state()?.revisions?.[0] ?? null });
    const gone = (place: number) => inbox.answers.gone('thread-1', t3.answerIds()[place]);
    expect(await holds()).toMatchObject({ status: 200 });
    expect([days(), Object.keys(state()!.held!)]).toEqual([[TUESDAY, null, null], ['0']]);
    gone(0);
    // The agent has heard of no "Not now", so the card does not say so either.
    expect([days(), Object.keys(state()!.held ?? {})]).toEqual([[null, null, null], []]);
    // It went from the queue into the run that was under way.
    inbox.answers.reached('thread-1', [t3.answerIds()[0]]);
    expect(days()).toEqual([TUESDAY, null, null]);
    expect(await holds()).toMatchObject({ status: 200 });
    gone(0);
    expect(days()).toEqual([TUESDAY, null, null]);
    gone(1);
    expect(days()).toEqual([null, null, null]);
  });

  it('stays as it was for a day that is over or that no calendar has, and for words that nobody wrote', async () => {
    const { reads, reply, days, now, shown } = await laptop(DUE);
    for (const move of [{ words: 'move the first one', day: dayIn(-1) }, { words: 'move the first one', day: '2027-02-31' }, { words: 'move the first one', day: '' },
      { words: 'move the first one', day: dayIn(400) }, { words: 'on Friday', day: TUESDAY }]) {
      await reply('move the first one, tomorrow or so', { markDone: false });
      reads.says({}, { moved: { 1: move } });
      await vi.waitFor(async () => expect(await shown()).not.toHaveProperty('reading'));
      expect([now().status, days()]).toEqual(['open', [null, null, null]]);
    }
  });

  it('opens again under its day when the person had answered it', async () => {
    const { reads, reply, now, days, answered } = await laptop(DUE);
    await reply('all three are done');
    reads.says({ 1: 'all three are done', 2: 'all three are done', 3: 'all three are done' });
    await soon(() => expect(now().status).toBe('done'));
    await reply('sorry, move the first one to Tuesday');
    reads.says({}, { rest: 'unsure', moved: { 1: { words: 'move the first one to Tuesday', day: TUESDAY } } });
    await soon(() => expect(now().status).toBe('open'));
    expect(days()).toEqual([TUESDAY, null, null]);
    expect(answered().map(([number]) => number)).toEqual([2, 3]);
  });

  const PLANS = [['a plan can read', true], ['none can', false]] as const;

  it.each(PLANS)('goes there by words without its number beside a button for another one, where %s', async (_plan, withPlan) => {
    const { t3, inbox, reads, pressAll, now, days, answered } = await laptop(DUE, withPlan);
    expect(await pressAll({ 1: { choice: 'done' } }, 'Move the others to Tuesday next week.')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toEqual([expect.stringMatching(/\n1\. Done\.\n\nMove the others to Tuesday next week\.$/)]);
    // The button has answered the first one, and only a move can take that back.
    expect(reads.asked.map(({ question }) => question.items.map(({ number, settledBy }) => [number, settledBy]))).toEqual(withPlan ? [[[1, 'I did it.'], [2, null], [3, null]]] : []);
    const words = 'Move the others to Tuesday next week.';
    if (withPlan) reads.says({}, { moved: { 2: { words, day: TUESDAY }, 3: { words, day: TUESDAY } } });
    await soon(() => expect(days()).toEqual(withPlan ? [null, TUESDAY, TUESDAY] : [null, null, null]));
    expect([now().status, answered().map(([number, by]) => [number, by])]).toEqual(['open', [[1, 'done']]]);
    expect(inbox.answers.isPutOff(now())).toBe(true);
  });

  it('gets words beside a button read for what is still open, and for no more', async () => {
    const { reads, pressAll, now, days, answered } = await laptop(DUE);
    const asked = () => reads.asked.map(({ question }) => question.items.map(({ number }) => number));
    expect(await pressAll({ 1: { choice: 'done' } }, 'And the hall is signed, thanks.')).toMatchObject({ status: 200, allResolved: false });
    reads.says({ 2: 'the hall is signed' });
    await soon(() => expect(answered().map(([number, by]) => [number, by])).toEqual([[1, 'done'], [2, 'words']]));
    // What goes on Hold can get its day from the same message. Any other words are not for it.
    expect(await pressAll({ 3: { choice: 'hold' } }, 'Take your time.')).toMatchObject({ status: 200 });
    expect(asked()).toEqual([[2, 3]]);
    const { revisions } = now().metadata.answeredDecisions as StoredAnsweredDecisionsState;
    expect(await pressAll({ 3: { choice: 'hold', expectedPriorAnsweredAt: revisions![2] } }, 'Move it to Tuesday next week.')).toMatchObject({ status: 200 });
    reads.says({}, { rest: 'unsure', moved: { 3: { words: 'Move it to Tuesday next week.', day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([null, null, TUESDAY]));
    expect(asked()).toEqual([[2, 3], [2, 3]]);
    // With the last answer nothing is left to be read.
    expect(await pressAll({ 3: { choice: 'done', expectedPriorAnsweredAt: (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions![2] } }, 'That was all.'))
      .toMatchObject({ status: 200, allResolved: true });
    expect([now().status, reads.asked.length]).toEqual(['done', 2]);
  });

  it.each(PLANS)('goes there by an answer typed on the item itself, which stays open, where %s', async (_plan, withPlan) => {
    const { t3, inbox, reads, pressAll, now, days, answered } = await laptop(DUE, withPlan);
    const types = (overrideText: string, more: object = {}) => ({ choice: 'override', overrideText, ...more });
    expect(await pressAll({ 1: types('Move to Tuesday next week'), 2: { choice: 'done' }, 3: types(`Move it to ${LAST}`) })).toMatchObject({ status: 200, allResolved: false });
    // Every Dusk that reads the thread sees a move by its first word.
    expect(t3.answers()[0].split('\n').slice(-3)).toEqual(['1. Move to Tuesday next week', '2. Done.', `3. Move it to ${LAST}`]);
    expect(reads.asked.map(({ question }) => question.items.map(({ number }) => number))).toEqual(withPlan ? [[1, 3]] : []);
    if (withPlan) reads.says({}, { moved: { 1: { words: 'Move to Tuesday next week', day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([withPlan ? TUESDAY : null, null, LAST]));
    expect([now().status, answered().map(([number, by]) => [number, by])]).toEqual(['open', [[2, 'done']]]);
    expect(inbox.answers.isPutOff(now())).toBe(true);
    // It takes back an answer that the item had, and the card stays for it.
    const revision = (index: number) => (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions![index];
    expect(await pressAll({ 1: types('called them', { expectedPriorAnsweredAt: revision(0) }) })).toMatchObject({ status: 200, allResolved: false });
    expect(await pressAll({ 1: types('Please move it to Tuesday next week.', { expectedPriorAnsweredAt: revision(0) }), 3: { choice: 'done', expectedPriorAnsweredAt: revision(2) } }))
      .toMatchObject({ status: 200, allResolved: false });
    if (withPlan) reads.says({}, { moved: { 1: { words: 'Please move it to Tuesday next week.', day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([withPlan ? TUESDAY : null, null, null]));
    expect([now().status, answered().map(([number]) => number)]).toEqual(['open', [2, 3]]);
  });

  it.each([['one item', { ...DUE, items: DUE.items.slice(0, 1) }], ['nothing but a message to somebody', { kind: 'outbound_draft' as const, items: [item('Reply to Dana Reyes about the offer')] }]])(
    'stays for a card with %s too, where the word rules would close it', async (_what, over) => {
      for (const withPlan of [true, false]) {
        const { reads, reply, now, days } = await laptop(over, withPlan);
        expect(await reply('Move it to Tuesday next week')).toMatchObject({ status: 200, keptOpen: true });
        if (withPlan) reads.says({}, { moved: { 1: { words: 'Move it to Tuesday next week', day: TUESDAY } } });
        await soon(() => expect(days()).toEqual([withPlan ? TUESDAY : null]));
        expect(now().status).toBe('open');
      }
    });
});

describe('Words that move something, beside a button', () => {
  const [ONE, TWO] = [1, 2].map((count) => ({ kind: 'decision' as const, items: TASKS.slice(0, count).map((ask) => item(ask)) }));
  const STANDUP = 'Move the standup to Friday too.';
  const types = (overrideText: string) => ({ choice: 'override', overrideText });
  const revisionOf = (card: InboxCard, index: number) => (card.metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions![index];
  const byButton = (answered: unknown[][]) => answered.map(([number, by]) => [number, by]);

  it('leave the press on the only item as it is, and a plan says whether they move that one', async () => {
    const { t3, reads, pressAll, now, answered, days, closedBy, shown, undo } = await laptop(ONE);
    expect(await pressAll({ 1: { choice: 'done' } }, STANDUP)).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toEqual([expect.stringMatching(/^I did it\.\n\nMove the standup to Friday too\.$/)]);
    // The agent has the answer. The card waits for the words, and says so.
    expect([now().status, byButton(answered())]).toEqual(['open', [[1, 'done']]]);
    expect((await shown()).reading?.since).toBeTruthy();
    expect(reads.asked.map(({ question }) => question.items)).toEqual([[expect.objectContaining({ number: 1, settledBy: 'I did it.' })]]);
    reads.says({});
    await soon(() => expect(now().status).toBe('done'));
    expect([closedBy(), byButton(answered()), days()]).toEqual([expect.stringContaining(STANDUP), [[1, 'done']], [null]]);
    expect(t3.answers()).toHaveLength(1);
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect([now().status, await shown()]).toEqual(['open', expect.not.objectContaining({ keptBy: expect.anything() })]);
  });

  it('move it when the plan says so, and take the answer of the button back', async () => {
    const { reads, pressAll, now, answered, days } = await laptop(ONE);
    await pressAll({ 1: types('Fine') }, 'Move this call to Tuesday next week though.');
    reads.says({}, { moved: { 1: { words: 'Move this call to Tuesday next week', day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([TUESDAY]));
    expect([now().status, answered()]).toEqual(['open', []]);
  });

  it.each([['no plan can read', false], ['the plan has no answer', true]])('close with the button on the only item where %s', async (_plan, withPlan) => {
    const { t3, inbox, reads, pressAll, now, answered } = await laptop(ONE, withPlan);
    expect(await pressAll({ 1: { choice: 'done' } }, STANDUP)).toMatchObject({ status: 200, allResolved: !withPlan });
    if (withPlan) reads.asked[0].answer(null);
    await soon(() => expect(now()).toMatchObject({ status: 'done', resolvedAt: inbox.store.replyByMessage('thread-1', t3.answerIds()[0])!.sentAt }));
    expect([byButton(answered()), inbox.answers.isPutOff(now())]).toEqual([[[1, 'done']], false]);
  });

  it.each([['a plan can read', true], ['none can', false]])('move the only item when they say no more than that, and the press goes out all the same, where %s', async (_plan, withPlan) => {
    const { t3, inbox, reads, pressAll, now, answered, days } = await laptop(ONE, withPlan);
    expect(await pressAll({ 1: { choice: 'done' } }, 'Move it to Tuesday next week.')).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()[0]).toMatch(/^I did it\.\n\nMove it to Tuesday next week\.$/);
    if (withPlan) reads.says({}, { moved: { 1: { words: 'Move it to Tuesday next week.', day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([withPlan ? TUESDAY : null]));
    expect([now().status, answered(), inbox.answers.isPutOff(now())]).toEqual(['open', [], true]);
    // An exact date needs no plan, also below "Not now".
    expect(await pressAll({ 1: { choice: 'hold', expectedPriorAnsweredAt: revisionOf(now(), 0) } }, `Move it to ${LAST}.`)).toMatchObject({ status: 200 });
    expect(t3.answers()[1]).toMatch(/^Not now\. Do not act on this yet\.\n\nMove it to /);
    if (withPlan) reads.says({}, { rest: 'unsure' });
    await soon(() => expect(days()).toEqual([LAST]));
  });

  it.each([['the plan says so', true], ['there is no plan, and it says why', false]])('bring back an item that was answered before, when the last button is pressed and %s', async (_plan, withPlan) => {
    const { t3, reads, pressAll, now, answered, days, keptBy, movedNothing } = await laptop(TWO, withPlan);
    await pressAll({ 1: { choice: 'done' } });
    const words = 'Move the first one to Tuesday after all.';
    expect(await pressAll({ 2: { choice: 'done' } }, words)).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()[1]).toMatch(/^2\. Done\.\n\nMove the first one to Tuesday after all\.$/);
    expect([now().status, byButton(answered())]).toEqual(['open', [[1, 'done'], [2, 'done']]]);
    if (withPlan) {
      expect(reads.asked.map(({ question }) => question.items.map(({ number, settledBy }) => [number, settledBy]))).toEqual([[[1, 'I did it.'], [2, 'I did it.']]]);
      reads.says({}, { moved: { 1: { words, day: TUESDAY } } });
      await soon(() => expect(days()).toEqual([TUESDAY, null]));
      expect([now().status, byButton(answered())]).toEqual(['open', [[2, 'done']]]);
      return;
    }
    expect(await keptBy()).toBe(words);
    // They moved nothing, so the card closes with the buttons.
    expect([await movedNothing('another'), await movedNothing(t3.answerIds()[1])]).toEqual([409, 200]);
    expect([now().status, byButton(answered())]).toEqual(['done', [[1, 'done'], [2, 'done']]]);
    expect(t3.answers()).toHaveLength(2);
  });

  it('close the card when the plan finds that they move nothing of it, and change no answer otherwise', async () => {
    const { reads, pressAll, now, answered, closedBy } = await laptop(TWO);
    await pressAll({ 1: { choice: 'done' } });
    await pressAll({ 2: { choice: 'done' } }, STANDUP);
    // Only a move takes back what a button answered.
    reads.says({ 2: 'Done' }, { again: [1] });
    await soon(() => expect(now().status).toBe('done'));
    expect([closedBy(), byButton(answered())]).toEqual([expect.stringContaining(STANDUP), [[1, 'done'], [2, 'done']]]);
  });

  it.each([['a plan can read', true], ['none can', false]])('count in a later line of an answer for something else, where %s', async (_plan, withPlan) => {
    const { t3, reads, pressAll, now, answered, shown } = await laptop(TWO, withPlan);
    expect(await pressAll({ 1: types('Yes, go ahead.\nMove the standup to Friday.') })).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()[0]).toMatch(/\n1\. Answer: Yes, go ahead\.\nMove the standup to Friday\.$/);
    expect(byButton(answered())).toEqual([[1, 'override']]);
    if (withPlan) reads.says({});
    await vi.waitFor(async () => expect(await shown()).not.toHaveProperty('reading'));
    expect([now().status, byButton(answered())]).toEqual(['open', [[1, 'override']]]);
    // Its first line, or one that says no more than that, moves the item itself.
    await pressAll({ 2: types('Not this week.\nMove it to Tuesday next week.') });
    expect(t3.answers()[1]).toMatch(/^2\. Not this week\.\nMove it to Tuesday next week\.$/);
    expect([now().status, byButton(answered())]).toEqual(['open', [[1, 'override']]]);
  });
});

describe('Words that move something beside a button, and what keeps the card open', () => {
  const TWO = { kind: 'decision' as const, items: TASKS.slice(0, 2).map((ask) => item(ask)) };
  const ONE = { ...TWO, items: TWO.items.slice(0, 1) };
  const STANDUP = 'Move the standup to Friday too.';

  it('are shown when the day stands in the line below, and Undo closes the card', async () => {
    const { t3, pressAll, now, keptBy, movedNothing } = await laptop(TWO, false);
    await pressAll({ 1: { choice: 'done' } });
    const words = 'Move the first one, please.\nTuesday next week is fine.';
    expect(await pressAll({ 2: { choice: 'done' } }, words)).toMatchObject({ status: 200, allResolved: false });
    expect([now().status, await keptBy()]).toEqual(['open', words]);
    expect([await movedNothing(t3.answerIds()[1]), now().status]).toEqual([200, 'done']);
  });

  it('are shown when they are typed on one of several items with the day in the line below, and keep the ask put off', async () => {
    const { inbox, pressAll, now, answered, keptBy } = await laptop(TWO, false);
    const words = 'Move this one, please.\nTuesday next week is fine.';
    expect(await pressAll({ 1: { choice: 'done' }, 2: { choice: 'override', overrideText: words } })).toMatchObject({ status: 200, allResolved: false });
    expect([await keptBy(), inbox.answers.isPutOff(now()), answered().map(([number]) => number)]).toEqual([words, true, [1]]);
  });

  it('are the answer to the item they were typed on where no plan can read them, once Undo says that they move nothing', async () => {
    const { t3, pressAll, now, answered, keptBy, movedNothing } = await laptop(TWO, false);
    const words = "Move the file to tomorrow's folder.";
    await pressAll({ 1: { choice: 'done' }, 2: { choice: 'override', overrideText: words } });
    await vi.waitFor(async () => expect(await keptBy()).toBe(words));
    expect(await movedNothing(t3.answerIds()[0])).toBe(200);
    expect([now().status, answered()]).toEqual(['done', [[1, 'done', 'I did it.'], [2, 'words', words]]]);
  });

  it('keep the card in a line with the number of an item that was answered before, until a plan has read them', async () => {
    const { reads, pressAll, now, answered, days } = await laptop(TWO);
    await pressAll({ 1: { choice: 'done' } });
    expect(await pressAll({ 2: { choice: 'done' } }, '1. Move to Tuesday next week.')).toMatchObject({ status: 200, allResolved: false });
    expect(now().status).toBe('open');
    reads.says({}, { moved: { 1: { words: 'Move to Tuesday next week.', day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([TUESDAY, null]));
    expect([now().status, answered().map(([number]) => number)]).toEqual(['open', [2]]);
  });

  it('are read for an answered item too when a line after "it" moves that one', async () => {
    const { reads, pressAll } = await laptop(TWO);
    await pressAll({ 1: { choice: 'done' } });
    await pressAll({ 2: { choice: 'hold' } }, 'Move it to Tuesday next week.\nMove the first one to Friday.');
    expect(reads.asked.map(({ question }) => question.items.map(({ number }) => number))).toEqual([[1, 2]]);
  });

  it('move an item that a button had answered before they were written, also when both waited for a connection', async () => {
    const { reads, pressAll, reply, days, answered } = await laptop(TWO);
    await pressAll({ 1: { choice: 'done' } }, '', { waitedMs: 300_000 });
    const words = 'Move the first one to Tuesday after all.';
    await reply(words, { waitedMs: 120_000 });
    reads.says({}, { moved: { 1: { words, day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([TUESDAY, null]));
    expect(answered()).toEqual([]);
  });

  it('take back no press that the person made after them, also when both waited for a connection', async () => {
    const { reads, pressAll, reply, now, answered, shown } = await laptop(TWO);
    const revision = () => (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions![0];
    await reply('The first one is done.', { waitedMs: 500_000, markDone: false });
    reads.says({ 1: 'The first one is done.' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'The first one is done.']]));
    await reply('No, it is not.', { waitedMs: 400_000, markDone: false });
    expect(await pressAll({ 1: { choice: 'done', expectedPriorAnsweredAt: revision() } }, '', { waitedMs: 300_000 })).toMatchObject({ status: 200 });
    reads.says({}, { again: [1] });
    await vi.waitFor(async () => expect(await shown()).not.toHaveProperty('reading'));
    expect(answered().map(([number, by]) => [number, by])).toEqual([[1, 'done']]);
  });

  it('leave the card to the message behind them when one still waits on the page', async () => {
    const { reads, pressAll, now, reply, shown } = await laptop(ONE);
    await pressAll({ 1: { choice: 'done' } }, STANDUP, { markDone: false });
    reads.asked[0].answer(null);
    await vi.waitFor(async () => expect(await shown()).not.toHaveProperty('reading'));
    expect(now().status).toBe('open');
    expect(await reply('And thank you.')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
  });

  it('are shown no more once later words gave the item its day', async () => {
    const { reply, days, keptBy } = await laptop(ONE, false);
    await reply('Move it to Tuesday next week.');
    await vi.waitFor(async () => expect(await keptBy()).toBe('Move it to Tuesday next week.'));
    await reply(`Move it to ${LAST}.`);
    await soon(() => expect(days()).toEqual([LAST]));
    expect(await keptBy()).toBeUndefined();
  });

  it('are no answer to an item that the button was not for, or that it put off', async () => {
    for (const [over, choice, answers] of [[TWO, 'done', [1]], [ONE, 'hold', []]] as const) {
      const { t3, pressAll, now, answered, keptBy, movedNothing } = await laptop(over, false);
      await pressAll({ 1: { choice } }, STANDUP);
      expect(await keptBy()).toBe(STANDUP);
      expect(await movedNothing(t3.answerIds()[0])).toBe(200);
      expect([now().status, answered().map(([number]) => number), await keptBy()]).toEqual(['open', answers, undefined]);
    }
  });

  it('leave the answer of a button as it is when no day can be taken from them, and the card says why it stays', async () => {
    const [review, both] = ['Move the review to Friday.', '2 is done.\nMove the first one to Friday.'];
    const { t3, inbox, reads, pressAll, reply, now, answered, keptBy, movedNothing } = await laptop(TWO);
    const buttons = () => answered().map(([number, by]) => [number, by]);
    const one = await laptop(ONE);
    await one.pressAll({ 1: { choice: 'done' } }, review);
    // Another day than the one in the words.
    one.reads.says({}, { moved: { 1: { words: review, day: TUESDAY } } });
    await vi.waitFor(async () => expect(await one.keptBy()).toBe(review));
    expect([one.now().status, one.answered().map(([number, by]) => [number, by])]).toEqual(['open', [[1, 'done']]]);
    expect(await one.movedNothing(one.t3.answerIds()[0])).toBe(200);
    expect([one.now().status, one.answered().map(([number, by]) => [number, by])]).toEqual(['done', [[1, 'done']]]);

    // The same for an item that was answered before, when the words settle the last open one.
    await pressAll({ 1: { choice: 'done' } });
    await reply(both);
    reads.says({ 2: '2 is done' }, { moved: { 1: { words: 'Move the first one to Friday', day: TUESDAY } } });
    await soon(() => expect(buttons()).toEqual([[1, 'done'], [2, 'words']]));
    expect([now().status, await keptBy(), inbox.answers.isPutOff(now())]).toEqual(['open', 'Move the first one to Friday', true]);
    expect(await movedNothing(t3.answerIds()[1])).toBe(200);
    expect([now().status, buttons()]).toEqual(['done', [[1, 'done'], [2, 'words']]]);
  });

  it('hold a card no longer once the person has taken them back, and an item with its day still does', async () => {
    const { t3, inbox, pressAll, now, keptBy, movedNothing } = await laptop(TWO, false);
    // From a page that does not say how old its press is.
    await pressAll({ 1: { choice: 'done' } }, STANDUP, { waitedMs: undefined });
    expect([await keptBy(), inbox.answers.isPutOff(now())]).toEqual([STANDUP, true]);
    expect(await movedNothing(t3.answerIds()[0])).toBe(200);
    expect([now().status, await keptBy(), inbox.answers.isPutOff(now())]).toEqual(['open', undefined, false]);

    const dated = await laptop(TWO);
    await dated.reply('Move the first one to Tuesday next week and the second one to Friday.');
    dated.reads.says({}, { moved: { 1: { words: 'Move the first one to Tuesday next week', day: TUESDAY }, 2: { words: 'the second one to Friday', day: TUESDAY } } });
    await vi.waitFor(async () => expect(await dated.keptBy()).toBe('the second one to Friday'));
    expect(await dated.movedNothing(dated.t3.answerIds()[0])).toBe(200);
    expect([dated.days(), await dated.keptBy(), dated.inbox.answers.isPutOff(dated.now())]).toEqual([[TUESDAY, null], undefined, true]);
  });

  it('are read for an answered item too when they move both, beside a button that puts one off', async () => {
    const { reads, pressAll, days, answered } = await laptop(TWO);
    await pressAll({ 1: { choice: 'done' } });
    const words = 'Move both to Tuesday next week.';
    await pressAll({ 2: { choice: 'hold' } }, words);
    expect(reads.asked.map(({ question }) => question.items.map(({ number, settledBy }) => [number, settledBy]))).toEqual([[[1, 'I did it.'], [2, null]]]);
    reads.says({}, { moved: { 1: { words, day: TUESDAY }, 2: { words, day: TUESDAY } } });
    await soon(() => expect(days()).toEqual([TUESDAY, TUESDAY]));
    expect(answered()).toEqual([]);
  });
});

describe('A card that stays open for words that move something', () => {
  const FILE = "Move the file to tomorrow's folder.";
  const ONE = { kind: 'decision' as const, items: [item(TASKS[0])] };

  it('says which words they are where no plan can read them, and Undo takes them for the answer that they were', async () => {
    const { t3, inbox, reply, now, closedBy, undo, keptBy, movedNothing } = await laptop(ONE, false);
    expect(await reply(FILE)).toMatchObject({ status: 200, keptOpen: true });
    await vi.waitFor(async () => expect([now().status, await keptBy()]).toEqual(['open', FILE]));
    const [messageId] = t3.answerIds();
    expect([await movedNothing('another'), await movedNothing(null), await movedNothing(messageId)]).toEqual([409, 409, 200]);
    expect([now().status, closedBy()]).toEqual(['done', FILE]);
    // Whoever brings it back has a card that nothing holds, without the line.
    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    expect([now().status, await keptBy(), await movedNothing(messageId)]).toEqual(['open', undefined, 409]);
    expect(t3.answers()).toHaveLength(1);
    expect(inbox.answers.isPutOff(now())).toBe(false);
  });

  it('stays open after Undo when the plan found no answer in them, when they say no more than a move, and when they ask something', async () => {
    for (const [words, withPlan, over] of [[FILE, true, {}], ['Move it to Tuesday next week.', false, {}], ['Move the hall to Friday, what does that cost?', false, {}], [FILE, false, { kind: 'auth_grant' }]] as const) {
      const { t3, reads, reply, now, keptBy, movedNothing } = await laptop({ ...ONE, ...over }, withPlan);
      await reply(words);
      if (withPlan) reads.says({});
      await vi.waitFor(async () => expect([words, await keptBy()]).toEqual([words, words]));
      expect([await movedNothing(t3.answerIds()[0]), now().status, await keptBy()]).toEqual([200, 'open', undefined]);
    }
  });

  it('says so for a day that the plan made up, and under a card without a list of items, and never beside a new day', async () => {
    const { t3, reads, reply, days, keptBy, movedNothing } = await laptop({ kind: 'decision', items: TASKS.map((ask) => item(ask)) });
    await reply(`2. later\n3. Move to ${LAST}.`);
    expect(await keptBy()).toBeUndefined();
    reads.says({}, { moved: { 2: { words: '2. later', day: dayIn(1) } } });
    await vi.waitFor(async () => expect([await keptBy(), days()]).toEqual(['2. later', [null, null, LAST]]));
    expect(await movedNothing(t3.answerIds()[0])).toBe(200);
    expect([await keptBy(), days()]).toEqual([undefined, [null, null, LAST]]);

    const bare = await laptop({ kind: 'decision', items: [] });
    await bare.reply('Move it to Tuesday next week.');
    bare.reads.says({}, { moved: { 1: { words: 'Move it to Tuesday next week', day: TUESDAY } } });
    await vi.waitFor(async () => expect(await bare.keptBy()).toBe('Move it to Tuesday next week'));
    expect(bare.now().status).toBe('open');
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
    const refused = { status: 409, error: expect.stringContaining('You wrote “all of it” about question 2') };
    // It waited on a phone since before they wrote, or nobody knows since when.
    expect(await press(1, 'override', 30_000)).toMatchObject(refused);
    expect(await press(1, 'override')).toMatchObject(refused);
    // The agent may have gone on with the words in the meantime.
    const revision = (now().metadata.answeredDecisions as StoredAnsweredDecisionsState).revisions![1];
    expect(await press(1, 'override', 90_000, { expectedPriorAnsweredAt: revision }))
      .toMatchObject({ status: 409, error: expect.stringContaining('You wrote “all of it, I am signed in too” meanwhile') });
    expect(t3.answers()).toHaveLength(1);

    // Pressed right after them, on a page that had not heard of it yet.
    expect(await press(1, 'override', 0)).toMatchObject({ status: 200, allResolved: true });
    expect(answered()).toEqual([[1, 'words', 'all of it'], [2, 'override', 'no'], [3, 'words', 'I am signed in too']]);
    expect(now().status).toBe('done');
    expect(closedBy()).toBeUndefined();
  });

  it('sends no older answer after newer words, whatever a plan made of those', async () => {
    const { inbox, t3, reads, reply, press, now } = await laptop();
    await reply('wait with everything until tomorrow', { markDone: false });
    reads.says({});
    const waited = { waitedMs: 20 * 60_000, markDone: false };
    const refused = (words: string) => ({ status: 409, dispatchFailedBeforeDelivery: true, error: expect.stringContaining(`You wrote “${words}” meanwhile`) });
    expect(await reply('yes, send it', waited)).toMatchObject(refused('wait with everything until tomorrow'));
    expect(await press(1, 'approve', waited.waitedMs)).toMatchObject(refused('wait with everything until tomorrow'));
    // The same for words that were typed in T3.
    inbox.answers.look(now(), [{ messageId: 'typed', text: 'no, keep it', at: new Date().toISOString() }]);
    expect(await reply('yes, send it', waited)).toMatchObject(refused('no, keep it'));
    expect(t3.answers()).toHaveLength(1);
    expect(await reply('yes, send it now', { markDone: false, waitedMs: 0 })).toMatchObject({ status: 200 });
  });

  it('takes an answer from a page whose clock stood wrong', async () => {
    const { t3, press, reply } = await laptop();
    expect(await press(1, 'override', Number.MAX_SAFE_INTEGER)).toMatchObject({ status: 200 });
    expect(await reply('accept on all', { waitedMs: Number.MAX_SAFE_INTEGER, markDone: false })).toMatchObject({ status: 200 });
    expect(t3.answers()).toHaveLength(2);
  });

  it('sends what waited together in its order, and older words not after a newer press', async () => {
    const { t3, reply, press } = await laptop();
    const ago = (seconds: number) => 20 * 60_000 - seconds * 1000;
    expect(await reply('accept on all', { waitedMs: ago(0), markDone: false })).toMatchObject({ status: 200 });
    expect(await reply('and take Friday', { waitedMs: ago(2), markDone: false })).toMatchObject({ status: 200 });
    expect(await press(1, 'override', ago(4))).toMatchObject({ status: 200 });
    expect(await press(2, 'override', 0)).toMatchObject({ status: 200 });
    // One press says nothing of the item of another. Written words may.
    expect(await reply('do not sign in there', { waitedMs: ago(6), markDone: false })).toMatchObject({ status: 409 });
    expect(t3.answers()).toHaveLength(4);
  });

  it('takes a second message on a card that the first one closed, and opens it for a question back', async () => {
    const { inbox, t3, reads, reply, answered, now, shown } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    expect(await reply('thanks')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    reads.says({}, { rest: 'unsure' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(now().status).toBe('done');

    expect(await reply('wait, what does B cost?')).toMatchObject({ status: 200, keptOpen: false });
    expect(reads.asked.at(-1)!.question.items.map(({ settledBy }) => settledBy)).toEqual(['all of it', 'all of it', 'I am signed in too']);
    // The page keeps the card while they are read.
    expect((await shown()).reading?.since).toBeTruthy();
    reads.says({}, { again: [1] });
    await soon(() => expect(now().status).toBe('open'));
    expect(await shown()).not.toHaveProperty('reading');
    expect(answered().map(([number]) => number)).toEqual([2, 3]);
    // What the first message had settled stays open for the reader of T3 too.
    const words = t3.answerIds().map((messageId, index) => ({ messageId, text: t3.answers()[index], at: at(3 + index) }));
    expect(inbox.answers.look(now(), words)).toMatchObject({ closed: null, answered: { items: { 1: {}, 2: {} } } });
    expect(t3.answers()).toHaveLength(3);
  });

  it('leaves alone what they had pressed when a question back opens the card without a plan', async () => {
    const { reply, press, now, answered } = await laptop({}, false);
    expect(await press(0, 'override', 0)).toMatchObject({ status: 200, allResolved: false });
    expect(await reply('2. yes\n3. done')).toMatchObject({ status: 200, keptOpen: true });
    await soon(() => expect(now().status).toBe('done'));
    await reply('wait, what does B cost?');
    expect([now().status, answered()]).toEqual(['open', [[1, 'override', 'no']]]);
  });

  it('opens a card that words have just closed when an item goes on Hold', async () => {
    const { inbox, t3, reads, reply, press, answered, now, shown, closedBy } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    // The page had not heard of it yet.
    expect(await press(1, 'hold', 0)).toMatchObject({ status: 200, allResolved: false });
    expect(await shown()).toMatchObject({ status: 'open', resolutionNote: null });
    expect(closedBy()).toBeUndefined();
    expect(answered()).toEqual([[1, 'words', 'all of it'], [3, 'words', 'I am signed in too']]);
    expect(t3.answers()).toHaveLength(2);
    // The same words settle it no more for the reader of T3, which may date them later.
    const look = inbox.answers.look(now(), [{ messageId: t3.answerIds()[0], text: t3.answers()[0], at: new Date().toISOString() }]);
    expect(look.closed).toBeNull();
    expect(Object.keys(look.answered!.items)).toEqual(['0', '2']);
    // It counts as soon as they say more.
    await reply('fine, send it', { markDone: false });
    reads.says({ 2: 'send it' });
    await soon(() => expect(now().status).toBe('done'));
  });

  it('keeps an item on Hold that was pressed while the words before it were read', async () => {
    const { reads, reply, press, answered, now } = await laptop();
    await reply('all of it, I am signed in too', { markDone: false });
    expect(await press(1, 'hold', 0)).toMatchObject({ status: 200 });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'all of it'], [3, 'words', 'I am signed in too']]));
    expect(now().status).toBe('open');
  });
});

describe('A card of a linked computer', () => {
  const ASKS = ['The contract is ready.', '', 'NEEDS YOU', 'Needs operator: 1. Accept A, B and C 2. Send it to Dana Reyes? 3. Sign in to the shop once',
    'Default: 1. none 2. I keep it 3. none'].join('\n');
  async function studio(asks = ASKS, count = 3, withPlan = true) {
    const t3 = await fakeT3('studio', '', asks);
    const reads = plan();
    const inbox = await startInbox(t3, withPlan ? { readAnswer: reads.readAnswer } : {});
    const card = await vi.waitFor(() => {
      const found = inbox.store.getCardByAsk('@studio/thread-1', t3.askId);
      expect(found?.items).toHaveLength(count);
      return found!;
    }, { timeout: 5000 });
    return { t3, inbox, reads, ...about(inbox, card.id) };
  }

  it('folds what the words settle, closes with the last of it on the link too, and Undo brings both back', async () => {
    const { t3, inbox, reads, reply, now, answered, closedBy, undo } = await studio();
    await inbox.shows('Accept A, B and C');
    expect(await reply('accept on all', { markDone: false })).toMatchObject({ status: 200, keptOpen: true });
    expect(t3.answers()).toEqual([expect.stringMatching(/accept on all$/)]);
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'accept on all']]));
    await inbox.shows('Send it to Dana Reyes?');

    await reply('send it, and I am signed in', { markDone: false });
    reads.says({ 2: 'send it', 3: 'I am signed in' });
    await soon(() => expect(now().status).toBe('done'));
    expect(closedBy()).toBe('send it, and I am signed in');
    await inbox.shows();
    t3.agent('Thank you, I go on with that.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('done');
    expect(closedBy()).toBe('send it, and I am signed in');

    expect((await undo()).json()).toMatchObject({ restoredCount: 1 });
    await inbox.shows('Send it to Dana Reyes?');
    expect(answered()).toEqual([[1, 'words', 'accept on all']]);
  });

  const numbered = (asks: string[]) => ['Here is where it stands.', '', 'NEEDS YOU', `Needs operator: ${asks.map((ask, index) => `${index + 1}. ${ask}`).join(' ')}`,
    `Default: ${asks.map((_, index) => `${index + 1}. none`).join(' ')}`].join('\n');

  it('closes it for lines with the numbers of the items, on the link too, while the message waits there', async () => {
    const { t3, inbox, reads, reply, now, answered } = await studio(numbered(FIVE), 5);
    await inbox.shows(FIVE[0]);
    expect(await reply(LINES.filter((line) => !line.startsWith('4')).join('\n'))).toMatchObject({ status: 200, keptOpen: true });
    await soon(() => expect(answered().map(([number]) => number)).toEqual([1, 2, 3, 5]));
    await inbox.shows(FIVE[3]);
    expect(now().status).toBe('open');
    expect(await reply('4. no')).toMatchObject({ status: 200 });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
    expect(t3.answers()).toHaveLength(2);
    expect(reads.asked).toHaveLength(0);
  });

  it('keeps it under its new days for lines that move its items, typed beside Defer', async () => {
    const { t3, inbox, reads, defersAndTypes, now, days } = await studio(numbered(TASKS), 3);
    await inbox.shows(TASKS[0]);
    expect(await defersAndTypes(MOVED.join('\n'))).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()[0].split('\n').slice(-3)).toEqual(MOVED);
    expect(t3.answers()[0]).not.toContain('Defer');
    reads.says({}, { moved: TO_TUESDAY });
    await soon(() => expect(days()).toEqual([TUESDAY, TUESDAY, LAST]));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([now().status, days()]).toEqual(['open', [TUESDAY, TUESDAY, LAST]]);
    await inbox.shows(TASKS[0]);
  });

  it.each(['Undo of its moves', 'an answer to one of its items'])('keeps it next to a newer ask after %s', async (what) => {
    const { t3, inbox, reads, defersAndTypes, now, days, undoMove, press, answered } = await studio(numbered(TASKS), 3);
    await inbox.shows(TASKS[0]);
    await defersAndTypes(MOVED.join('\n'));
    reads.says({}, { moved: TO_TUESDAY });
    await soon(() => expect(days()).toEqual([TUESDAY, TUESDAY, LAST]));
    t3.agent(numbered(['Pick a colour', 'Pick a day']));
    await vi.waitFor(async () => expect((await inbox.linked()).sort()).toEqual([TASKS[0], 'Pick a colour'].sort()), { timeout: 5000 });
    if (what === 'Undo of its moves') for (const index of [0, 1, 2]) expect(await undoMove(index)).toMatchObject({ status: 200 });
    else expect(await press(0, 'override')).toMatchObject({ status: 200, allResolved: false });
    await new Promise((resolve) => setTimeout(resolve, 200));
    t3.agent('One moment.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([now().status, answered().map(([number]) => number)]).toEqual(['open', what === 'Undo of its moves' ? [] : [1]]);
    expect(await inbox.linked()).toHaveLength(2);
    // What is still open in it is asked once more, so the newer ask takes its place.
    t3.agent(numbered(['Pick a size', ...TASKS]));
    await vi.waitFor(() => expect(now().status).toBe('done'), { timeout: 5000 });
  });

  it('opens it again, on the link too, for a question back after the words that closed it', async () => {
    const { t3, inbox, reads, reply, now, answered } = await studio();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
    await reply('wait, what does B cost?');
    reads.says({}, { again: [1] });
    await soon(() => expect(now().status).toBe('open'));
    await inbox.shows('Accept A, B and C');
    expect(answered().map(([number]) => number)).toEqual([2, 3]);
    // T3 shows both messages by now, and neither answers it.
    t3.agent('One moment.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('open');
    expect(await reply('fine, accept on all')).toMatchObject({ status: 200 });
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
  });

  it('opens it again, on the link too, when an item goes on Hold', async () => {
    const { t3, inbox, reads, reply, press, now, answered } = await studio();
    await reply('all of it, I am signed in too', { markDone: false });
    reads.says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in too' });
    await soon(() => expect(now().status).toBe('done'));
    await inbox.shows();
    expect(await press(1, 'hold', 0)).toMatchObject({ status: 200 });
    await inbox.shows('Send it to Dana Reyes?');
    expect(answered().map(([number]) => number)).toEqual([1, 3]);
    t3.agent('One moment.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('open');
  });

  it('opens one with a single item again when the plan is sure that nothing was settled', async () => {
    const { t3, inbox, reads, reply, now } = await studio('Done.\n\nNEEDS YOU\nNeeds operator: Merge the branch?\nDefault: I leave it open', 1);
    await inbox.shows('Merge the branch?');
    expect(await reply('I look at it tonight')).toMatchObject({ status: 200, keptOpen: false });
    expect(now().status).toBe('done');
    await inbox.shows();
    reads.says({});
    await soon(() => expect(now().status).toBe('open'));
    await inbox.shows('Merge the branch?');
    t3.agent('Fine.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(now().status).toBe('open');
  });

  it('reads an answer that T3 had when the connection broke', async () => {
    const { t3, inbox, reads, reply, answered } = await studio();
    const again = { markDone: false, clientRequestId: randomUUID() };
    t3.state.next = 'answer lost';
    expect(await reply('accept on all', again)).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    expect(await reply('accept on all', again)).toMatchObject({ status: 200 });
    expect(t3.answers()).toHaveLength(1);
    reads.says({ 1: 'accept on all' });
    await soon(() => expect(answered()).toEqual([[1, 'words', 'accept on all']]));
  });

  it.each([
    ['a line beside a button', { choice: 'hold' }, '1. Move to Tuesday next week.'],
    ['words without a number beside a button', { choice: 'hold' }, 'Move the first one to Tuesday next week.'],
    ['an answer typed on the item', { choice: 'override', overrideText: 'Move to Tuesday next week.' }, ''],
  ])('reads %s that T3 had when the connection broke', async (_what, choice, note) => {
    const { t3, inbox, reads, id, now, days } = await studio();
    const pressed = { decisions: [{ index: 0, expectedAsk: now().items[0].ask, ...choice }], ...(note ? { note } : {}),
      clientRequestId: randomUUID(), expectedAskMessageId: now().askMessageId };
    const since = Date.now();
    const press = () => inbox.post(`/api/cards/${encodeURIComponent(id)}/decide`, { ...pressed, waitedMs: Date.now() - since });
    t3.state.next = 'answer lost';
    expect(await press()).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    expect(await press()).toMatchObject({ status: 200, allResolved: false });
    expect(t3.answers()).toHaveLength(1);
    reads.says({}, { moved: { 1: { words: note.replace('1. ', '') || 'Move to Tuesday next week.', day: TUESDAY } } });
    await soon(() => expect(days()[0]).toBe(TUESDAY));
    // A page that asks again gets the same answer, and nobody reads it twice.
    const read = reads.asked.length;
    expect(await press()).toMatchObject({ status: 200 });
    expect([t3.answers().length, reads.asked.length, days()[0]]).toEqual([1, read, TUESDAY]);
  });

  it.each([
    ['beside a button, without a number', { 1: { choice: 'done' } }, 'Move the others to Tuesday next week.', true],
    ['beside a button, without a number, and no plan can read them', { 1: { choice: 'done' } }, 'Move the others to Tuesday next week.', false],
    ['typed on the items themselves', { 1: { choice: 'done' }, 2: { choice: 'override', overrideText: 'Move to Tuesday next week' },
      3: { choice: 'override', overrideText: 'Move to Tuesday next week' } }, '', true],
    ['typed on the items themselves, and no plan can read them', { 1: { choice: 'done' }, 2: { choice: 'override', overrideText: 'Move to Tuesday next week' },
      3: { choice: 'override', overrideText: 'Move to Tuesday next week' } }, '', false],
  ])('stays next to a newer ask for moves %s', async (_how, choices, note, withPlan) => {
    const { t3, inbox, reads, pressAll, now, days, answered } = await studio(numbered(TASKS), 3, withPlan);
    await inbox.shows(TASKS[0]);
    expect(await pressAll(choices, note)).toMatchObject({ status: 200, allResolved: false });
    const words = note || 'Move to Tuesday next week';
    if (withPlan) reads.says({}, { moved: { 2: { words, day: TUESDAY }, 3: { words, day: TUESDAY } } });
    await soon(() => expect(days()).toEqual(withPlan ? [null, TUESDAY, TUESDAY] : [null, null, null]));
    t3.agent(numbered(['Pick a colour', 'Pick a day']));
    await vi.waitFor(async () => expect((await inbox.linked()).sort()).toEqual(['Pick a colour', TASKS[1]].sort()), { timeout: 5000 });
    t3.agent('One moment.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([now().status, answered().map(([number]) => number)]).toEqual(['open', [1]]);
  });

  it('sends no answer that waited after newer words', async () => {
    const { t3, reply, press } = await studio();
    await reply('wait with everything until tomorrow', { markDone: false });
    const refused = { status: 409, dispatchFailedBeforeDelivery: true, error: expect.stringContaining('You wrote “wait with everything until tomorrow” meanwhile') };
    expect(await reply('yes, send it', { waitedMs: 20 * 60_000, markDone: false })).toMatchObject(refused);
    expect(await press(1, 'override', 20 * 60_000)).toMatchObject(refused);
    expect(t3.answers()).toHaveLength(1);
  });
});
