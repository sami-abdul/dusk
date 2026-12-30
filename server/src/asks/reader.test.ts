import { createHash } from 'node:crypto';
import { ASK_READ_WAIT_MS, hashDecisionItem, itemPrefix, type AskRead, type StoredAnsweredDecisionsState } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNonBlockingUndatedCard } from '@dusk/shared/when-needed';
import { answerTo, askPlan, conversation, item, when, type At, type Said } from '../__tests__/fixtures/asks.js';
import { itemsOf } from '../answers/question.js';
import { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import { reconcileCards } from '../services/card-dedup.js';
import { asksOnceMore, isPressedAfter } from '../services/decisions.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { allItems } from './laid.js';
import { askQuestion } from './question.js';
import { readAnswer } from './reading.js';
import { lay, withReading } from './on-card.js';
import type { ThreadMessage } from './question.js';
import { AskReader, type AskReaderDeps } from './reader.js';
import { AskReadings, endingHash } from './readings.js';

/** When a plan reads what an agent asks, and what a card gets of it. All conversations are made up. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));
const open: { close: () => void }[] = [];
afterEach(() => { for (const one of open.splice(0).reverse()) one.close(); });

const rule = (ask: string, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem =>
  ({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, deadlineAt: null, ...more });
const TWO = [rule('Which colour for the menu, green or blue?'), rule('Can you look at the start page?')];
const ASK = `NEEDS YOU\n1. ${TWO[0].ask}\n2. ${TWO[1].ask}`;
/** The same two, where the agent does not say itself that it needs the person. */
const IN_WORDS = { body: ASK.replace('NEEDS YOU', 'The page is up.') };

const askCard = (over: Partial<InboxCard> = {}): never => ({
  fingerprint: `ask-${over.askMessageId ?? 'message-0'}-${over.threadId ?? 'shop'}`, kind: 'decision', workspace: 'general', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
  title: 'The shop', summary: TWO[0].ask, body: ASK, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: TWO, threadId: 'shop',
  threadTitle: 'The shop', threadLink: null, sourceRef: 't3:shop', sender: null, channel: 'T3 Thread', buriedTurns: 0, askMessageId: 'message-0', askCreatedAt: '2026-12-24T14:00:00.000Z',
  snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, ...over,
}) as never;

const NO_ANSWERS: AskReaderDeps['answers'] = { hasRead: () => false, isPutOff: () => false, keptBy: () => undefined, readFor: () => [], tookBack: () => false };
/** The reader over an inbox of its own, with threads that the test writes. */
function inbox(over: Partial<AskReaderDeps> = {}) {
  const store = new Store(':memory:');
  const plan = askPlan();
  const threads = new Map<string, { messages: ThreadMessage[]; isRunning: boolean; at: string }>();
  const conversations = vi.fn(async (threadId: string) => threads.get(threadId) ?? Promise.reject(new Error('T3 does not answer')));
  const changed = vi.fn<AskReaderDeps['changed']>();
  const deps: AskReaderDeps = {
    store, canRead: () => true, mayRead: () => () => true, read: plan.readAsk, conversation: conversations, activity: (ids) => new Map([...threads].filter(([id]) => ids.has(id))),
    isBusy: () => false, isForOther: () => false, answers: NO_ANSWERS, changed, lookMs: 0, ...over,
  };
  const asks = new AskReader(deps);
  open.push(store, asks);
  let moves = 0;
  /** What T3 has of a thread now. `at`: when it says that something happened there last, which is later each time. */
  const thread = (id: string, said: Said[], isRunning = false, at = new Date(Date.UTC(2026, 11, 24, 20, ++moves)).toISOString()) =>
    threads.set(id, { messages: conversation(...said), isRunning, at });
  const file = (card: Partial<InboxCard> = {}) => store.upsertCard(askCard(card)).card;
  const now = (card: InboxCard) => store.getCardById(card.id)!;
  /** Looks, and waits until everything that comes of it is over, up to the next question. */
  const look = async (reader = asks) => {
    reader.noticed();
    await new Promise((done) => setTimeout(done, 25));
  };
  /** The same after a plan has answered. */
  const says = async (...given: Parameters<typeof plan.says>) => {
    plan.says(...given);
    await new Promise((done) => setTimeout(done, 10));
  };
  return { store, asks, deps, asked: plan.asked, says, conversations, changed, thread, threads, file, now, look };
}
type Inbox = ReturnType<typeof inbox>;
const settled = (guess: number, line: number[]) => ({ guess, is: 'settled' as const, line: line[0] });
const progress = (card: InboxCard) => card.metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined;
/** A card without all that a plan read of it. */
const asFiled = ({ updatedAt: _, metadata: { askRead: __, askReading: ___, ...metadata }, ...card }: InboxCard) => ({ ...card, metadata });
const audits = (store: Store) => store.listRecentAudit(50).filter(({ action }) => action === 'ask_read').map(({ summary, detail }) => [summary, detail]);

/** The card of an ask, and what was written after it. */
async function shop({ thread, file, look }: Inbox, after: Said[] = [], card: Partial<InboxCard> = {}) {
  thread('shop', [card.body ?? ASK, ...after]);
  const filed = file(card);
  await look();
  return filed;
}

it('reads a new card once, and again only when something was written and the agent has stopped', async () => {
  const box = inbox();
  const card = await shop(box);
  expect(box.asked).toHaveLength(1);
  expect(box.asked[0].about).toMatchObject({ workspace: 'general', groupId: card.groupId ?? null });
  await box.says((at) => [item(at('Which colour')), item(at('Can you look'))]);
  expect(asFiled(box.now(card))).toEqual(asFiled(card));
  await box.look();
  // The thread moves, such as when T3 gives it another title, and nobody wrote anything.
  box.thread('shop', [ASK]);
  await box.look();
  await box.look();
  expect([box.asked.length, box.conversations.mock.calls.length]).toEqual([1, 2]);
  box.thread('shop', [ASK, 'I look at the prices meanwhile.'], true);
  await box.look();
  expect(box.conversations).toHaveBeenCalledTimes(2);
  box.thread('shop', [ASK, 'I look at the prices meanwhile.', 'The prices are in.']);
  await box.look();
  expect(box.asked).toHaveLength(2);
  expect(box.asked[1].question.prompt).toContain('The prices are in.');
});

it('reads nothing again when another reader of T3 names an earlier time, such as right after a start', async () => {
  const box = inbox();
  await shop(box);
  await box.says((at) => [item(at('Which colour'))]);
  box.thread('shop', [ASK], false, '2026-12-24T14:30:00.123Z');
  await box.look();
  expect(box.conversations).toHaveBeenCalledOnce();
});

it('looks less and less often at a thread of which T3 says that its agent works, while its list says that it stopped', async () => {
  const box = inbox();
  await shop(box);
  await box.says((at) => [item(at('Which colour'))]);
  box.thread('shop', [ASK, 'I look at the prices meanwhile.'], true);
  // The list and the thread do not agree.
  const { messages, at } = box.threads.get('shop')!;
  const activity = new Map([['shop', { at, isRunning: false }]]);
  const reader = new AskReader({ ...box.deps, activity: () => activity });
  open.push(reader);
  const began = Date.now();
  const looks: number[] = [];
  for (let minute = 0; minute <= 45; minute += 1) {
    vi.spyOn(Date, 'now').mockReturnValue(began + minute * 60_000);
    const before = box.conversations.mock.calls.length;
    reader.noticed();
    await new Promise((done) => setTimeout(done, 5));
    if (box.conversations.mock.calls.length > before) looks.push(minute);
  }
  vi.restoreAllMocks();
  expect(looks).toEqual([0, 2, 12, 42]);
  expect([messages.length, box.asked.length]).toEqual([2, 1]);
});

it('reads a thread again whose newest message was not whole, also when its list names no later time', async () => {
  const box = inbox();
  const at = '2026-12-24T20:30:00.000Z';
  box.thread('shop', [ASK], false, at);
  Object.assign(box.threads.get('shop')!, { isRunning: true, isCut: true });
  const card = box.file();
  await box.look();
  await box.says((say) => [item(say('Which colour')), item(say('Can you look'))]);
  box.thread('shop', [ASK, 'Both are done.'], false, at);
  await box.look();
  await box.says(BOTH);
  expect(box.now(card).status).toBe('done');
});

it('keeps what was read over a restart', async () => {
  const box = inbox();
  await shop(box);
  await box.says((at) => [item(at('Which colour'))]);
  const later = new AskReader(box.deps);
  open.push(later);
  await box.look(later);
  expect(box.asked).toHaveLength(1);
});

it('closes a card once all of it is settled, and says by which words', async () => {
  const box = inbox();
  const card = await shop(box, [['person', 'Take the green one.'], 'The menu is green, and I looked at the start page with you.']);
  await box.says((at) => ({ guesses: [settled(1, at('Take the green')), settled(2, at('The menu is green'))] }));
  expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'agent_wrote: The menu is green, and I looked at the start page with you.' });
  expect(box.changed).toHaveBeenLastCalledWith(expect.objectContaining({ id: card.id }), true);
  expect(audits(box.store)).toEqual([['Closed, nothing on it waits for you any more: The shop', 'The menu is green, and I looked at the start page with you.']]);
  // A reader of T3 still lists the ask.
  box.file();
  await box.look();
  expect(box.now(card).status).toBe('done');
  expect(box.asked).toHaveLength(1);
  // The agent asks the same once more.
  box.file({ askMessageId: 'message-5', askCreatedAt: new Date(Date.now() + 1000).toISOString(), fingerprint: card.fingerprint });
  expect(box.now(card).status).toBe('open');
});

it('closes one that never asked for anything, and one that the person answered', async () => {
  const box = inbox();
  const report = await shop(box, [], IN_WORDS);
  await box.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }, { guess: 2, is: 'no ask', line: 0 }] }));
  expect(box.now(report)).toMatchObject({ status: 'done', resolutionNote: 'no_operator_action_needed' });
  box.thread('menu', [ASK, ['person', 'Green, and the page is fine.']]);
  const answered = box.file({ threadId: 'menu' });
  await box.look();
  await box.says((at) => ({ guesses: [settled(1, at('Green, and')), settled(2, at('Green, and'))] }));
  expect(box.now(answered)).toMatchObject({ status: 'done', resolutionNote: 'Green, and the page is fine.' });
});

it('folds what is settled while something else waits, and gives that its day', async () => {
  const box = inbox();
  const card = await shop(box, ['The menu is green now, as you said on the phone. For the start page I need you by Tuesday, 15:00.']);
  await box.says((at) => ({
    guesses: [settled(1, at('The menu is green'))],
    items: [item(at('Can you look'), { guesses: [2], needed: when(at('For the start page'), 'Tue', '15:00') })],
  }));
  const day = { day: '2026-12-29', at: '2026-12-29T10:00:00.000Z', is: 'by', saidBy: 'agent', messageId: 'message-1' };
  const check = (one: InboxCard) => {
    expect(one).toMatchObject({ status: 'open', remainingCount: 1, summary: TWO[1].ask, dueAt: day.at, items: [{ ask: TWO[0].ask }, { ask: TWO[1].ask, needed: day, deadlineAt: day.at }] });
    expect(one.items[0].needed).toBeUndefined();
    expect(progress(one)!.items).toMatchObject({ 0: { by: 'words', whose: 'agent', said: 'message-1', text: 'The menu is green now, as you said on the phone.' } });
  };
  check(box.now(card));
  // The next pass of a reader of T3 knows nothing of it.
  box.file();
  check(box.now(card));
  expect(box.store.asFiled(card.id).items).toMatchObject([{ deadlineAt: null }, { deadlineAt: null }]);
  // With the next reading the day can go again, and a rule never takes it for one of its own.
  box.thread('shop', [ASK, 'The menu is green.', 'Take your time with the start page.']);
  await box.look();
  await box.says((at) => [item(at('Can you look'), { guesses: [2] })]);
  expect(box.now(card).items[1]).toMatchObject({ deadlineAt: null });
  expect(box.now(card).items[1].needed).toBeUndefined();
});

it('says that nothing waits while there are only offers, so the card stands below what does', async () => {
  const box = inbox();
  const card = await shop(box);
  await box.says((at) => [item(at('Which colour'), { kind: 'offer' }), item(at('Can you look'), { kind: 'offer' })]);
  expect(box.now(card)).toMatchObject({ status: 'open', metadata: { askRead: { needsYou: false, by: 'Haiku 5.5', askMessageId: 'message-0' } satisfies Partial<AskRead> } });
});

const BOTH = (at: At) => ({ guesses: [settled(1, at('Both are done')), settled(2, at('Both are done'))] });
it.each<[why: string, card: Partial<InboxCard>, over?: Partial<AskReaderDeps>, act?: (box: Inbox, card: InboxCard) => void]>([
  ['the person opened it again after those words', {}, {}, ({ store }, { id }) => {
    store.updateCardStatus(id, 'done');
    store.updateCardStatus(id, 'open');
    store.movedByHand([id]);
  }],
  ['the person moved a part of it to another day', { metadata: { answeredDecisions: { askMessageId: 'message-0', items: {}, moved: {
    0: { day: '2026-12-29', at: null, is: 'from', quote: 'Tuesday', messageId: 'x', saidBy: 'person', movedAt: '2026-12-24T14:05:00.000Z', itemHash: '' } } } } }],
  ['the person pressed on it after those words', { metadata: { answeredDecisions: { askMessageId: 'message-0', items: {}, revisions: { 0: '2026-12-24T18:00:00.000Z' } } } }],
])('leaves a card open when %s', async (_why, given, over = {}, act = () => {}) => {
  const box = inbox(over);
  const moved = (given.metadata?.answeredDecisions as StoredAnsweredDecisionsState | undefined)?.moved;
  if (moved) moved[0].itemHash = (await import('@dusk/shared')).hashDecisionItem(TWO[0]);
  box.thread('shop', [ASK, 'Both are done.']);
  const card = box.file(given);
  act(box, card);
  await box.look();
  await box.says(BOTH);
  expect(box.now(card).status).toBe('open');
  expect(progress(box.now(card))?.items[0]).toBeUndefined();
});

it('leaves a card open while something waits there that the rules did not find', async () => {
  const box = inbox();
  const card = await shop(box, ['Both are done. May I send the offer to Lena?']);
  await box.says((at) => ({ ...BOTH(at), items: [item(at('May I send'))] }));
  expect(asFiled(box.now(card))).toEqual(asFiled(card));
});

it('does not take back what the person did with an item because a plan says that nobody asked for anything', async () => {
  const box = inbox();
  // They answered it and took that back.
  const card = await shop(box, [], { ...IN_WORDS, metadata: { answeredDecisions: { askMessageId: 'message-0', items: {}, revisions: { 1: '2026-12-24T14:05:00.000Z' } } } });
  await box.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }, { guess: 2, is: 'no ask', line: 0 }] }));
  expect(box.now(card).status).toBe('open');
});

const LATER = 'NEEDS YOU\n1. Sign in to the till once.';
/** The card of that later message. */
const laterCard = (ask = 'Sign in to the till once.'): Partial<InboxCard> => ({ askMessageId: 'message-2', askCreatedAt: '2026-12-24T14:20:00.000Z', summary: ask, body: LATER, items: [rule(ask)] });

it('closes the older of two cards once the newer one has all that still waits, without asking the plan again', async () => {
  const box = inbox();
  const card = await shop(box, [['person', 'Both are done.'], LATER]);
  await box.says((at) => ({ ...BOTH(at), items: [item(at('Sign in to the till'), { kind: 'do' })] }));
  // Nothing shows the sign-in yet.
  expect(box.now(card).status).toBe('open');
  const newer = box.file(laterCard());
  await box.look();
  expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'Both are done.' });
  expect(box.asked).toHaveLength(2);
  await box.says((at) => [item(at('Sign in to the till'), { kind: 'do' })]);
  expect(box.now(newer).status).toBe('open');
});

it.each([false, true])('keeps the original when the plan finds its question on a second card from another agent: %s', async (agentTurn) => {
  const box = inbox();
  const first = 'Should I remove the redirect?';
  const later = 'The prices are here. ' + first;
  box.thread('shop', [first, 'I checked the prices.', later]);
  const card = box.file({ body: first, summary: first, items: [rule(first)] });
  box.file({ ...laterCard(later), body: later, metadata: { agentTurn } });
  await box.look();
  const older = box.asked.findIndex(({ question }) => question.asked === 0);
  expect(older).toBeGreaterThanOrEqual(0);
  await box.says((at) => [item(at('The prices are here', first), { guesses: [1] })], older);
  await box.look();
  expect(box.now(card)).toMatchObject(agentTurn ? { status: 'open', resolutionNote: null } : { status: 'done', resolutionNote: 'asked_again_later' });
});

it.each([
  ['closes a card when a newer one asks the same again', 'Sign in to the till once.', { status: 'done', resolutionNote: 'asked_again_later' }],
  ['leaves it open when the newer one shows something else', 'Which colour for the till?', { status: 'open' }],
])('%s', async (_what, shown, expected) => {
  const box = inbox();
  box.thread('shop', ['NEEDS YOU\n1. Please sign in to the till.', ['person', 'Later.'], LATER]);
  const card = box.file({ items: [rule('Please sign in to the till.')] });
  box.file(laterCard(shown));
  await box.look();
  const older = box.asked.findIndex(({ question }) => question.asked === 0 && question.messages[0].id === 'message-0');
  box.says((at) => [item(at('1. Sign in to the till'), { kind: 'do', guesses: [1] })], older);
  await box.look();
  expect(box.now(card)).toMatchObject(expected);
});

it.each<[what: string, shown: string, status: 'open' | 'done', expected: 'open' | 'done']>([
  ['is over and never showed it', 'Which colour for the till?', 'done', 'open'],
  ['is over and showed it', 'Sign in to the till once.', 'done', 'done'],
  ['waits still', 'Which colour for the till?', 'open', 'done'],
])('goes by the newer card for what it does not show itself: one that %s', async (_what, shown, status, expected) => {
  const box = inbox();
  box.thread('shop', [ASK, ['person', 'Both are done.'], LATER]);
  const card = box.file();
  const newer = box.file(laterCard(shown));
  if (status === 'done') box.store.updateCardStatus(newer.id, 'done');
  await box.look();
  await box.says((at) => ({ ...BOTH(at), items: [item(at('Sign in to the till'), { kind: 'do' })] }), box.asked.findIndex(({ question }) => question.asked === 0));
  expect(box.now(card).status).toBe(expected);
});

it('does not count words of the person that were read as an answer already', async () => {
  const box = inbox({ answers: { ...NO_ANSWERS, hasRead: (_card, messageId) => messageId === 'message-1' } });
  const card = await shop(box, [['person', 'Both are done.']]);
  await box.says(BOTH);
  expect(box.now(card).status).toBe('open');
});

it('never closes the card of a run that failed as something that asks for nothing, and it still waits for the person', async () => {
  const box = inbox();
  const card = await shop(box, [], { ...IN_WORDS, kind: 'failed_run' });
  await box.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }, { guess: 2, is: 'no ask', line: 0 }] }));
  expect(box.now(card).status).toBe('open');
  expect(isNonBlockingUndatedCard(box.now(card))).toBe(false);
});

it.each<[what: string, card: Partial<InboxCard>, says: Parameters<Inbox['says']>[0]]>([
  ['the agent writes that it needs nothing', {}, (at) => ({ guesses: [settled(1, at('Fine, nothing')), settled(2, at('Fine, nothing'))] })],
  ['the plan calls it no ask', IN_WORDS, () => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }, { guess: 2, is: 'no ask', line: 0 }] })],
  ['the card has no list', { items: [] }, (at) => ({ guesses: [settled(1, at('Fine, nothing'))] })],
])('leaves what the person put off without a day as it is when %s', async (_what, given, says) => {
  const box = inbox({ answers: { ...NO_ANSWERS, isPutOff: () => true, hasRead: (_card, messageId) => messageId === 'message-1' } });
  const card = await shop(box, [['person', 'Not now, I come back to it.'], 'Fine, nothing is needed until then.'], given);
  await box.says(says);
  expect(box.now(card)).toMatchObject({ status: 'open' });
  expect(progress(box.now(card))).toBeUndefined();
});

it('folds what is settled on a card that words of the person keep open, and leaves the card to them', async () => {
  const [{ mark: itemHash }] = itemsOf(askCard());
  const at = '2026-12-24T14:05:00.000Z';
  const box = inbox({ answers: { ...NO_ANSWERS, keptBy: () => ({ messageId: 'message-1', quote: 'Move the review to Friday.' }) } });
  // They pressed an answer to the first one, and wrote these words beside it.
  const card = await shop(box, ['Both are done.'], { metadata: { answeredDecisions: {
    askMessageId: 'message-0', items: { 0: { choice: 'override', text: 'Green.', answeredAt: at, itemHash, itemNumber: 1 } }, revisions: { 0: at },
  } } });
  await box.says(BOTH);
  expect(box.now(card).status).toBe('open');
  expect(Object.values(progress(box.now(card))!.items).map(({ text }) => text)).toEqual(['Green.', 'Both are done.']);
});

it.each(['in their words', 'with a press'])('leaves only the item that was put off %s, and folds the other one', async (how) => {
  const [first] = itemsOf(askCard());
  const box = inbox(how === 'with a press' ? {} : { answers: { ...NO_ANSWERS, isPutOff: (_card, mark) => mark === first.mark } });
  const at = '2026-12-24T14:05:00.000Z';
  const card = await shop(box, ['Both are done.'], how === 'with a press' ? { metadata: { answeredDecisions: { askMessageId: 'message-0', items: {}, revisions: { 0: at }, held: { 0: at } } } } : {});
  await box.says(BOTH);
  expect(box.now(card).status).toBe('open');
  expect(Object.keys(progress(box.now(card))!.items)).toEqual(['1']);
  // A press on the item that the agent settled since may come from a page that did not show it yet.
  const { 1: fold } = progress(box.now(card))!.items;
  expect([isPressedAfter(fold, Date.now()), isPressedAfter({ ...fold, whose: undefined }, Date.now())]).toEqual([false, true]);
});

it('closes and folds nothing while the agent writes on, and does it without another question once that is over', async () => {
  const box = inbox();
  const at = '2026-12-24T20:30:00.000Z';
  box.thread('shop', [ASK, 'Both are done.'], false, at);
  Object.assign(box.threads.get('shop')!, { isRunning: true, isCut: true });
  const card = box.file();
  await box.look();
  await box.says(BOTH);
  await box.look(new AskReader({ ...box.deps, activity: () => new Map([['shop', { at, isRunning: true }]]) }));
  expect([box.now(card).status, box.changed.mock.calls.filter(([, closed]) => closed)]).toEqual(['open', []]);
  Object.assign(box.threads.get('shop')!, { isRunning: false, isCut: false });
  await box.look();
  expect([box.now(card).status, box.asked.length]).toEqual(['done', 1]);
});

const day = (at: At, words: string, more: Parameters<typeof item>[1] = {}) => [item(at('Which colour')), item(at('Can you look'), { needed: when(at(words), 'Tue'), ...more })];

it('gives an ask no day that the person gave another one', async () => {
  const box = inbox({ isForOther: (_card, messageId) => messageId === 'message-1' });
  const items = [TWO[0], { ...TWO[1], deadlinePkt: '26 Dec', deadlineAt: '2026-12-26T18:59:00.000Z' }];
  const card = await shop(box, [['person', 'Move it to Tuesday.']], { items });
  await box.says((at) => day(at, 'Move it to'));
  expect(box.now(card).items).toEqual(card.items);
});

it('gives a day no more that the person took back, and gives the next one that they write', async () => {
  const box = inbox();
  const moved: Said = ['person', 'Move the page to Tuesday.'];
  const card = await shop(box, [moved]);
  await box.says((at) => day(at, 'Move the page'));
  expect(box.now(card).items[1].needed).toMatchObject({ day: '2026-12-29', saidBy: 'person', messageId: 'message-1' });
  box.asks.takeDayOff(card.id, 1, '2026-12-29');
  expect(box.now(card).items).toEqual(card.items);
  box.thread('shop', [ASK, moved, 'I look at the menu meanwhile.']);
  await box.look();
  await box.says((at) => day(at, 'Move the page'));
  expect([box.now(card).items, box.asked.length]).toEqual([card.items, 2]);
  box.thread('shop', [ASK, moved, 'I look at the menu meanwhile.', ['person', 'On Tuesday then.']]);
  await box.look();
  await box.says((at) => day(at, 'On Tuesday then'));
  expect(box.now(card).items[1].needed).toMatchObject({ day: '2026-12-29', messageId: 'message-3' });
});

it('gives a day no more that the person took back, also when the agent says it once more', async () => {
  const box = inbox();
  const said: Said[] = [['person', 'Move the page to Tuesday.'], 'Fine, I ask again on Tuesday.'];
  const card = await shop(box, said);
  await box.says((at) => day(at, 'Fine, I ask'));
  expect(box.now(card).items[1].needed).toMatchObject({ day: '2026-12-29', saidBy: 'agent' });
  // Another day of the agent is its own, and stays.
  box.asks.takeDayOff(card.id, 1, '2026-12-31');
  expect(box.now(card).items[1].needed).toBeDefined();
  box.asks.takeDayOff(card.id, 1, '2026-12-29');
  expect(box.now(card).items).toEqual(card.items);
  box.thread('shop', [ASK, ...said, 'The menu is done, the page comes on Tuesday.']);
  await box.look();
  await box.says((at) => day(at, 'The menu is done'));
  expect([box.now(card).items, box.asked.length]).toEqual([card.items, 2]);
});

it('reads a new card before all that lay there', async () => {
  const box = inbox();
  for (const name of ['one', 'two', 'three', 'four']) {
    box.thread(name, [ASK]);
    box.file({ threadId: name });
  }
  await box.look();
  box.thread('new', [ASK]);
  box.file({ threadId: 'new', askCreatedAt: '2026-12-24T15:00:00.000Z' });
  await box.look();
  await box.says(() => [], 0);
  expect(box.asked.at(-1)!.about.key).toContain('new');
});

it('lets the alert of a card go by itself when its reading takes too long, and holds none of a sign-in', async () => {
  const box = inbox({ waitMs: 40 });
  box.thread('shop', [ASK]);
  const card = box.file();
  expect(box.asks.isAwaited(card)).toBe(true);
  expect(box.asks.isAwaited(box.file({ threadId: 'bank', kind: 'auth_grant' }))).toBe(false);
  await new Promise((done) => setTimeout(done, 60));
  expect(box.changed.mock.calls).toEqual([[expect.objectContaining({ id: card.id }), false]]);
  expect(box.asks.isAwaited(card)).toBe(false);
});

it('forgets what was read with the card, and with the machine of its thread', async () => {
  const box = inbox();
  const kept = () => (box.store.db.prepare('SELECT thread_id AS id FROM ask_readings ORDER BY id').all() as { id: string }[]).map(({ id }) => id);
  for (const threadId of ['shop', '@studio/shop', 'bakery']) {
    box.thread(threadId, [ASK, 'Both are done.']);
    box.file({ threadId });
    await box.look();
    await box.says(threadId === 'bakery' ? () => [] : BOTH);
  }
  expect(kept()).toEqual(['@studio/shop', 'bakery', 'shop']);
  box.store.asksRead.forgetThreads('@studio/');
  expect([kept(), box.store.asksRead.get('@studio/shop', 'message-0')]).toEqual([['bakery', 'shop'], undefined]);
  // The one that still waits keeps its reading, however long ago that was.
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86_400_000);
  box.store.pruneOldResolvedCards();
  vi.restoreAllMocks();
  expect([kept(), box.store.asksRead.get('shop', 'message-0')]).toEqual([['bakery'], undefined]);
});

/** Everything that is kept of the readings and of what they did. */
const allKept = ({ store }: Inbox) => JSON.stringify([store.db.prepare('SELECT * FROM ask_readings').all(), store.db.prepare('SELECT * FROM cards').all(), store.listRecentAudit(50)]);

it.each<[what: string, card: Partial<InboxCard>, said: string]>([
  ['an access is asked for', { kind: 'auth_grant' }, 'It is harbour-7-lamp.'],
  ['an ask wants a password', { items: [rule('What is the password of the till?'), TWO[1]] }, 'Sure, take harbour-7-lamp for both.'],
])('keeps private words out when %s', async (_what, given, said) => {
  const box = inbox();
  const card = await shop(box, [['person', `${said} See https://harbour.example/enter`], ['person', 'I need until Tuesday, take harbour-7-lamp meanwhile.']], given);
  const { question } = box.asked[0];
  expect(question.prompt).not.toMatch(/harbour|Sure, take/);
  if (given.kind === 'auth_grant') expect(question.prompt).toContain('I need until Tuesday, take [redacted] meanwhile.');
  else expect(question.messages.filter(({ by }) => by === 'person').map(({ text }) => text)).toEqual(['[redacted]', '[redacted]']);
  // Even if the plan invents a secret, it stays off the card.
  await box.says((at) => ({
    title: 'The till with harbour lamp',
    items: [item(at('Can you look'), { guesses: [2], ask: 'Is the page fine with harbour lamp?', about: 'It is harbour lamp.' })],
  }));
  expect(box.now(card).status).toBe('open');
  expect(allKept(box)).not.toContain('harbour');
});

it('sends no password, code or key that the person wrote to the plan, and keeps none', async () => {
  const box = inbox();
  const key = 'q8Zt4Kp2Lm9Xv7Rb3Nw6Hs1Jd5Fg0Cy_QaZ';
  const card = await shop(box, [['person', `Take green, see https://shop.example/menu?colour=green. The password is harbour-7-lamp, the PIN is 4711.\nThe key: ${key}`]]);
  const { prompt } = box.asked[0].question;
  expect(prompt).toContain('Take green, see [link 1]');
  expect(prompt).toContain('The password is [redacted], the PIN is [redacted]');
  await box.says((at) => ({ guesses: [settled(1, at('Take green')), settled(2, at('The password'))] }));
  expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'The password is [redacted], the PIN is [redacted]' });
  for (const secret of ['harbour', '4711', key, 'shop.example']) expect(prompt + allKept(box)).not.toContain(secret);
});

it('sends no password that the person gave to an older ask, or that they wrote for a schedule', async () => {
  const box = inbox();
  box.thread('shop', [
    ['other', 'Each day: log in to the till, the password is harbour-7-lamp, and list the orders.'], 'And what is the password of the shop?', ['person', 'bluebird'], ASK, ['person', 'Green.'], ['person', 'nightjar'],
  ]);
  box.file({ askMessageId: 'message-3' });
  await box.look();
  const { prompt } = box.asked[0].question;
  expect(prompt).toContain('log in to the till, the password is [redacted]');
  // The first three replies stay out even when they match an offered word.
  expect(prompt).not.toContain('Green.');
  for (const secret of ['harbour', 'bluebird', 'nightjar']) expect(prompt).not.toContain(secret);
});

it.each([['a code', '482913', '[redacted]'], ['a link', 'https://shop.example/menu?key=1', 'https']])('says only that the person answered when they wrote nothing but %s', async (_what, said, kept) => {
  const box = inbox();
  const card = await shop(box, [['person', said]]);
  await box.says((at) => ({ guesses: [settled(1, at(kept))], items: [item(at('Can you look'))] }));
  expect(progress(box.now(card))!.items).toMatchObject({ 0: { by: 'words', text: '' } });
  box.thread('shop', [ASK, ['person', said], ['person', `${said}.`]]);
  await box.look();
  await box.says((at) => ({ guesses: [settled(1, at('Which colour')), { guess: 2, is: 'settled', line: box.asked.at(-1)!.question.sentences.length }] }));
  expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'operator_confirmed' });
  expect(audits(box.store).map(([, detail]) => detail)).toEqual([null, null]);
});

it.each<[why: string, change: (box: Inbox, card: InboxCard) => void]>([
  ['the person closes the card', ({ store }, { id }) => { store.updateCardStatus(id, 'done', { resolutionNote: 'marked_done_in_inbox' }); }],
  ['the agent asks for something else', ({ file }, { fingerprint }) => { file({ fingerprint, askMessageId: 'message-9', askCreatedAt: '2026-12-24T15:00:00.000Z' }); }],
  ['a rule finds other things in the message', ({ file }) => { file({ items: [TWO[1]] }); }],
])('changes nothing when %s while the plan reads', async (_why, change) => {
  const box = inbox();
  const card = await shop(box, ['Both are done.']);
  const { stillWanted } = box.asked[0].about;
  expect(stillWanted()).toBe(true);
  change(box, card);
  const then = box.now(card);
  expect(stillWanted()).toBe(false);
  await box.says(BOTH);
  expect(box.now(card)).toEqual(then);
});

it('asks nothing while the person answers, and nothing of what has a form of its own', async () => {
  let isBusy = true;
  const box = inbox({ isBusy: () => isBusy });
  await shop(box);
  isBusy = false;
  box.file({ threadId: 'draft', kind: 'outbound_draft', metadata: { draftId: 'draft-1' } });
  box.file({ threadId: 'question', metadata: { t3RuntimeRequest: { requestId: 'request-1' } } });
  box.file({ threadId: 'failed', kind: 'failed_run', items: [] });
  box.store.updateCardStatus(box.file({ threadId: 'later' }).id, 'snoozed', { snoozedUntil: new Date(Date.now() + 60_000).toISOString() });
  await box.look();
  expect(box.asked).toEqual([]);
});

it('holds the alert of a new card until it is read, or until that takes too long', async () => {
  const box = inbox({ waitMs: 200 });
  box.thread('shop', [ASK]);
  const card = box.file();
  expect(box.asks.isAwaited(card)).toBe(true);
  // Nobody has said yet that there is something new.
  await new Promise((done) => setTimeout(done, 25));
  expect(box.asked).toHaveLength(1);
  await box.says((at) => [item(at('Which colour')), item(at('Can you look'))]);
  expect(box.asks.isAwaited(card)).toBe(false);
  expect(box.changed).toHaveBeenCalledWith(expect.objectContaining({ id: card.id }), false);

  box.thread('slow', [ASK]);
  const slow = box.file({ threadId: 'slow' });
  expect(box.asks.isAwaited(slow)).toBe(true);
  await vi.waitFor(() => expect(box.asks.isAwaited(slow)).toBe(false));
});

it('lets the alert go when no plan can read it, and tries again later', async () => {
  const box = inbox();
  box.thread('shop', [ASK]);
  const card = box.file();
  expect(box.asks.isAwaited(card)).toBe(true);
  await box.look();
  await box.says({ none: 'no-room', why: 'Enough for now.' });
  expect(box.asks.isAwaited(card)).toBe(false);
  expect(box.changed).toHaveBeenCalledOnce();
  await box.look();
  expect(box.asked).toHaveLength(1);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60_000);
  await box.look();
  vi.restoreAllMocks();
  expect(box.asked).toHaveLength(2);
});

it('does not ask twice for an answer that nobody can use', async () => {
  const box = inbox();
  const card = await shop(box);
  await box.says({ none: 'unusable', why: 'It broke the rules.' });
  await box.look();
  expect(box.asked).toHaveLength(1);
  expect(box.now(card)).toEqual(card);
});

it('waits with nothing while no plan may read', async () => {
  const box = inbox({ canRead: () => false });
  const card = await shop(box);
  expect([box.asks.isAwaited(card), box.asked.length, box.conversations.mock.calls.length]).toEqual([false, 0, 0]);
});

it('reads nothing of a group that the person hid, also when they hide it while the plan is asked', async () => {
  const hidden = new Set<string>();
  const box = inbox({ mayRead: () => ({ workspace }) => !hidden.has(workspace) });
  hidden.add('general');
  const card = await shop(box, ['Both are done.']);
  expect([box.asks.isAwaited(card), box.conversations.mock.calls.length]).toEqual([false, 0]);
  hidden.clear();
  await box.look();
  expect(box.asked).toHaveLength(1);
  hidden.add('general');
  expect(box.asked[0].about.stillWanted()).toBe(false);
  await box.says(BOTH);
  expect(box.now(card)).toEqual(card);
});

it('forgets what was read when the person takes back that a plan may read', async () => {
  const box = inbox();
  const card = await shop(box, ['For the start page I need you by Tuesday.']);
  const closed = box.file({ threadId: 'menu' });
  box.thread('menu', [ASK, 'Both are done.']);
  await box.says((at) => [item(at('Which colour')), item(at('Can you look'), { guesses: [2], needed: when(at('For the start page'), 'Tue') })]);
  await box.look();
  await box.says(BOTH);
  expect([box.now(card).items[1].needed?.day, box.now(closed).status]).toEqual(['2026-12-29', 'done']);
  box.asks.forget();
  expect(box.now(card).items).toEqual(card.items);
  expect(box.now(card).metadata).toEqual(card.metadata);
  expect(box.now(closed).status).toBe('done');
  expect(box.store.db.prepare('SELECT * FROM ask_readings').all()).toEqual([]);
});

it('tells another card of the same ask what was read', async () => {
  const box = inbox();
  await shop(box, ['Both are done.']);
  await box.says(BOTH);
  // A paired link files what it reads as a card of its own.
  const { card } = box.store.upsertCard(askCard({ fingerprint: 'by-the-link' }), { card: null, askedAgain: false });
  await box.look();
  expect(box.now(card).status).toBe('done');
  expect(box.asked).toHaveLength(1);
});

describe('what the page shows of it', () => {
  const answers = (...says: string[]) => says.map((one) => ({ says: one, effect: 'here' as const }));
  const COLOUR = 'Which colour gets the menu?';
  const COLOURS = (at: At, more: object = {}) => item(at('Which colour'), { guesses: [1], ask: COLOUR, answers: answers('green', 'blue'), ...more });
  const PAGE = (at: At, more: object = {}) => item(at('Can you look'), { guesses: [2], ask: 'Can you look at it?', answers: answers('yes'), ...more });
  const shown = (box: Inbox, card: InboxCard) => withReading(box.now(card));
  const asks = (box: Inbox, card: InboxCard) => shown(box, card).items.map(({ ask }) => ask);
  /** What the person does with a question on its page: they answer it, or put it off without a day. */
  const does = (box: Inbox, card: InboxCard, { index, text }: { index: number; text?: string }) => {
    const { metadata, askMessageId } = box.now(card);
    const { items = {}, revisions = {}, held } = progress(box.now(card)) ?? {};
    const at = new Date().toISOString();
    const itemHash = itemsOf(box.now(card))[index].mark;
    box.store.updateCardMetadata(card.id, { ...metadata, answeredDecisions: { askMessageId, revisions: { ...revisions, [index]: at },
      ...(text ? { items: { ...items, [index]: { choice: 'override', text, answeredAt: at, itemHash, itemNumber: index + 1 } }, held } : { items, held: { ...held, [index]: at } }) } });
  };
  it.each(['The PIN of the till.', 'The PIN the bank sent to you.', 'The six-digit code from your phone.', 'The door code.', 'The key for the till.',
    'The password of the till.', 'Your passcode.', 'The shop credentials.', 'The API token.'])('keeps the typed answer to %s out of both copies', async (ask) => {
    for (const text of ['4815', 'It is 4815.', 'cedar and clover']) {
      const box = inbox();
      const body = 'Needs operator: 1. ' + ask + (text === '4815' ? ' ' : '\n') + '2. ' + COLOUR;
      box.thread('shop', [body, ['person', '[Re: ' + ask + ']\n1. Answer: ' + text], 'Thanks.']);
      const card = box.file({ body, summary: ask, items: [rule(ask), rule(COLOUR)] });
      does(box, card, { index: 0, text });
      await box.look();
      const { prompt, messages } = box.asked[0].question;
      expect(prompt).toContain('"answered":true');
      expect(prompt).not.toMatch(/4815|cedar/);
      expect(messages[1].text).toBe('[redacted]');
    }
  });

  it.each(['Review the code for the checkout?', 'Merge the branch with the new key colours?', 'Pin the post to the top?',
    'Which token colours for the button?', 'Shall I rotate the key?', 'Login'])('keeps the answer to %s', (ask) => {
    const q = askQuestion(conversation(ask, ['person', 'yes']), 'message-0', [rule(ask)], {
      answers: { 0: { text: 'yes', answeredAt: '2026-12-24T14:05:00Z' } },
    })!;
    expect(q.prompt).toContain('"answered":"yes"');
    expect(q.messages[1].text).toBe('yes');
  });

  /** The agent writes on, and the plan reads it all again. */
  const readsAgain = async (box: Inbox, body: string, reading: Parameters<Inbox['says']>[0]) => {
    box.thread('shop', [body, 'I look at the prices meanwhile.']);
    await box.look();
    await box.says(reading);
  };

  it('is in the words of the plan, and what the rules filed stays as it is', async () => {
    const box = inbox();
    const card = await shop(box);
    await box.says((at) => [COLOURS(at), PAGE(at)]);
    const { items, askReading } = shown(box, card);
    expect(askReading).toMatchObject({ title: 'A matter', needsYou: true, by: 'Haiku 5.5' });
    expect(items).toMatchObject([
      { ask: COLOUR, mark: hashDecisionItem(TWO[0]), reading: { quote: TWO[0].ask, number: 1, answers: [{ says: 'green' }, { says: 'blue' }] } },
      { ask: 'Can you look at it?', mark: hashDecisionItem(TWO[1]), reading: { number: 2 } },
    ]);
    expect(box.now(card).items).toEqual(card.items);

    // Another reading words the same anew. Nothing changes under the hands of the person, and no answer on its way is refused.
    await readsAgain(box, ASK, (at) => [COLOURS(at, { ask: 'Green or blue?', about: 'The menu.' }), PAGE(at)]);
    expect([box.asked.length, shown(box, card).askReading!.id, asks(box, card)]).toEqual([2, askReading!.id, [COLOUR, 'Can you look at it?']]);
    box.thread('shop', [ASK, 'I look at the prices meanwhile.', 'Blue is not there any more.']);
    await box.look();
    await box.says((at) => [COLOURS(at, { ask: 'Is green fine?', answers: answers('green') }), PAGE(at)]);
    expect(asks(box, card)).toEqual(['Is green fine?', 'Can you look at it?']);
    expect(shown(box, card).askReading!.id).not.toBe(askReading!.id);
  });

  it('shows what the agent wrote above the whole list with the first question that waits', async () => {
    const box = inbox();
    const above = 'Both go to the printer tonight.';
    const items = TWO.map((one, index) => ({ ...one, itemNumber: index + 1, context: above }));
    const card = await shop(box, [], { items, body: `NEEDS YOU\n${above}\n1. ${TWO[0].ask}\n2. ${TWO[1].ask}` });
    await box.says((at) => [COLOURS(at), PAGE(at)]);
    const wrote = () => shown(box, card).items.map(({ reading }) => reading!.wrote);
    expect(wrote()).toEqual([above, undefined]);
    does(box, card, { index: 0, text: 'green' });
    expect(wrote()).toEqual([undefined, above]);
  });

  it('has the words of the rules where the plan says no more', async () => {
    const box = inbox();
    const items = [{ ...TWO[0], itemNumber: 1 }, { ...TWO[1], itemNumber: 2 }];
    const card = await shop(box, [], { items });
    await box.says((at) => [COLOURS(at), item(at('Can you look'), { guesses: [2], ask: TWO[1].ask })]);
    expect(shown(box, card).items).toMatchObject([{ ask: COLOUR }, items[1]]);
    expect(shown(box, card).items[1].reading).toBeUndefined();
  });

  it('has what the rules missed at its place in the message, until it is settled or the plan calls it none', async () => {
    const more = { body: `${ASK}\nShall I use the big letters for it?` };
    const LETTERS = 'Does the menu get big letters?';
    const letters = (at: At) => item(at('Shall I use'), { ask: LETTERS, answers: answers('yes') });
    for (const [is, becomes] of [['no ask', undefined], ['settled', { choice: 'override', text: 'Yes, use them.', by: 'words', itemNumber: 3 }]] as const) {
      const box = inbox();
      const card = await shop(box, [], more);
      await box.says((at) => [COLOURS(at), PAGE(at), letters(at)]);
      expect(shown(box, card).items[2]).toMatchObject({ ask: LETTERS, after: 1, reading: { quote: 'Shall I use the big letters for it?', number: null } });
      expect([box.now(card).items.length, box.now(card).metadata.answeredDecisions]).toEqual([2, undefined]);
      box.thread('shop', [more.body, ['person', 'Yes, use them.']]);
      await box.look();
      // It goes along with the question, like what the rules found.
      expect(box.asked[1].question.prompt).toMatch(/"guess":3,"[^{}]*Shall I use the big letters for it\?/);
      await box.says((at) => ({ guesses: [{ guess: 3, is, line: is === 'settled' ? at('Yes, use')[0] : 0 }], items: [COLOURS(at), PAGE(at)] }));
      expect(asks(box, card)).toEqual([COLOUR, 'Can you look at it?', ...(becomes ? [LETTERS] : [])]);
      expect(progress(box.now(card))?.items[2]).toEqual(becomes && expect.objectContaining(becomes));
      expect(box.now(card).status).toBe('open');
    }
  });

  it('keeps its card open when the rules find that all they know of it is over', async () => {
    const PULL = 'Please merge PR #41.';
    const metadata = { pullRequests: [{ repository: 'made-up/shop', number: 41, state: 'MERGED' }] };
    for (const isMore of [true, false]) {
      const box = inbox();
      const card = await shop(box, [], { kind: 'pr_review', summary: PULL, body: `The menu is ready. Shall I print it too?\n\nNEEDS YOU\n1. ${PULL}`, items: [rule(PULL)], metadata });
      await box.says((at) => [...(isMore ? [item(at('Shall I print'), { ask: 'Print the menu?', answers: answers('yes') })] : []), item(at('Please merge'), { guesses: [1], ask: 'Merge it?' })]);
      reconcileCards(box.store);
      expect(box.now(card)).toMatchObject(isMore ? { status: 'open' } : { status: 'done', resolutionReason: 'pr_merged' });
    }
  });

  it('has each part of what the rules took for one ask, and shows once what they took for two', async () => {
    const box = inbox();
    const both = { body: 'NEEDS YOU\n1. Which colour do you want? And which size?\n2. Shall I print it?\n3. Shall I print it today?' };
    const items = [rule('Which colour do you want? And which size?'), rule('Shall I print it?'), rule('Shall I print it today?')];
    const card = await shop(box, [], { ...both, items });
    await box.says((at) => [
      item(at('Which colour'), { guesses: [1], ask: 'Which colour?', answers: answers('green') }), item(at('And which size'), { guesses: [1], ask: 'Which size?' }),
      item(at('Shall I print it today'), { guesses: [2, 3], ask: 'Print it today?', answers: answers('yes') }),
    ]);
    expect(shown(box, card).items.map(({ ask, after }) => [ask, after])).toEqual([
      ['Which colour?', undefined], ['Print it today?', undefined], ['Shall I print it today?', undefined], ['Which size?', 0]]);
  });

  it('leaves an ask of which the plan says nothing as the rules made it', async () => {
    const box = inbox();
    const letters = { ...rule('Shall I use the **big** letters?', { context: 'Two for the menu:' }), itemNumber: 2 };
    const card = await shop(box, [], { items: [{ ...TWO[0], itemNumber: 1 }, letters], body: `NEEDS YOU\n1. ${TWO[0].ask}\n2. ${letters.ask}` });
    await box.says((at) => [COLOURS(at)]);
    expect(shown(box, card).items).toEqual([expect.objectContaining({ ask: COLOUR }), letters]);
  });

  it('mentions only the fact of an answer on a login card', async () => {
    const box = inbox();
    const card = await shop(box, [], { kind: 'auth_grant' });
    await box.says((at) => [COLOURS(at), PAGE(at)]);
    does(box, card, { index: 0, text: 'Keep the blue one.' });
    await readsAgain(box, ASK, (at) => [PAGE(at)]);
    const { prompt } = box.asked[1].question;
    expect(prompt).toContain('"answered":true');
    expect(prompt).not.toContain('Keep the blue one');
  });

  describe('the price, the message and the credit in one sentence', () => {
    const parts = ['Confirm the yearly price', "send Dana's message", 'top up the phone credit'];
    const summary = parts[0] + ', ' + parts[1] + ' and ' + parts[2] + '.';
    const body = 'NEEDS YOU\nNeeds operator: ' + summary + '\nDefault: Wait. Nothing was sent.';
    const reply = "It is Lee's job";
    const done = 'The yearly price is agreed and Dana has the message.';
    const later: Said[] = [body, ['person', reply], 'Lee owns the phone credit.', done];
    const split = async (box: Inbox, list = true) => {
      const card = await shop(box, [], { summary, body, items: list ? [rule(summary)] : [] });
      await box.says((at) => parts.map((part) => item(at(summary), { kind: 'do', part, guesses: [1], ask: part + '.' })));
      does(box, card, { index: 2, text: reply });
      return card;
    };

    it.each([[true, [3]], [true, [1, 3]], [false, [3]]] as const)('does not reopen an answer under other words, list %s, guesses %j', async (list, guesses) => {
      const box = inbox();
      const card = await split(box, list);
      box.thread('shop', later);
      await box.look();
      const { prompt } = box.asked[1].question;
      const said = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
      expect(said.guesses.map(({ ask }: { ask: string }) => ask)).toEqual(parts);
      expect(said.guesses[2]).toMatchObject({ answered: reply, at: expect.any(String) });
      await box.says((at) => ({
        guesses: [settled(2, at(done))],
        items: [item(at(summary), { guesses: [...guesses], ask: 'Add money to the phone account.' })],
      }));
      expect(shown(box, card).items.map(({ reading }) => reading?.quote)).toEqual(parts);
      expect(progress(box.now(card))!.items).toMatchObject({ 1: { whose: 'agent', text: done }, 2: { text: reply } });
      box.thread('shop', [...later, 'Please confirm the yearly price again.']);
      const newer = box.file({ askMessageId: 'message-4', body: 'Please confirm the yearly price again.', items: [rule(parts[0])] });
      expect(box.now(newer).id).not.toEqual(card.id);
      expect(progress(box.now(card))!.items[2].text).toBe(reply);
    });

    it.each([[3], [1, 3]].map((named) => ({ named })))('matches a reading of the saved rows without receipts for $named', async ({ named }) => {
      const box = inbox();
      const card = box.now(await split(box));
      const found = [rule(summary), ...allItems(card).slice(1).map(({ ask, mark }) => rule(ask, { mark }))];
      const question = askQuestion(conversation(body, done), 'message-0', found)!;
      const read = readAnswer(answerTo(question, (at) => ({
        guesses: [settled(2, at(done))],
        items: [item(at(summary), { guesses: named, ask: 'Add money to the phone account.' })],
      })), question, found);
      if ('wrong' in read) throw new Error(read.wrong);
      const { askReading } = lay(card, read, { by: 'plan', at: new Date().toISOString() });
      expect(allItems({ ...card, metadata: { ...card.metadata, askReading } }).map(({ reading }) => reading?.quote)).toEqual(parts);
    });

    it('keeps a reply received while the plan was reading the sentence', async () => {
      const box = inbox();
      const card = await shop(box, [], { summary, body, items: [rule(summary)] });
      await box.says((at) => parts.map((part) => item(at(summary), { kind: 'do', part, guesses: [1], ask: part + '.' })));
      box.thread('shop', later);
      await box.look();
      does(box, card, { index: 2, text: reply });
      await box.says((at) => [item(at(summary), { guesses: [1, 3], ask: 'Add money to the phone account.' })]);
      expect(shown(box, card).items.map(({ reading }) => reading?.quote)).toEqual(parts);
    });

    it('keeps the price alone when the other two have answers', async () => {
      const box = inbox();
      const card = await split(box);
      does(box, card, { index: 1, text: 'Sent.' });
      await readsAgain(box, body, (at) => [item(at(summary), { guesses: [1], ask: 'What yearly price?' })]);
      expect(shown(box, card).items.map(({ reading }) => reading?.quote)).toEqual(parts);
      expect(Object.keys(progress(box.now(card))!.items)).toEqual(['1', '2']);
    });

    it('reads the old duplicate once after an update and closes it with the reason', async () => {
      const box = inbox();
      const card = await split(box);
      const { metadata } = box.now(card);
      const laid = metadata.askReading as import('./laid.js').LaidReading;
      laid.items[0].words.ask = 'Add money to the phone account.';
      laid.items[0].reading.quote = summary;
      box.store.updateCardMetadata(card.id, metadata);
      expect(asks(box, card)[0]).toContain('phone account');
      box.thread('shop', [...later, ...Array.from({ length: 45 }, (): Said => ['other', 'Scheduled check'])]);
      const { at, messages } = box.threads.get('shop')!;
      const old = createHash('sha1').update(['5', hashDecisionItem(rule(summary))].join('\n')).digest('hex').slice(0, 16);
      box.store.asksRead.put({ ...box.store.asksRead.get('shop', 'message-0')!, asks: old, activity: at, upTo: messages.at(-1)!.id }, null);
      const reader = new AskReader(box.deps);
      open.push(reader);
      await box.look(reader);
      expect(box.asked).toHaveLength(2);
      expect(box.asked[1].question.messages.map(({ text }) => text)).toContain(reply);
      await box.says((at) => ({ guesses: [settled(1, at(done)), settled(2, at(done))] }));
      expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'agent_wrote: ' + done });
      expect(audits(box.store).at(-1)?.[1]).toEqual(done);
      await box.look(reader);
      expect(box.asked).toHaveLength(2);
    });
  });

  describe('of an ask in two parts', () => {
    const SIGN = 'Pick the photo for the door sign, and tell me the opening hours for it.';
    const [PHOTO, HOURS] = ['Which photo gets the sign?', 'Which opening hours stand on it?'];
    const photo = (at: At) => item(at(SIGN), { guesses: [1], part: 'Pick the photo for the door sign', ask: PHOTO });
    const hours = (at: At, guesses: number[] = []) => item(at(SIGN), { guesses, part: 'tell me the opening hours for it', ask: HOURS });

    it.each([['in a list', [rule(SIGN)], [1]], ['in a list, as the plan says of both', [rule(SIGN)], [1, 2]], ['without a list', [], [1]], ['without a list, as the plan says of both', [], [1, 2]]])(
      'keeps the second one waiting on its card once the first has an answer: %s', async (_where, items, guesses) => {
        const box = inbox();
        const body = items.length ? `NEEDS YOU\n1. ${SIGN}` : SIGN;
        const card = await shop(box, [], { items, summary: SIGN, body });
        await box.says((at) => [photo(at), hours(at)]);
        expect(asks(box, card)).toEqual([PHOTO, HOURS]);
        does(box, card, { index: 0, text: 'The one with the door.' });
        box.thread('shop', [body, ['person', 'The one with the door.'], 'Thanks, the photo is in.']);
        await box.look();
        await box.says((at) => [hours(at, guesses)]);
        expect(box.now(card).status).toBe('open');
        expect(asks(box, card)).toEqual([PHOTO, HOURS]);
        expect(shown(box, card).items[1].reading!.quote).toBe('tell me the opening hours for it');
        expect(progress(box.now(card))!.items).toEqual({ 0: expect.objectContaining({ text: 'The one with the door.' }) });
      });

    const AGAIN = 'I still need the photo and the opening hours for the sign.';
    it.each([['by a later sentence, which its card does not show', AGAIN, 'Send the photo and the opening hours?', true], ['by its own, and says no more than the rules', SIGN, SIGN, true], ['by its own, which the first one then shows', SIGN, 'Send the photo and the opening hours?', false]])(
      'takes the second one off only when the first says it, once the plan has one item for both: %s', async (_what, sentence, ask, isKept) => {
        const box = inbox();
        const body = `NEEDS YOU\n1. ${SIGN}`;
        const card = await shop(box, [], { items: [{ ...rule(SIGN), itemNumber: 1 }], summary: SIGN, body });
        await box.says((at) => [photo(at), hours(at)]);
        box.thread('shop', [body, AGAIN]);
        await box.look();
        await box.says((at) => [item(at(sentence), { guesses: [1, 2], ask })]);
        expect(asks(box, card)).toEqual(isKept ? [PHOTO, HOURS] : [ask]);
        does(box, card, { index: 0, text: 'The one with the door.' });
        expect(itemsOf(box.now(card)).length - Object.keys(progress(box.now(card))!.items).length).toBe(isKept ? 1 : 0);
      });

    it('takes the second one off when it stands in what the first one showed before', async () => {
      const box = inbox();
      const body = `NEEDS YOU\n1. ${SIGN} Shall I print it too?`;
      const card = await shop(box, [], { items: [rule(`${SIGN} Shall I print it too?`)], summary: SIGN, body });
      const whole = (at: At, guesses: number[]) => item(at('Pick the photo', 'Shall I print'), { guesses, ask: 'Send both, and is it printed?', answers: answers('yes') });
      const print = (at: At) => item(at('Shall I print'), { ask: 'Is it printed?', answers: answers('yes') });
      await box.says((at) => [whole(at, [1]), print(at)]);
      expect(asks(box, card)).toEqual(['Send both, and is it printed?', 'Is it printed?']);
      await readsAgain(box, body, (at) => [whole(at, [1, 2])]);
      expect(asks(box, card)).toEqual(['Send both, and is it printed?']);
    });

    it('keeps the second one of two with the same words', async () => {
      const box = inbox();
      const body = 'Which size do both signs get?';
      const card = await shop(box, [], { items: [], summary: body, body });
      const size = (at: At, ask: string) => item(at(body), { guesses: [1], ask });
      await box.says((at) => [size(at, 'Which size gets the door?'), size(at, 'Which size gets the window?')]);
      expect(shown(box, card).items.map(({ reading }) => reading!.nth)).toEqual([1, 2]);
      does(box, card, { index: 0, text: 'A4.' });
      box.thread('shop', [body, ['person', 'A4 for the door.'], 'Thanks.']);
      await box.look();
      await box.says((at) => [item(at(body), { guesses: [2], ask: 'Which size gets the window?' })]);
      expect([box.now(card).status, asks(box, card)[1]]).toEqual(['open', 'Which size gets the window?']);
    });
  });

  it('shows the words of the agent that the plan leaves out, and gives all of them to the rules for one more press', async () => {
    const box = inbox();
    const SWITCH = rule('Switch the shop to the new price list?', { context: 'I then send it to all 400 subscribers.' });
    const card = await shop(box, [], { items: [SWITCH, TWO[1]], body: `NEEDS YOU\n1. ${SWITCH.ask}\n   ${SWITCH.context}\n2. ${TWO[1].ask}` });
    await box.says((at) => [item(at('Switch the shop'), { guesses: [1], ask: 'Shall the shop get the new prices?', about: 'The list has the spring prices.', answers: answers('yes', 'no') }), PAGE(at)]);
    const [prices, page] = shown(box, card).items;
    expect(prices).toMatchObject({ context: `The list has the spring prices.\n${SWITCH.context}`, reading: { about: 'The list has the spring prices.', wrote: SWITCH.context } });
    expect([asksOnceMore(prices, 0), asksOnceMore(prices, 1), page.reading!.wrote]).toEqual([true, false, undefined]);
    // None of it is kept with the reading.
    expect(JSON.stringify(box.now(card).metadata)).not.toContain('subscribers');
  });

  describe('is due by the day that the plan reads, or by none', () => {
    // The rules took the day of something else.
    const SUNDAY = { deadlinePkt: 'Sunday', deadlineAt: '2026-12-27T13:00:00.000Z' };
    const TUESDAY = '2026-12-29T18:59:00.000Z';
    const [colour, page] = TWO.map((one) => ({ ...one, ...SUNDAY }));
    const days = (box: Inbox, card: InboxCard) => shown(box, card).items.map(({ deadlineAt }) => deadlineAt);
    const DAYS = `${ASK}\nI need the colour by Tuesday, and I print on Sunday.`;

    it('on each question of a list, and on the card for its alert', async () => {
      const box = inbox();
      const filed = { items: [colour, page], body: DAYS, dueAt: SUNDAY.deadlineAt, defaultDeadlinePkt: SUNDAY.deadlinePkt };
      const card = await shop(box, [], filed);
      const reads = (needed?: true) => (at: At) => [COLOURS(at, needed && { needed: when(at('I need the colour'), 'Tue') }), PAGE(at)];
      await box.says(reads(true));
      expect([days(box, card), box.now(card).dueAt]).toEqual([[TUESDAY, null], TUESDAY]);
      // It stays so with the next pass of a reader of T3, and with the next reading.
      box.file(filed);
      await readsAgain(box, DAYS, reads(true));
      expect([days(box, card), box.now(card).dueAt]).toEqual([[TUESDAY, null], TUESDAY]);
      expect(box.store.asFiled(card.id)).toMatchObject({ dueAt: SUNDAY.deadlineAt, items: [SUNDAY, SUNDAY] });
      box.thread('shop', [DAYS, 'I look at the prices meanwhile.', 'Take your time.']);
      await box.look();
      await box.says(reads());
      expect([days(box, card), box.now(card)]).toMatchObject([[null, null], { dueAt: null, defaultDeadlinePkt: null }]);
      // What the person gave it counts before all of that.
      does(box, card, { index: 1, text: 'It is fine.' });
      expect(box.now(card).dueAt).toBeNull();
    });

    it('but by the hour at which the agent acts by itself, where the plan reads neither that nor a day', async () => {
      const box = inbox();
      const [ask, does] = ['May I pay back the 240 EUR?', 'I pay it back on Monday at 18:00.'];
      const MONDAY = { deadlinePkt: 'Monday 18:00', deadlineAt: '2026-12-28T13:00:00.000Z' };
      const card = await shop(box, [], { items: [rule(ask, { hasDefault: true, defaultAction: does, ...MONDAY })], summary: ask, body: `RUNNING\nNeeds operator: ${ask}\nDefault: ${does}`, dueAt: MONDAY.deadlineAt, defaultDeadlinePkt: MONDAY.deadlinePkt });
      await box.says((at) => [item(at('May I pay'), { guesses: [1], answers: answers('yes') })]);
      expect(shown(box, card).items).toMatchObject([{ defaultAction: does, ...MONDAY }]);
      expect(box.now(card).dueAt).toBe(MONDAY.deadlineAt);
    });

    it.each([['as one ask', 1], ['in two parts', 2]])('on a card without a list, %s', async (_what, parts) => {
      const plain = { items: [], summary: 'Shall I print the menu?', body: 'Shall I print the menu? Which size do you want? I need both by Tuesday, and I print on Sunday.', dueAt: SUNDAY.deadlineAt, defaultDeadlinePkt: SUNDAY.deadlinePkt };
      const reads = (...needed: (string | null)[]) => (at: At) => ['Shall I print', 'Which size'].slice(0, parts).map((ask, index) =>
        item(at(ask), { ...(index === 0 && { guesses: [1], ask: plain.summary }), needed: needed[index] ? when(at('I need both'), needed[index]!, '', needed[index] === 'Sun' ? 'from' : 'by') : [] }));
      const box = inbox();
      const card = await shop(box, [], plain);
      await box.says(reads('Tue', 'Tue'));
      expect(box.now(card).dueAt).toBe(TUESDAY);
      box.file(plain);
      expect(box.now(card).dueAt).toBe(TUESDAY);
      // One that has no day waits now, whatever the other one has.
      await readsAgain(box, plain.body, reads('Tue', null));
      expect(box.now(card).dueAt).toBe(parts === 1 ? TUESDAY : null);
      box.thread('shop', [plain.body, 'I look at the prices meanwhile.', 'I wait.']);
      await box.look();
      await box.says(reads(null, null));
      expect(box.now(card)).toMatchObject({ dueAt: null, defaultDeadlinePkt: null });
      expect(box.store.asFiled(card.id).dueAt).toBe(SUNDAY.deadlineAt);
      // The day from which on somebody can do it is the one of its alert too.
      box.thread('shop', [plain.body, 'I look at the prices meanwhile.', 'I wait.', 'Still.']);
      await box.look();
      await box.says(reads('Sun', 'Sun'));
      expect(box.now(card)).toMatchObject({ dueAt: '2026-12-27T18:59:00.000Z', defaultDeadlinePkt: '27 Dec' });
    });
  });

  it('leaves an item that has an answer as the person saw it', async () => {
    const box = inbox();
    const answer = { choice: 'override', text: 'Green.', answeredAt: '2026-12-24T14:05:00.000Z', itemHash: hashDecisionItem(TWO[0]), itemNumber: 1 };
    const card = await shop(box, [], { metadata: { answeredDecisions: { askMessageId: 'message-0', items: { 0: answer }, revisions: { 0: answer.answeredAt } } } });
    await box.says((at) => [COLOURS(at), PAGE(at)]);
    expect(asks(box, card)).toEqual([TWO[0].ask, 'Can you look at it?']);
    expect(progress(box.now(card))?.items[0]).toMatchObject({ text: 'Green.' });
  });

  it('names a question by its words once another has its number', async () => {
    const box = inbox();
    const twice = { body: `${ASK}\n\nAnd for the shop:\n1. Which size does the sign get?`, items: [{ ...TWO[0], itemNumber: 1 }, { ...TWO[1], itemNumber: 2 }] };
    const colour = (at: At) => item(at('Which colour'), { guesses: [1], ask: TWO[0].ask });
    const sign = (at: At) => item(at('Which size'), { ask: 'Which size gets the sign?' });
    const card = await shop(box, [], twice);
    const prefixes = () => shown(box, card).items.map((one, index) => itemPrefix(one, index, true));
    await box.says((at) => [colour(at), PAGE(at)]);
    expect(prefixes()).toEqual(['1. ', '2. ']);
    await readsAgain(box, twice.body, (at) => [colour(at), PAGE(at), sign(at)]);
    expect(prefixes()).toEqual([`1, “${TWO[0].ask}”: `, '2. ', '1, “Which size does the sign get?”: ']);
  });

  describe('beside what the person did', () => {
    const LETTERS = 'Shall I use the big letters for it?';
    const letters = (at: At) => item(at('Shall I use'), { ask: 'Does the menu get big letters?', answers: answers('yes') });
    const NO_LETTERS = (at: At) => ({ guesses: [{ guess: 3, is: 'no ask' as const, line: 0 }], items: [COLOURS(at), PAGE(at)] });
    /** A card with one question more than the rules found, once the person did this with it. */
    const after = async (...did: Parameters<typeof does>[2][]) => {
      const box = inbox();
      const card = await shop(box, [], { body: `${ASK}\n${LETTERS}` });
      await box.says((at) => [COLOURS(at), PAGE(at), letters(at)]);
      for (const one of did) does(box, card, one);
      return { box, card };
    };

    it('stays in place of closing its card, until a plan reads the new words of the agent', async () => {
      for (const isAll of [false, true]) {
        const { box, card } = await after({ index: 0, text: 'Green.' }, { index: 1, text: 'It is fine.' }, ...(isAll ? [{ index: 2, text: 'Yes.' }] : []));
        const body = `${ASK}\nShall I take large letters for it?`;
        for (let pass = 0; pass < 2; pass += 1) box.file({ body });
        expect([box.now(card).status, box.now(card).resolutionNote]).toEqual(isAll ? ['done', 'all_decisions_answered'] : ['open', null]);
        if (isAll) continue;
        expect(asks(box, card)[2]).toBe('Does the menu get big letters?');
        await readsAgain(box, body, NO_LETTERS);
        expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'all_decisions_answered' });
        // Who opens it again wants to see it.
        box.store.updateCardStatus(card.id, 'open');
        box.store.movedByHand([card.id]);
        box.thread('shop', [body, 'The prices are in.']);
        await box.look();
        await box.says(NO_LETTERS);
        expect(box.now(card).status).toBe('open');
      }
    });

    it('stays when they put it off, whatever a plan calls it', async () => {
      const { box, card } = await after({ index: 2 });
      await readsAgain(box, `${ASK}\n${LETTERS}`, NO_LETTERS);
      expect([box.now(card).status, asks(box, card).length]).toEqual(['open', 3]);
    });
  });

  it('has nothing of an ask in a later message, which gets a card of its own', async () => {
    const box = inbox();
    const card = await shop(box, ['May I order the paper for it?']);
    await box.says((at) => [COLOURS(at), PAGE(at), item(at('May I order'), { ask: 'May the paper be ordered?' })]);
    expect(asks(box, card)).toEqual([COLOUR, 'Can you look at it?']);
  });

  it('says of a password only what the rules say', async () => {
    const box = inbox();
    const PASSWORD = 'What is the password of the till?';
    const card = await shop(box, [], { items: [rule(PASSWORD), TWO[1]], body: `NEEDS YOU\n1. ${PASSWORD}\n2. ${TWO[1].ask}` });
    await box.says((at) => [item(at('What is the password'), { guesses: [1], ask: 'Which one opens the till?' }), PAGE(at)]);
    // Nor has a card that asks for one any other words than those of the agent.
    expect(shown(box, card).items.map(({ ask, reading }) => [ask, reading?.answers.length])).toEqual([[PASSWORD, undefined], [TWO[1].ask, 1]]);
    // A card without a list shows all that was read in place of its message, or nothing.
    const plain = box.file({ threadId: 'plain', items: [], summary: PASSWORD, body: `The page is up.\n\n${PASSWORD} And which colour?` });
    box.thread('plain', [plain.body]);
    await box.look();
    await box.says((at) => [item(at('What is the password'), { guesses: [1], ask: 'Which one opens the till?' }), item(at('And which colour'), { ask: COLOUR })]);
    expect(shown(box, plain)).toEqual(box.now(plain));
  });

  describe('on a card without a list', () => {
    const PRINT = { items: [], summary: 'Shall I print the menu?', body: 'The page is up. Shall I print the menu? Which size do you want?' };
    const print = (at: At) => item(at('Shall I print'), { guesses: [1], ask: 'Print the menu?', answers: answers('yes') });
    const size = (at: At) => item(at('Which size'), { ask: 'Which size gets it?' });

    it('is the ask that the card has had from the start, or each of several', async () => {
      const box = inbox();
      const card = await shop(box, [], PRINT);
      const [{ mark }] = itemsOf(card);
      await box.says((at) => [print(at)]);
      expect(shown(box, card).items).toMatchObject([{ ask: 'Print the menu?', mark, after: -1, reading: { answers: [{ says: 'Yes.' }] } }]);
      expect([itemsOf(box.now(card))[0].mark, box.now(card).items]).toEqual([mark, []]);
      await readsAgain(box, PRINT.body, (at) => [print(at), size(at)]);
      expect(asks(box, card)).toEqual(['Print the menu?', 'Which size gets it?']);
    });

    it('is not taken back where the agent says that it needs the person, as a whole or part by part', async () => {
      const none = (...guesses: number[]) => () => ({ guesses: guesses.map((guess) => ({ guess, is: 'no ask' as const, line: 0 })) });
      for (const [body, status] of [[`${PRINT.body}\n\nNEEDS YOU`, 'open'], [PRINT.body, 'done']] as const) {
        for (const parts of [[print], [print, size]]) {
          const box = inbox();
          const card = await shop(box, [], { ...PRINT, body });
          await box.says((at) => parts.map((part) => part(at)));
          expect(asks(box, card)).toHaveLength(parts.length);
          await readsAgain(box, body, none(...parts.map((_, index) => index + 1)));
          expect(box.now(card).status).toBe(status);
          // The card asks what it did before a plan found parts in that.
          if (status === 'open' && parts.length > 1) expect([asks(box, card), itemsOf(box.now(card))]).toMatchObject([[], [{ ask: PRINT.summary }]]);
        }
      }
    });

    const DUE = '2026-12-25T13:00:00.000Z';
    const LATER = { ...PRINT, body: `${PRINT.body}\nDefault: I print it at 18:00.`, recommendedDefault: 'I print it at 18:00.', dueAt: DUE, defaultDeadlinePkt: '18:00' };
    const byItself = (at: At) => [{ ...print(at), default: [{ lines: at('Default:'), effect: 'here' as const }] }, size(at)];

    it('is due when the agent acts by itself, also as a part, and is settled by the words of the person alone then', async () => {
      const box = inbox();
      const card = await shop(box, [], LATER);
      await box.says(byItself);
      expect(shown(box, card).items.map(({ deadlineAt, deadlinePkt }) => [deadlineAt, deadlinePkt])).toEqual([[DUE, '18:00'], [null, null]]);
      does(box, card, { index: 1, text: 'A4.' });
      expect(box.now(card)).toMatchObject({ dueAt: DUE, defaultDeadlinePkt: '18:00' });

      box.thread('shop', [LATER.body, 'All of that is done.']);
      await box.look();
      await box.says((at) => ({ guesses: [settled(1, at('All of that')), settled(2, at('All of that'))] }));
      expect(box.now(card)).toMatchObject({ status: 'open', dueAt: DUE });
      box.thread('shop', [LATER.body, 'All of that is done.', ['person', 'Thanks, print it.']]);
      await box.look();
      await box.says((at) => ({ guesses: [settled(1, at('Thanks'))] }));
      expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'Thanks, print it.' });
    });

    it('is over with its pull request only when that is all it asks', async () => {
      const PULL = 'Please merge PR #41.';
      const metadata = { pullRequests: [{ repository: 'made-up/shop', number: 41, state: 'MERGED' }] };
      for (const isMore of [true, false]) {
        const box = inbox();
        const body = `The menu is ready. Shall I print it too?\n\n${PULL}`;
        const card = await shop(box, [['person', 'I looked at the pull request.']], { kind: 'pr_review', items: [], summary: PULL, body, metadata });
        await box.says((at) => (isMore ? { guesses: [settled(1, at('I looked'))], items: [item(at('Shall I print'), { ask: 'Print the menu?', answers: answers('yes') })] }
          : [item(at('Please merge'), { guesses: [1], ask: 'Merge it?', answers: answers('yes') })]));
        expect(asks(box, card)).toEqual([isMore ? 'Print the menu?' : 'Merge it?']);
        reconcileCards(box.store);
        expect(box.now(card)).toMatchObject(isMore ? { status: 'open' } : { status: 'done', resolutionReason: 'pr_merged' });
      }
    });

    it('stays one ask when the person wrote about it before', async () => {
      const box = inbox({ answers: { ...NO_ANSWERS, readFor: () => [{} as never] } });
      const card = await shop(box, [], PRINT);
      await box.says((at) => [print(at), size(at)]);
      expect([asks(box, card), shown(box, card).askReading?.title]).toEqual([[], 'A matter']);
    });
  });

  it('shows whoever gives a password or a key the words of the agent', async () => {
    const box = inbox();
    const KEY = 'Send me the API key of the shop.';
    const ALSO = 'And what is the password of the till?';
    const card = await shop(box, [], { items: [rule(KEY), TWO[1]], body: `NEEDS YOU\n1. ${KEY}\n2. ${TWO[1].ask}\n\n${ALSO}` });
    await box.says((at) => [item(at('Send me'), { guesses: [1], ask: 'Which one opens the shop?', answers: answers('yes') }), PAGE(at), item(at(ALSO), { ask: 'Which one opens the till?', about: 'It is new.' })]);
    const { items } = shown(box, card);
    expect(items.map(({ ask }) => ask)).toEqual([KEY, 'Can you look at it?', ALSO]);
    expect([items[0].reading, items[2].reading!.about]).toEqual([undefined, '']);
    // One that only speaks of a key is none of these.
    const other = box.file({ threadId: 'other', items: [rule('Shall I change the API key of the shop?')], body: 'NEEDS YOU\nNeeds operator: Shall I change the API key of the shop?' });
    box.thread('other', [other.body]);
    await box.look();
    await box.says((at) => [item(at('Shall I change'), { guesses: [1], ask: 'Shall the shop get a new API key?', answers: answers('yes', 'no') })]);
    expect(asks(box, other)).toEqual(['Shall the shop get a new API key?']);
  });

  it('comes with an update for what was read before that, without another question', async () => {
    const box = inbox();
    const card = await shop(box);
    await box.says((at) => [COLOURS(at), PAGE(at)]);
    const { items } = shown(box, card);
    // As the version before this one left them: it kept the whole reading, and gave the card none of its words.
    const { asksRead } = box.store;
    const { marks: _, ...reading } = asksRead.reading('shop', 'message-0')!;
    asksRead.put(asksRead.get('shop', 'message-0')!, reading);
    const { askReading: __, ...metadata } = box.now(card).metadata;
    box.store.updateCardMetadata(card.id, metadata);
    expect(shown(box, card).items).toMatchObject(TWO);
    const updated = new AskReader(box.deps);
    open.push(updated);
    await box.look(updated);
    expect(shown(box, card).items).toEqual(items);
    expect(asks(box, card)).toEqual([COLOUR, 'Can you look at it?']);
    expect(box.asked).toHaveLength(1);
  });

  it('is asked for once more where a version before this one gave an ask the time of the rules in place of its day', async () => {
    const TUESDAY = { day: '2026-12-29', at: null, is: 'by' as const, quote: 'I need the colour by Tuesday.', messageId: 'message-0', saidBy: 'agent' as const };
    const box = inbox();
    const card = await shop(box, [], { items: [{ ...TWO[0], deadlinePkt: 'Sunday', deadlineAt: '2026-12-27T13:00:00.000Z' }, TWO[1]], body: `${ASK}\nI need the colour by Tuesday.` });
    const reads = (at: At) => [COLOURS(at, { needed: when(at('I need the colour'), 'Tue') }), PAGE(at)];
    await box.says(reads);
    const { asksRead } = box.store;
    const { marks: _, ...reading } = asksRead.reading('shop', 'message-0')!;
    const { askReading: __, askRead: ___, ...metadata } = box.now(card).metadata;
    for (const [needed, times] of [[TUESDAY, 1], [undefined, 2]] as const) {
      asksRead.put(asksRead.get('shop', 'message-0')!, { ...reading, items: [{ ...reading.items[0], needed, deadlinePkt: 'Sunday', deadlineAt: '2026-12-27T13:00:00.000Z' }, reading.items[1]] });
      box.store.updateCardMetadata(card.id, metadata);
      // As it is after a start.
      const updated = new AskReader({ ...box.deps, store: Object.assign(Object.create(box.store), { asksRead: new AskReadings(box.store.db) }) });
      open.push(updated);
      await box.look(updated);
      expect(asks(box, card)).toEqual([COLOUR, 'Can you look at it?']);
      expect(box.asked).toHaveLength(times);
    }
    await box.says(reads);
    expect(box.now(card).items[0]).toMatchObject({ needed: TUESDAY });
  });

  it('stays while the message says what was read, and goes with those words', async () => {
    const box = inbox();
    const card = await shop(box);
    await box.says((at) => [COLOURS(at), PAGE(at)]);
    box.file({ body: `Good news first.\n\n${ASK}` });
    expect(asks(box, card)).toEqual([COLOUR, 'Can you look at it?']);
    box.file({ body: ASK.replace('green or blue', 'red or blue') });
    expect(shown(box, card)).toMatchObject({ items: TWO });
    expect(shown(box, card).askReading).toBeUndefined();
  });

  it('is not waited for on a card that lay there when its workspace is opened to the plan', async () => {
    let may = false;
    const box = inbox({ mayRead: () => () => may });
    box.thread('shop', [ASK]);
    const card = box.file();
    expect(box.asks.waitsSince(card)).toBeUndefined();
    await box.look();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ASK_READ_WAIT_MS);
    may = true;
    expect(box.asks.waitsSince(card)).toBeUndefined();
    vi.restoreAllMocks();
  });

  it('is waited for on a card that came while the server runs, for twenty seconds at most', async () => {
    const box = inbox();
    box.thread('shop', [ASK]);
    const card = box.file();
    const since = box.asks.waitsSince(card);
    expect(Date.now() - Date.parse(since!)).toBeLessThan(1000);
    expect(box.asks.waitsSince(card)).toBe(since);
    // One that lay there when the server started had its buttons already, and so had one that the person had put off. A sign-in runs out.
    const isLater = box.file({ threadId: 'later' });
    box.store.updateCardStatus(isLater.id, 'snoozed', { snoozedUntil: '2026-12-24T14:30:00.000Z' });
    const again = new AskReader(box.deps);
    open.push(again);
    const signIn = box.file({ threadId: 'till', kind: 'auth_grant' });
    const back = box.file({ threadId: 'later' });
    expect(back.status).toBe('open');
    expect([card, signIn, back].map((one) => again.waitsSince(one))).toEqual([undefined, undefined, undefined]);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ASK_READ_WAIT_MS);
    expect(box.asks.waitsSince(card)).toBeUndefined();
    vi.restoreAllMocks();

    await box.look();
    expect(box.asks.waitsSince(card)).toBe(since);
    box.changed.mockClear();
    await box.says({ none: 'no-room', why: 'Enough for now.' });
    // Nobody can read it, so the page hears that the buttons can show.
    expect([box.asks.waitsSince(card), box.changed.mock.calls.length]).toEqual([undefined, 1]);
  });
});

it('counts an ordinary reading against the same thread after a restart with discovery on', async () => {
  const box = inbox();
  await shop(box);
  expect(box.asked).toHaveLength(1);
  await box.says({ none: 'no-room', why: 'full' });
  box.asks.close();
  const read = vi.fn(async () => ({ data: { quote: '' }, by: 'Test plan' }));
  const next = new AskReader({ ...box.deps, canRead: () => false, endings: {
    canRead: () => true, mayRead: () => () => true, read,
    candidates: () => Array.from({ length: 6 }, (_, i) => ({
      threadId: 'shop', id: String(i), digest: String(i), at: i, workspace: 'general', groupId: null,
      current: () => true, contains: () => true, found: vi.fn(),
      conversation: async () => [{ ...conversation('Finished.')[0], id: String(i) }],
    })).filter(({ id }) => box.store.asksRead.ending('shop', id, id) === undefined),
  } });
  open.push(next);
  await box.look(next);
  expect(read).toHaveBeenCalledTimes(5);
});

describe('what stays with a row when a reading changes', () => {
  it('keeps replies to an access request out of both the reading and the card', async () => {
    const box = inbox();
    await shop(box, ['What is the password of the shop?', ['other', 'Scheduled check.'], 'All green.',
      ['person', 'It is harbour-7-lamp, and take the green one.'], ['person', 'Or cedar and clover.'],
      'Thanks.', ['person', 'Or another one.'], ['person', 'It is harbour-7-lamp, and I checked the page.']]);
    const { question } = box.asked[0];
    expect(question.messages.filter(({ by }) => by === 'person').map(({ text }) => text))
      .toEqual(['[redacted]', '[redacted]', '[redacted]', 'It is [redacted], and I checked the page.']);
    expect(question.prompt).not.toMatch(/harbour|cedar|take the green/);
    await box.says((at) => ({ guesses: [settled(1, at('[redacted]')), settled(2, at('I checked the page'))] }));
    expect(allKept(box)).not.toMatch(/harbour|cedar|take the green/);
  });

  const LONG = 'Which colour for the menu, green or blue? It goes to print on Monday.';
  const read = (at: At) => [item(at('Which colour'), { guesses: [1], ask: 'Which colour gets the menu?', answers: [{ says: 'green', effect: 'here' }, { says: 'blue', effect: 'here' }] }), item(at('Can you look'), { guesses: [2] })];
  it.each(['plan says nothing about it', 'plan calls it settled by words that do not hold'])('%s', async (how) => {
    const box = inbox();
    const body = `NEEDS YOU\n1. ${LONG}\n2. ${TWO[1].ask}`;
    const card = await shop(box, [], { body, items: [rule(LONG), TWO[1]] });
    await box.says(read);
    const before = allItems(box.now(card))[0].reading!;
    expect(before.answers.map(({ says }) => says)).toEqual(['green', 'blue']);
    box.thread('shop', [body, 'The page is up.', ['other', 'Lee: take green for the menu.']]);
    await box.look();
    await box.says((at) => ({ guesses: how.startsWith('plan says') ? [] : [settled(1, at('Lee: take'))], items: [item(at('Can you look'), { guesses: [2] })] }));
    const after = allItems(box.now(card))[0].reading!;
    expect(after.answers.map(({ says }) => says)).toEqual(['green', 'blue']);
  });

  const longAsk = `Which colour for the menu, green or blue, ${'given that each shop wants another one, '.repeat(10)}and by when?`;
  it.each([[[]], [[1]]])('an answered long ask does not come back, plan names %j', async (names) => {
    const box = inbox();
    const body = `NEEDS YOU\n1. ${longAsk}\n2. ${TWO[1].ask}`;
    const card = await shop(box, [], { body, items: [rule(longAsk), TWO[1]] });
    await box.says((at) => [item(at('Which colour'), { guesses: [1], ask: 'Which colour gets the menu?' }), item(at('Can you look'), { guesses: [2] })]);
    const at = '2026-12-24T14:05:00Z';
    const answer = { choice: 'override', text: 'Green, by Friday.', answeredAt: at, itemHash: hashDecisionItem(rule(longAsk)), itemNumber: 1 };
    box.store.updateCardMetadata(card.id, { ...box.now(card).metadata,
      answeredDecisions: { askMessageId: card.askMessageId, revisions: { 0: at }, items: { 0: answer } } });
    box.thread('shop', [body, ['person', 'Green, by Friday.'], 'Thanks.', 'The page is up.']);
    await box.look();
    await box.says((at) => [item(at('Which colour'), { guesses: names, ask: 'Pick a colour for the menu.' }), item(at('Can you look'), { guesses: [2] })]);
    expect(allItems(box.now(card))).toHaveLength(2);
    expect(progress(box.now(card))?.items[0]?.text).toBe(answer.text);
  });
  it('a dated payment stays open on a sentence that says the opposite', async () => {
    const box = inbox();
    const ask = 'Pay Dana the 900 for the year.';
    const card = await shop(box, ['Dana has not got the 900 yet.'], { summary: ask, body: `NEEDS YOU\n1. ${ask}`, items: [rule(ask, { deadlineAt: '2026-12-24T15:00:00Z' })] });
    await box.says((at) => ({ guesses: [settled(1, at('Dana has not'))] }));
    expect(box.now(card).status).toBe('open');
  });
  it('keeps the text to copy when a later reading does not bring the ask', async () => {
    const box = inbox();
    const ask = 'Send Nora the update on WhatsApp. She waits for it.';
    const body = `Here is the text:\n\n> Hi Nora, the doors come on Friday.\n\nNEEDS YOU\n1. ${ask}\n2. ${TWO[1].ask}`;
    const card = await shop(box, [], { body, items: [rule(ask), TWO[1]] });
    await box.says((at) => [item(at('Send Nora'), { kind: 'do', guesses: [1], ask: 'Send Nora the update.', brings: [{ what: 'message', lines: at('Hi Nora'), link: 0, to: 'Nora', via: 'WhatsApp' }] }), item(at('Can you look'), { guesses: [2] })]);
    expect(allItems(box.now(card))[0].reading!.brings).toHaveLength(1);
    box.thread('shop', [body, 'I will send Nora the invoice tomorrow.']);
    await box.look();
    await box.says((at) => ({ guesses: [settled(1, at('I will send Nora'))], items: [item(at('Can you look'), { guesses: [2] })] }));
    expect(allItems(box.now(card))[0].reading!.brings).toHaveLength(1);
  });
  it('the first part of a split sentence keeps its button', async () => {
    const box = inbox();
    const S = 'Confirm the yearly price and send the message to Dana.';
    const body = `NEEDS YOU\n1. ${S}`;
    const card = await shop(box, [], { summary: S, body, items: [rule(S)] });
    await box.says((at) => [item(at(S), { guesses: [1], part: 'Confirm the yearly price', ask: 'Is the yearly price fine?', answers: [{ says: 'yes', effect: 'here' }] }), item(at(S), { guesses: [1], kind: 'do', part: 'send the message to Dana', ask: 'Send Dana the message.' })]);
    const had = allItems(box.now(card)).map(({ reading }) => reading!.answers.length);
    box.thread('shop', [body, 'The page is up.']);
    await box.look();
    await box.says((at) => [item(at(S), { guesses: [2], kind: 'do', part: 'send the message to Dana', ask: 'Send Dana the message.' })]);
    expect(allItems(box.now(card)).map(({ reading }) => reading!.answers.length)).toEqual(had);
  });
});

describe('when another message settles a dated request', () => {
  const price = 'Confirm the yearly price.';
  const send = 'Send the message to Dana.';
  const credit = 'Top up the phone credit.';
  const proof = 'The new message was your offer of 900 a year to Dana.';
  const later = 'Should I order the blue covers?';
  const dated = { deadlineAt: '2026-12-24T15:00:00.000Z' };
  const checks = (hasProof: boolean): Said[] => Array.from({ length: 45 }, (_, n): Said[] =>
    [['other', 'Check the status.'], n === 17 && hasProof ? proof : 'No news.']).flat();
  const testCard = (box: Inbox, hasProof: boolean) => shop(box, [['person', 'Lee owns it.'], ...checks(hasProof), later], {
    summary: price, body: [price, send, credit].join('\n'), items: [rule(price, dated), rule(send, dated), rule(credit)],
    metadata: { answeredDecisions: { askMessageId: 'message-0', items: { 2: { choice: 'override', text: 'Lee owns it.',
      answeredAt: '2026-12-24T14:10:00Z', itemHash: hashDecisionItem(rule(credit)) } }, revisions: {} } },
  });
  it.each([true, false])('keeps the answer with 45 scheduled checks and evidence %s', async (hasProof) => {
    const verify = vi.fn(async (_prompt: string) => ({ data: { pairs: [{ pair: 1, is: 'over' }, { pair: 2, is: 'over' }] }, by: 'plan' }));
    const box = inbox({ verify });
    const card = await testCard(box, hasProof);
    expect(box.asked[0].question.prompt.includes(proof)).toBe(hasProof);
    await box.says((at) => ({ guesses: hasProof ? [settled(1, at(proof)), settled(2, at(proof))] : [],
      items: [item(at(later), { ask: later })] }));
    expect(progress(box.now(card))!.items[2].text).toBe('Lee owns it.');
    expect(box.now(card).status).toBe('open');
    expect(verify).toHaveBeenCalledTimes(hasProof ? 1 : 0);
    if (hasProof) expect(JSON.parse(verify.mock.calls[0][0].split('\n').at(-1)!).pairs).toHaveLength(2);
    expect(Object.keys(progress(box.now(card))!.items)).toEqual(['2']);
    const own = box.file({ askMessageId: 'message-92', summary: later, body: later, items: [rule(later)] });
    await box.look();
    expect(box.now(own).status).toBe('open');
    expect(box.now(card).status).toBe(hasProof ? 'done' : 'open');
    if (hasProof) expect(box.now(card).resolutionNote).toBe('agent_wrote: ' + proof);
    else expect(Object.keys(progress(box.now(card))!.items)).toEqual(['2']);
  });

  it.each(['open', 'wrong', 'none', 'missing'])('keeps a payment open on %s and never retries a refusal', async (answer) => {
    const verify = vi.fn(async () => answer === 'none' ? { none: 'failed' as const, why: 'busy' } :
      { data: { pairs: answer === 'missing' ? [] : [{ pair: 1, is: answer }] }, by: 'plan' });
    const box = inbox({ verify });
    const ask = 'Pay Dana the 900 for the year.';
    const line = 'Dana has not got the 900 yet.';
    const card = await shop(box, [line], { summary: ask, body: ask, items: [rule(ask)] });
    await box.says((at) => ({ guesses: [settled(1, at(line))] }));
    expect(box.now(card).status).toBe('open');
    expect(verify).toHaveBeenCalledTimes(1);
    if (answer === 'open') {
      box.thread('shop', [ask, line, 'Still trying.']);
      await box.look();
      await box.says({ none: 'unusable', why: 'Not JSON.' });
      const restarted = new AskReader(box.deps);
      open.push(restarted);
      box.thread('shop', [ask, line, 'Still trying.', 'All quiet.']);
      await box.look(restarted);
      expect(box.asked).toHaveLength(3);
      await box.says((at) => ({ guesses: [settled(1, at(line))] }));
      expect(verify).toHaveBeenCalledTimes(1);
      expect(box.now(card).status).toBe('open');
    }
  });
});

it.each(['person', 'none', 'disabled', 'schedule', 'offer', 'restart', 'failed', 'reopened'])('keeps a later point until accounted for, %s', async (kind) => {
  const found = vi.fn();
  const text = 'Dark or light green?';
  const box = inbox({ endings: { canRead: () => kind !== 'disabled', mayRead: () => () => true, candidates: () => [], read: async () => ({ data: { quote: text }, by: 'plan' }), found } });
  const key = ['shop', 'message-2', endingHash(text)] as const;
  if (kind === 'none') box.store.asksRead.remember(...key, '');
  const card = await shop(box, [['person', 'Both are done.'], text, [kind === 'person' ? 'person' : 'other', 'Check it.']],
    kind === 'failed' ? { kind: 'failed_run' } : kind === 'reopened' ? { reopenedAt: '2026-12-24T14:05:00Z' } : {});
  await box.says((at) => ({ ...BOTH(at), items: [item(at(text), { ask: text, kind: kind === 'offer' ? 'offer' : 'ask' })] }));
  const holds = !['person', 'none', 'offer'].includes(kind);
  expect(box.now(card).status).toBe(holds ? 'open' : 'done');
  expect(found).toHaveBeenCalledTimes(holds && kind !== 'disabled' ? 1 : 0);
  if (!holds || kind === 'disabled') return;
  expect(box.store.asksRead.ending(...key)).toBe(text);
  expect(progress(box.now(card))?.items[0]).toBeUndefined();
  if (kind === 'restart') {
    box.asks.close();
    const again = new AskReader({ ...box.deps, activity: () => new Map() });
    open.push(again);
    await box.look(again);
    expect(box.now(card).status).toBe('open');
  } else {
    box.file(laterCard(text));
    await box.look();
    expect(box.now(card).status).toBe('done');
  }
});

it.each(['names it', 'says it waits'])('keeps the original row if the plan %s', async (which) => {
  const ask = 'Which colour?';
  const later = 'Which colour, dark or light green?';
  const box = inbox();
  const card = await shop(box, [['person', 'Green.'], later], { body: ask, summary: ask, items: [rule(ask)] });
  await box.says((at) => ({ guesses: [which === 'names it' ? settled(1, at('Green.')) : { guess: 1, is: 'waits', line: 0 }],
    items: [item(at(later), { ask: later, guesses: which === 'names it' ? [1] : [] })] }));
  expect(box.now(card).status).toBe('open');
  expect(progress(box.now(card))?.items[0]).toBeUndefined();
});

it.each(['sign-in', 'pending default', 'moved default', 'early default', 'elapsed default', 'program'])('does not verify an agent line for %s', async (kind) => {
  const verify = vi.fn(async () => ({ data: { pairs: [{ pair: 1, is: 'over' }] }, by: 'plan' }));
  const box = inbox({ verify });
  const ask = kind === 'sign-in' ? 'Sign in to the shop.' : 'Publish the shop page.';
  const extra = kind.endsWith('default') ? { defaultAction: 'Publish the page.', hasDefault: true, deadlineAt: kind === 'pending default' ? '2099-10-01T00:00:00Z' : kind === 'early default' ? '2026-12-24T14:15:00Z' : '2026-12-24T13:00:00Z' } : {};
  const line = 'The shop is ready.';
  const card = await shop(box, [kind === 'program' ? ['other', line] : kind === 'moved default' ? 'I publish it on 20 December 2030 at 18:00 instead. ' + line : line], { summary: ask, body: ask, items: [rule(ask, extra)] });
  await box.says((at) => ({ guesses: [settled(1, at(line))] }));
  expect(verify).not.toHaveBeenCalled();
  expect(box.now(card).status).toBe('open');
});

it('counts six readings with a ten minute schedule and checks a refused pair just once', async () => {
  const verify = vi.fn(async () => ({ data: { pairs: [{ pair: 1, is: 'open' }] }, by: 'plan' }));
  const box = inbox({ verify });
  const ask = 'Pay Dana.';
  const line = 'The covers are ready.';
  const card = box.file({ summary: ask, body: ask, items: [rule(ask)] });
  const messages: Said[] = [ask, line];
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now');
  try {
    for (let i = 0; i < 6; i++) {
      clock.mockReturnValue(start + i * 600_000);
      messages.push(['other', 'Check the shop.'], 'Routine check ' + i);
      box.thread('shop', messages);
      await box.look();
      expect(box.asked).toHaveLength(i + 1);
      await box.says((at) => ({ guesses: [settled(1, at(line))] }));
      expect(box.now(card).status).toBe('open');
    }
    box.thread('shop', [...messages, 'Another check.']);
    await box.look();
    expect(box.asked).toHaveLength(6);
    expect(box.conversations).toHaveBeenCalledTimes(6);
    expect(verify).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it.each(['The door code.', 'The PIN of the till.', 'The six-digit code from your phone.', 'Which colour?'])(
  'checks what reaches the second plan call on a card that also asks for %s', async (ask) => {
    const verify = vi.fn(async (_prompt: string) => ({ data: { pairs: [{ pair: 1, is: 'over' }] }, by: 'plan' }));
    const box = inbox({ verify });
    const payment = 'Pay for the sign.';
    const evidence = 'Lee paid for the sign.';
    const isPrivate = ask !== 'Which colour?';
    const body = 'Needs operator:\n1. ' + ask + '\n2. ' + payment;
    await shop(box, [['person', isPrivate ? 'cedar and clover' : 'green'], evidence], {
      body, summary: ask, items: [rule(ask), rule(payment)],
    });
    await box.says((at) => ({ guesses: [settled(2, at(evidence))] }));
    expect(verify).toHaveBeenCalledTimes(isPrivate ? 0 : 1);
    expect(box.asked[0].question.prompt + JSON.stringify(verify.mock.calls)).not.toContain('cedar');
  });

it.each(['failed', 'invalid', 'full', 'off'])('keeps the buttons and backs off when the ending check is %s', async (kind) => {
  const text = 'Only the owner can unlock the shelf.';
  let ready = false;
  const read = vi.fn(async () => ready ? { data: { quote: '' }, by: 'plan' } : kind === 'invalid'
    ? { data: { quote: 'Not in that message.' }, by: 'plan' } : { none: 'failed' as const, why: 'busy' });
  const box = inbox({ endings: { canRead: () => kind !== 'off', mayRead: () => () => true, candidates: () => [], read } });
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    if (kind === 'full') box.store.setMeta('plan_checked_endings', JSON.stringify(Array(12).fill(start)));
    const card = await shop(box, [text]);
    await box.says((at) => [
      item(at('Which colour'), { guesses: [1], ask: 'Which colour?', answers: [{ says: 'green', effect: 'here' }, { says: 'blue', effect: 'here' }] }),
      item(at(text), { kind: 'do', ask: 'Unlock the shelf.' }),
    ]);
    expect(withReading(box.now(card)).items[0].reading?.answers.map((a) => a.says)).toEqual(['green', 'blue']);
    expect(box.store.asksRead.ending('shop', 'message-1', endingHash(text))).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(['off', 'full'].includes(kind) ? 0 : 1);
    ready = true;
    box.store.setMeta('plan_checked_endings', '[]');
    clock.mockReturnValue(start + 119_999);
    await box.look();
    expect(box.asked).toHaveLength(1);
    clock.mockReturnValue(start + 120_000);
    await box.look();
    expect(box.asked).toHaveLength(kind === 'off' ? 1 : 2);
    if (kind === 'off') return;
    await box.says((at) => [item(at(text), { kind: 'do' })]);
    expect(box.store.asksRead.ending('shop', 'message-1', endingHash(text))).toBe('');
  } finally { clock.mockRestore(); }
});

it('checks at most two later messages, newest first, stopping each conversation there', async () => {
  const rows = ['The owner must call.', 'The gate is locked.', 'The order needs a clerk.'];
  const read = vi.fn(async (_prompt: string) => ({ data: { quote: '' }, by: 'plan' }));
  const box = inbox({ endings: { canRead: () => true, mayRead: () => () => true, candidates: () => [], read } });
  const card = await shop(box, ['Both are done.', ...rows]);
  await box.says((at) => ({ ...BOTH(at), items: rows.map((row) => item(at(row), { ask: row })) }));
  expect(read.mock.calls.map(([prompt]) => JSON.parse(prompt.split('\n').at(-1)!).at(-1).text)).toEqual(rows.slice(1).reverse());
  expect(box.now(card).status).toBe('open');
});

it('does not retry a later question whose quoted text exceeds the limit', async () => {
  const list = '{"size": "small", "count": "42"}\n'.repeat(210);
  const text = 'Only the owner can unlock the shelf.';
  const read = vi.fn(async () => ({ data: { quote: '' }, by: 'plan' }));
  const box = inbox({ endings: { canRead: () => true, mayRead: () => () => true, candidates: () => [], read } });
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    const card = await shop(box, [['person', 'Both are done.'], list, list, list, list, text]);
    await box.says((at) => ({ ...BOTH(at), items: [item(at(text), { kind: 'do' })] }));
    expect(new AskReadings(box.store.db).discovery('shop', 'message-6', endingHash(text))).toMatchObject({ unusable: true });
    clock.mockReturnValue(start + 3_600_000);
    await box.look();
    expect(box.asked).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
    expect(box.now(card).status).toBe('open');
  } finally { clock.mockRestore(); }
});

it('keeps the row open when a forwarded email says someone took over', async () => {
  const box = inbox();
  const ask = 'Which cover should we use?';
  const mail = 'From: Kim <kim@example.org>\nSubject: Covers\n\nSam took this over.';
  const card = await shop(box, [mail], { summary: ask, body: ask, items: [rule(ask)] });
  await box.says((at) => ({ guesses: [settled(1, at('Sam took this over.'))] }));
  expect(box.now(card).status).toBe('open');
});

it('keeps a scheduled action open when the agent reports a decision', async () => {
  const verify = vi.fn(async () => ({ data: { pairs: [{ pair: 1, is: 'over' }] }, by: 'plan' }));
  const box = inbox({ verify });
  const ask = 'I will publish the new menu at 16:00 unless you object.';
  const line = 'The menu is ready.';
  const card = await shop(box, [line], { summary: ask, body: ask, items: [rule(ask, { deadlineAt: '2026-12-24T11:00:00Z' })] });
  await box.says((at) => ({ guesses: [settled(1, at(line))] }));
  expect(verify).not.toHaveBeenCalled();
  expect(box.now(card).status).toBe('open');
});

it('keeps a later request after two unusable checks until a person answers', async () => {
  const text = 'Only the owner can unlock the shelf.';
  const read = vi.fn(async () => ({ data: { quote: 'Words from another message.' }, by: 'plan' }));
  const found = vi.fn();
  const box = inbox({ endings: { canRead: () => true, mayRead: () => () => true, candidates: () => [], read, found } });
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  const answer = () => box.says((at) => ({ ...BOTH(at), items: [item(at(text), { kind: 'do' })] }));
  try {
    const card = await shop(box, [['person', 'Both are done.'], text]);
    await answer();
    clock.mockReturnValue(start + 120_000);
    await box.look();
    await answer();
    expect(new AskReadings(box.store.db).discovery('shop', 'message-2', endingHash(text))).toMatchObject({ unusable: true });
    clock.mockReturnValue(start + 3_600_000);
    await box.look();
    expect(box.asked).toHaveLength(2);
    expect(box.now(card).status).toBe('open');
    expect(box.store.listCards('open')).toHaveLength(1);
    expect(found).not.toHaveBeenCalled();
    box.thread('shop', [ASK, ['person', 'Both are done.'], text, ['person', 'Unlocked.']]);
    await box.look();
    await answer();
    expect(read).toHaveBeenCalledTimes(2);
    expect(box.now(card).status).toBe('done');
  } finally { clock.mockRestore(); }
});

it.each([
  ['I paid the bill', '\n', 'in the test shop only.', 'at the bank.'],
  ['I paid bill no.', ' ', '12 in a test only.', '12 at the bank.'],
  ['I paid approx.', ' ', '20 in a test only.', '20 at the bank.'],
  ['I paid the bill, i.e.', ' ', '20 in a test only.', '20 at the bank.'],
])('checks the context of the cited occurrence of "%s" and revisits a refusal if it changes', async (line, gap, first, second) => {
  const ask = 'Pay the bill.';
  const key = 'k'.repeat(48);
  const report = (suffix: string) => [line, 'Earlier attempt.', 'Old news. '.repeat(50), key, 'Next attempt.',
    line + gap + suffix, 'More news. '.repeat(23), key, 'More news. '.repeat(25)].join('\n');
  const verify = vi.fn(async (_prompt: string) => ({ data: { pairs: [{ pair: 1, is: 'open' }] }, by: 'plan' }));
  const box = inbox({ verify });
  const card = await shop(box, [report(first)], { summary: ask, body: ask, items: [rule(ask)] });
  const answer = () => box.says((at) => ({ guesses: [settled(1, at('Next attempt.', line).slice(-1))] }));
  await answer();
  const { around } = JSON.parse(verify.mock.calls[0][0].split('\n').at(-1)!).pairs[0];
  expect(around).toContain('[redacted]\nNext attempt.\n' + line + gap + first);
  expect(around).not.toContain(key.slice(0, 8));
  expect(around).not.toContain('Earlier attempt.');
  expect(around).toHaveLength(600 + line.length);
  expect(box.now(card).status).toBe('open');
  box.thread('shop', [ask, report(second), 'All quiet.']);
  await box.look();
  await answer();
  expect(verify).toHaveBeenCalledTimes(2);
});
