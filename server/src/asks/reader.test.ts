import type { AskRead, StoredAnsweredDecisionsState } from '@dusk/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isNonBlockingUndatedCard } from '@dusk/shared/when-needed';
import { askPlan, conversation, item, when, type At, type Said } from '../__tests__/fixtures/asks.js';
import { itemsOf } from '../answers/question.js';
import { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import { isPressedAfter } from '../services/decisions.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import type { ThreadMessage } from './question.js';
import { AskReader, type AskReaderDeps } from './reader.js';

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
  expect(box.now(card)).toEqual(card);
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
  expect(box.store.filedItems(card.id)).toMatchObject([{ deadlineAt: null }, { deadlineAt: null }]);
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
  expect(box.now(card)).toEqual(card);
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
])('keeps no word of the person when %s', async (_what, given, said) => {
  const box = inbox();
  const card = await shop(box, [['person', `${said} See https://harbour.example/enter`], ['person', 'I need until Tuesday, take harbour-7-lamp meanwhile.']], given);
  // A plan can say it once more in its own words.
  await box.says((at) => ({
    guesses: [settled(1, at('harbour-7-lamp'))], title: 'The till with harbour lamp', next: [{ what: 'Try harbour lamp', ...when(at('I need until'), 'Tue')[0] }],
    items: [item(at('Can you look'), { guesses: [2], ask: 'Is the page fine with harbour lamp?', about: 'It is harbour lamp.', needed: when(at('I need until'), 'Tue'), brings: [{ what: 'link', lines: [], link: 1, to: '', via: '' }] })],
    finished: [{ what: 'The page of the harbour', look: 'Enter harbour lamp.', line: at('Can you look')[0], link: 1 }],
  }));
  expect(box.now(card).items[1]).toMatchObject({ needed: { day: '2026-12-29', saidBy: 'person', quote: '' } });
  expect(progress(box.now(card))!.items).toMatchObject({ 0: { by: 'words', text: '' } });
  box.thread('shop', [ASK, ['person', said], ['person', 'I need until Tuesday, take harbour-7-lamp meanwhile.'], ['person', 'Now both, with harbour-7-lamp.']]);
  await box.look();
  await box.says((at) => ({ guesses: [settled(1, at('harbour-7-lamp')), settled(2, at('Now both'))] }));
  expect(box.now(card)).toMatchObject({ status: 'done', resolutionNote: 'operator_confirmed' });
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
  // One of the words that this ask offers is none.
  expect(prompt).toContain('Green.');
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
  box.file({ threadId: 'draft', kind: 'outbound_draft' });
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
  expect(box.changed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: card.id }), false);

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
