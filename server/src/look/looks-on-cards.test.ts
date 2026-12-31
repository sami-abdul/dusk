import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { answerTo, askPlan, conversation, item, type Said } from '../__tests__/fixtures/asks.js';
import { hashDecisionItem } from '@dusk/shared';
import { allItems } from '../asks/laid.js';
import { withLooked } from '../asks/reading.js';
import { AskReader, type AskReaderDeps } from '../asks/reader.js';
import type { ThreadMessage } from '../asks/question.js';
import { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import type { AtOnceAnswer } from '../services/ask-at-once.js';
import type { ThreadMessageItem } from '../types.js';
import { Looker, namesIn, type AboutLook, type LookDeps } from './looker.js';
import { PlaceUnread, type LookPlace } from './places.js';
import type { StepAnswer } from './question.js';
import { isSameNeed } from './results.js';
import { readThread, threadPlace } from './thread.js';

/** What a card gets of a look: from the first reading that misses something to the text on the card. All of it is made up. */

const open: { close: () => void }[] = [];
beforeEach(() => {
  setPersonTimeZone('Asia/Karachi');
  // The time goes on only while a test waits, so however fast a machine is, all that was due has happened then.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
});
afterEach(() => { vi.restoreAllMocks(); for (const one of open.splice(0).reverse()) one.close(); vi.useRealTimers(); });

const ORDER = 'WEB-63: ask Kim what runs in production and on which terms.\nWEB-64: ask Kim to confirm today that the door needs a key.';
const TEXT = 'Hi Kim, what runs in production, and on which terms? Can you confirm today that the door needs a key?';
const KIM = 'Tomorrow, the WEB-63 and WEB-64 questions to Kim.';
const LEE = 'Send Lee the text about the zebra sign.';
const rule = (ask: string): NeedsOperatorItem => ({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, deadlineAt: null });
const cardOf = (asks: string[]): never => ({
  fingerprint: 'ask', kind: 'decision', workspace: 'general', priority: 'normal', basePriority: 'normal', score: 50, status: 'open', title: 'The shop', summary: asks[0],
  body: ['NEEDS YOU', ...asks.map((ask, at) => `${at + 1}. ${ask}`)].join('\n'), recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: asks.map(rule), threadId: 'shop',
  threadTitle: 'The shop', threadLink: null, sourceRef: 't3:shop', sender: null, channel: 'T3 Thread', buriedTurns: 0, askMessageId: 'message-0', askCreatedAt: '2026-12-24T14:00:00.000Z',
  snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
}) as never;

type Step = { prompt: string; about: AboutLook; answer: (answer: AtOnceAnswer<StepAnswer>) => void };
const NOTHING: StepAnswer = { look: [], found: [], finished: false, state: 'looking' };
const ABSENT: StepAnswer = { ...NOTHING, state: 'not there' };
const lineOf = (prompt: string, words: string) => Number(new RegExp(String.raw`(\d+)\| (?:(?!\d+\| ).)*?${words}`).exec(prompt.slice(prompt.indexOf('"messages"')))?.[1]);
/** Opens the entry that holds these words, and says that they are it. */
const finds = (words: string, finished = false, last = words) => ({ prompt, answer }: Step) => {
  const opened = lineOf(prompt, words);
  if (opened) return answer({ data: { ...NOTHING, found: [{ first: opened, last: lineOf(prompt, last) }], finished, state: 'found' }, by: 'Haiku' });
  const { looked } = JSON.parse(prompt.slice(prompt.indexOf('{"now"'))) as { looked: { entries: { n: number; around: string }[] }[] };
  const n = looked.flatMap(({ entries }) => entries).find(({ around }) => around.includes(words.slice(0, 20)))?.n;
  answer({ data: { ...NOTHING, look: [{ find: '', in: '', open: n ? [n] : [] }] }, by: 'Haiku' });
};
const wait = (ms = 60) => vi.advanceTimersByTimeAsync(ms);

/** The thread before the ask, by who wrote it, far longer ago than any reading goes back. */
const BEFORE: [string, 'person' | 'agent', string][] = [['order', 'person', ORDER], ['moved', 'agent', 'I moved WEB-63 and WEB-64 to Tuesday 29 Dec.']];

function inbox(asks = [KIM], before = BEFORE, over: Partial<LookDeps> = {}, store = new Store(':memory:')) {
  const plan = askPlan();
  const steps: Step[] = [];
  const lines = (): ThreadMessageItem[] => [...before.map(([id, by, text], at) => ({
    id, role: by === 'agent' ? 'assistant' as const : 'user' as const, createdBy: by === 'agent' ? 'agent' : 'user', text, createdAt: `2026-12-20T10:0${at}:00.000Z`,
  })), ...state.messages.map(({ id, by, text, at }) => ({ id, role: by === 'agent' ? 'assistant' as const : 'user' as const, createdBy: by === 'agent' ? 'agent' : 'user', text, createdAt: at! }))];
  const state = { messages: [] as ThreadMessage[], at: '', canRead: true, reads: 0, isAway: false, connected: [] as LookPlace[] };
  const looks: LookDeps = {
    thread: () => {
      state.reads += 1;
      const place = threadPlace(readThread(lines()));
      return { ...place, search: (words, signal) => (state.isAway ? Promise.reject(new PlaceUnread('The computer is away.')) : threadPlace(readThread(lines())).search(words, signal)) };
    },
    connected: () => state.connected, isAgreed: () => true, ask: (prompt, about) => new Promise((answer) => { steps.push({ prompt, about, answer }); }), againMs: [5], ...over,
  };
  const deps: AskReaderDeps = {
    store, canRead: () => state.canRead, mayRead: () => () => true, read: plan.readAsk, conversation: async () => ({ messages: state.messages, isRunning: false }),
    activity: () => new Map([['shop', { at: state.at, isRunning: false }]]), isBusy: () => false, isForOther: () => false,
    answers: { hasRead: () => false, isPutOff: () => false, keptBy: () => undefined, readFor: () => [], tookBack: () => false }, changed: () => reader.noticed(), lookMs: 0, looks,
  };
  const reader: AskReader = new AskReader(deps);
  open.push(reader);
  const body = (cardOf(asks) as InboxCard).body;
  let moves = 0;
  const thread = (...after: Said[]) => { state.messages = conversation(body, ...after); state.at = new Date(Date.UTC(2026, 11, 28, 10, ++moves)).toISOString(); };
  thread();
  const card = store.upsertCard(cardOf(asks)).card;
  const look = async () => { reader.noticed(); await wait(); };
  /** The plan reads the card and finds no text for any of its items. */
  const reads = async () => {
    plan.asked.at(-1)!.answer({ data: answerTo(plan.asked.at(-1)!.question, (at) => asks.map((ask, index) => item(at(ask), {
      guesses: [index + 1], kind: 'do', ask, brings: [{ what: 'message', lines: [], link: 0, to: /Kim|Lee/.exec(ask)![0], via: '' }],
    }))), by: 'Haiku' });
    await wait();
  };
  const step = async (what: (step: Step) => void, at = steps.length - 1) => { what(steps[at]); await wait(); };
  const now = () => store.getCardById(card.id)!;
  return { store, reader, deps, state, plan, steps, thread, card, look, reads, step, now, readings: (index = 0) => allItems(now())[index].reading! };
}

it('shows what Kim is to be asked, and asks the agent for the text itself', async () => {
  const box = inbox();
  await box.look();
  await box.reads();
  // The card stands, and says that it is looked for.
  expect(box.readings().missing).toMatchObject({ to: 'Kim' });
  expect(box.reader.isLookedFor(box.now(), box.readings().quote)).toBe(true);
  expect(box.steps).toHaveLength(1);
  // The person's own order holds both tickets, so the first question has it already.
  expect(box.steps[0].prompt).toContain('what runs in production');
  await box.step(finds('WEB-63: ask Kim', false, 'WEB-64: ask Kim'));
  await box.step(finds('WEB-63: ask Kim', false, 'WEB-64: ask Kim'));
  expect(box.readings()).toMatchObject({ brings: [{ what: 'text', to: 'Kim', text: ORDER, messageId: 'order', isNotes: true }], missing: { says: 'Give me the exact text for Kim, ready to copy.' } });
  expect(box.reader.isLookedFor(box.now(), box.readings().quote)).toBe(false);
});

it('gives a finished text the buttons that a text of the reading has', async () => {
  const box = inbox([KIM], [...BEFORE, ['draft', 'agent', `Here is the text for Kim about WEB-63 and WEB-64:\n\n> ${TEXT}`]]);
  await box.look();
  await box.reads();
  await box.step(finds('what runs in production, and', true, 'Can you confirm today'));
  await box.step(finds('Hi Kim, what runs in production, and', true, 'Can you confirm today'));
  const { brings, missing, answers } = box.readings();
  expect(brings).toEqual([expect.objectContaining({ what: 'message', to: 'Kim', text: TEXT })]);
  expect([missing, answers[0].label, answers[0].sent]).toEqual([null, 'Done', true]);
  expect(answers[0].says).toContain('Hi Kim, what runs in production');
});

it('looks once for each card, however often that is read again', async () => {
  const box = inbox();
  await box.look();
  await box.reads();
  for (let step = 0; step < 6 && box.reader.isLookedFor(box.now(), box.readings().quote); step += 1) await box.step(({ answer }) => answer({ data: ABSENT, by: 'Haiku' }));
  expect(box.readings().missing).toMatchObject({ looked: { searched: [], unread: [] } });
  const { length } = box.steps;
  const said: string[] = [];
  for (let at = 0; at < 5; at += 1) {
    said.push(`Step ${at} of the page is done.`);
    box.thread(...said);
    await box.look();
    await box.reads();
    expect(box.readings().missing).toMatchObject({ looked: { searched: [] } });
  }
  expect(box.plan.asked).toHaveLength(6);
  expect([box.steps.length, box.state.reads]).toEqual([length, 1]);
  // A restart keeps it.
  box.reader.close();
  const again = new AskReader(box.deps);
  open.push(again);
  again.noticed();
  await wait();
  expect(box.steps).toHaveLength(length);
});

it('looks again once a newer message has the name, or a tool was connected', async () => {
  const box = inbox();
  await box.look();
  await box.reads();
  const absent = async () => { for (let step = 0; step < 6 && box.reader.isLookedFor(box.now(), box.readings().quote); step += 1) await box.step(({ answer }) => answer({ data: ABSENT, by: 'Haiku' })); };
  await absent();
  expect(box.state.reads).toBe(1);
  box.thread(['person', 'What I meant for Kim stands in the plan of Monday.']);
  // Messages of this test are from the day of the ask, and a look begins now.
  box.state.messages.at(-1)!.at = new Date(Date.now() + 60_000).toISOString();
  await box.look();
  await box.reads();
  expect(box.state.reads).toBe(2);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
  await absent();
  box.state.connected = [{ id: 'linear', name: 'Linear', holds: 'tasks', search: async () => ({ hits: [], heldBy: null, more: false }), open: async () => [] }];
  await box.look();
  expect(box.state.reads).toBe(3);
});

it('looks once more when a message with the name came in the middle of a look', async () => {
  const box = inbox();
  await box.look();
  await box.reads();
  expect([box.steps.length, box.state.reads]).toEqual([1, 1]);
  box.thread(['person', `For Kim:\n\n> ${TEXT}`]);
  box.state.messages.at(-1)!.at = new Date(Date.now() + 1_000).toISOString();
  await box.look();
  await box.reads();
  // The look that runs goes on. What it ends with is no last word.
  expect([box.steps.length, box.state.reads, box.steps[0].about.signal.aborted]).toEqual([1, 1, false]);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  for (let step = 0; step < 8 && box.state.reads === 1; step += 1) await box.step(({ answer }) => answer({ data: ABSENT, by: 'Haiku' }));
  expect(box.state.reads).toBe(2);
  await box.step(finds('Hi Kim, what runs in production, and', true, 'Can you confirm today'));
  await box.step(finds('Hi Kim, what runs in production, and', true, 'Can you confirm today'));
  expect(box.readings().brings).toMatchObject([{ what: 'message', to: 'Kim', text: TEXT }]);
});

it('takes a text back when the person withdrew it and the new look finds no other', async () => {
  const box = inbox([KIM], [['draft', 'agent', 'Hi Kim, please take the garden offer.']]);
  await box.look();
  await box.reads();
  await box.step(finds('Hi Kim, please take', true));
  await box.step(finds('Hi Kim, please take', true));
  expect(box.readings().brings).toMatchObject([{ what: 'message' }]);
  box.thread(['person', 'Never send Kim that old text about the garden. We need another one.']);
  box.state.messages.at(-1)!.at = new Date(Date.now() + 1_000).toISOString();
  await box.look();
  await box.reads();
  // The new look begins with both of them open.
  expect(box.steps.at(-1)!.prompt).toMatch(/\d\| Hi Kim, please take the garden offer[^]*\d\| Never send Kim/);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  for (let step = 0; step < 6 && box.reader.isLookedFor(box.now(), box.readings().quote); step += 1) await box.step(({ answer }) => answer({ data: ABSENT, by: 'Haiku' }));
  expect(box.readings()).toMatchObject({ brings: [], missing: { looked: { searched: [] } } });
});

it('looks for two missing things of one card, each by itself', async () => {
  const box = inbox([KIM, LEE], [...BEFORE, ['zebra', 'agent', 'The text for Lee:\n\n> Hi Lee, the zebra sign hangs on the left side now.']]);
  await box.look();
  await box.reads();
  expect(box.steps).toHaveLength(2);
  const lee = box.steps.findIndex(({ prompt }) => prompt.includes('"what":"the text to send for Lee"'));
  await box.step(finds('Hi Lee, the zebra', true), lee);
  await box.step(finds('Hi Lee, the zebra', true));
  expect(box.readings(1).brings).toMatchObject([{ to: 'Lee', text: 'Hi Lee, the zebra sign hangs on the left side now.' }]);
  expect(box.readings(0)).toMatchObject({ brings: [], missing: { to: 'Kim' } });
  expect(box.reader.isLookedFor(box.now(), box.readings(0).quote)).toBe(true);
});

it.each<[string, (box: ReturnType<typeof inbox>) => void]>([
  ['the person answers the item', ({ store, now }) => {
    const [item] = allItems(now());
    store.updateCardMetadata(now().id, { ...now().metadata, answeredDecisions: { askMessageId: 'message-0', items: { 0: { choice: 'override', text: 'Later.', answeredAt: '2026-12-28T10:00:00Z', itemHash: hashDecisionItem(item) } }, revisions: {} } });
  }],
  ['the card closes', ({ store, now }) => { store.updateCardStatus(now().id, 'done', {}); }],
  ['no plan may read any more', ({ state }) => { state.canRead = false; }],
])('ends when %s', async (_why, act) => {
  const box = inbox();
  await box.look();
  await box.reads();
  const { about, answer } = box.steps[0];
  act(box);
  await wait(500);
  if (box.state.canRead) expect(about.stillWanted()).toBe(false);
  await box.look();
  expect(about.signal.aborted).toBe(true);
  answer({ data: ABSENT, by: 'Haiku' });
  await box.look();
  expect(box.steps).toHaveLength(1);
  expect(box.store.asksRead.looks.all('shop', 'message-0')).toEqual([]);
});

it('begins anew after a restart in the middle, and keeps nothing of the first one', async () => {
  const box = inbox();
  await box.look();
  await box.reads();
  box.reader.close();
  expect(box.steps[0].about.signal.aborted).toBe(true);
  const again = new AskReader(box.deps);
  open.push(again);
  again.noticed();
  await wait();
  expect([box.steps.length, box.plan.asked.length]).toEqual([2, 1]);
});

it('waits while the computer is away, and says nothing of "not there"', async () => {
  const box = inbox([KIM], BEFORE, { againMs: [100] });
  box.state.isAway = true;
  await box.look();
  await box.reads();
  await wait(60);
  expect([box.steps.length, box.reader.isLookedFor(box.now(), box.readings().quote)]).toEqual([0, true]);
  box.state.isAway = false;
  await wait(100);
  expect(box.steps).toHaveLength(1);
});

it('lets two looks go on at a time, and lets those of an hour wait for the next one', async () => {
  const store = new Store(':memory:');
  open.push(store);
  let now = Date.UTC(2026, 11, 28, 10);
  const begun: string[] = [];
  const ends: (() => void)[] = [];
  const looker = new Looker(store, store.asksRead.looks, {
    thread: ({ threadId }) => { begun.push(threadId); return threadPlace(readThread([])); }, connected: () => [], isAgreed: () => true, now: () => now, mostInHour: 3,
    ask: () => new Promise((answer) => { ends.push(() => answer({ data: ABSENT, by: 'Haiku' })); }),
  }, () => {});
  open.push(looker);
  const wanted = ['a', 'b', 'c', 'd', 'e'].map((threadId) => ({ card: { ...cardOf([KIM]) as InboxCard, threadId, askMessageId: 'ask' }, need: { what: 'message' as const, to: 'Kim', isOutbound: true, ask: KIM, quote: KIM }, stillWanted: () => true }));
  looker.want(wanted);
  await wait();
  expect(begun).toEqual(['a', 'b']);
  const finish = async () => { for (let at = 0; at < 8; at += 1) { for (const end of ends.splice(0)) end(); await wait(5); } };
  await finish();
  expect(begun).toEqual(['a', 'b', 'c']);
  now += 3_600_000;
  looker.want(wanted.slice(3));
  await finish();
  expect(begun).toEqual(['a', 'b', 'c', 'd', 'e']);
});

it('begins anew when its card moves to another group', async () => {
  const store = new Store(':memory:');
  open.push(store);
  const asked: AboutLook[] = [];
  const looker = new Looker(store, store.asksRead.looks, {
    thread: () => threadPlace(readThread([])), connected: () => [], isAgreed: () => true, ask: (_, about) => { asked.push(about); return new Promise(() => {}); },
  }, () => {});
  open.push(looker);
  const wanted = (groupId: string) => [{ card: { ...cardOf([KIM]) as InboxCard, threadId: 'shop', askMessageId: 'message-0', groupId }, need: { what: 'message' as const, to: 'Kim', isOutbound: true, ask: KIM, quote: KIM }, stillWanted: () => true }];
  for (const group of ['shop', 'shop', 'garden']) { looker.want(wanted(group)); await wait(); }
  expect(asked.map(({ groupId, signal }) => [groupId, signal.aborted])).toEqual([['shop', true], ['garden', false]]);
  expect(new Set(asked.map(({ key }) => key)).size).toBe(2);
});

it('takes what was found for the item it was found for', () => {
  const need = (quote: string) => ({ what: 'message' as const, to: 'Kim', quote });
  const quote = 'Send Kim the questions about the door of the shop from WEB-63';
  expect(isSameNeed(need(quote), need(`Tomorrow, ${quote}`))).toBe(true);
  expect(isSameNeed(need(quote), need(quote.replace('WEB-63', 'WEB-64')))).toBe(false);
  expect(isSameNeed(need(quote), need(quote.replace('WEB-63', 'WEB-6')))).toBe(false);
});

it('gives two items of one card a result each, also when one has all the words of the other', () => {
  const store = new Store(':memory:');
  open.push(store);
  const { looks } = store.asksRead;
  const [short, long] = ['Send Kim the questions', 'Send Kim the questions about WEB-64'];
  const need = (quote: string, besides: string[]) => ({ what: 'message' as const, to: 'Kim', quote, besides });
  const result = (quote: string) => ({ threadId: 'shop', askMessageId: 'ask', need: { what: 'message' as const, to: 'Kim', quote }, places: ['thread'], at: '2026-12-28T10:00:00Z', isOld: false, end: { is: 'not there' as const, searched: [], unread: [], incomplete: [] } });
  looks.put(result(short), [long]);
  expect(looks.of('shop', 'ask', need(long, [short]))).toBeUndefined();
  looks.put(result(long), [short]);
  expect([short, long].map((quote) => looks.of('shop', 'ask', need(quote, [quote === short ? long : short]))?.need.quote)).toEqual([short, long]);
  // News about one of them leaves the other one alone.
  const looker = new Looker(store, looks, {} as LookDeps, () => {});
  open.push(looker);
  looker.heard({ threadId: 'shop', askMessageId: 'ask' } as never, [{ id: 'news', text: 'WEB-64 is done.', at: '2026-12-28T11:00:00Z' }]);
  expect(looks.all('shop', 'ask').map(({ isOld, news }) => [isOld, news])).toEqual([[false, undefined], [true, ['news']]]);
  // The next reading can point at a word more.
  expect(looks.of('shop', 'ask', need(`Tomorrow, ${long}`, [short]))?.need.quote).toBe(long);
});

it('shows no line twice, and leaves an item alone when its look came to no end', () => {
  const account = 'WEB-63 also asks Kim which account the key belongs to.';
  const brought = (text: string, to: string | null) => ({ what: 'text' as const, to, text, messageId: 'order', by: 'person' as const });
  const box = (...brings: object[]) => ({ ask: KIM, reading: { quote: KIM, kind: 'do', brings, missing: { what: 'message', to: 'Kim', says: 'x' }, answers: [] } }) as never;
  const end = (text: string, messageId = 'order') => ({ is: 'found' as const, finished: false, pieces: [{ what: 'text' as const, text, messageId, by: 'person' as const, who: null, at: null, from: null }] });
  const shown = (item: never, one: Parameters<typeof withLooked>[1]) => withLooked(item, one).reading!.brings.map(({ text, to }) => [text, to]);
  expect(shown(box(brought(account, null)), end(account))).toEqual([[account, 'Kim']]);
  expect(shown(box(brought(account, 'Kim')), end(account))).toEqual([[account, 'Kim']]);
  expect(shown(box(brought(account, null)), end(`${ORDER}\n${account}`))).toEqual([[`${ORDER}\n${account}`, 'Kim']]);
  expect(shown(box(brought(`Pack the shop.\n${account}`, null)), end(account))).toEqual([['Pack the shop.', null], [account, 'Kim']]);
  // The same words in another message are another matter.
  expect(shown(box(brought(account, null)), end(account, 'later'))).toEqual([[account, null], [account, 'Kim']]);
  const item = box(brought(account, null));
  expect(withLooked(item, { is: 'unclear' })).toEqual(item);
});

it('keeps what was found when the card has three texts already', () => {
  const brought = (text: string) => ({ what: 'text' as const, to: null, text, messageId: 'a', by: 'agent' as const, isNotes: false });
  const box = { ask: KIM, reading: { quote: KIM, brings: ['1', '2', '3'].map(brought), missing: { what: 'message', to: 'Kim', says: 'x' }, answers: [] } } as never;
  const end = { is: 'found' as const, finished: false, pieces: [{ what: 'text' as const, text: ORDER, messageId: 'order', by: 'person' as const, who: null, at: null, from: null }] };
  expect(withLooked(box, end).reading!.brings.map(({ text }) => text)).toEqual(['1', '2', ORDER]);
});

it('knows the names of an item', () => {
  expect(namesIn({ to: 'Kim', quote: 'Tomorrow, the WEB-63 questions to Kim about the Harbour at 10.' })).toEqual(['kim', 'web-63', 'harbour']);
});
