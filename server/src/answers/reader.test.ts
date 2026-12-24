import type { StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { afterEach, expect, it, vi } from 'vitest';
import { askCard, item, plan, THREE } from '../__tests__/fixtures/answers.js';
import { Store } from '../db.js';
import type { InboxCard } from '../types.js';
import { AnswerReader, type AboutReading, type PersonsWords } from './reader.js';

const open: { close: () => void }[] = [];
afterEach(() => { for (const one of open.splice(0).reverse()) one.close(); });

/** The reader of answers over an inbox of its own, as a reader of T3 uses it. */
function reader({ waitMs, canRead = () => true }: { waitMs?: number; canRead?: () => boolean } = {}) {
  const store = new Store(':memory:');
  const reads = plan();
  const about: AboutReading[] = [];
  const heard: string[] = [];
  const answers = new AnswerReader({
    store, canRead, waitMs, isBusy: () => false, answered: () => {}, changed: (threadId) => heard.push(threadId),
    read: (question, signal, what) => { about.push(what); return reads.readAnswer(question, signal); },
  });
  open.push(store, answers);
  const file = (askMessageId: string, over: Partial<InboxCard> = {}) => store.upsertCard(askCard({ askMessageId, ...over })).card;
  const now = (card: InboxCard) => store.getCardById(card.id)!;
  const folded = (card: InboxCard) => Object.values((now(card).metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined)?.items ?? {}).map(({ text }) => text);
  return { store, answers, asked: reads.asked, says: reads.says, about, heard, file, now, folded };
}
let count = 0;
const wrote = (text: string, over: Partial<PersonsWords> = {}): PersonsWords => ({ messageId: `words-${++count}`, text, at: new Date().toISOString(), ...over });
const soon = (check: () => void) => vi.waitFor(check, { timeout: 2000 });
const how = (answers: AnswerReader, ask: InboxCard, ...words: PersonsWords[]) => [...answers.look(ask, words).words.values()];

it('reads words from T3 once, and folds what they settle on the card and in the ask', async () => {
  const { answers, asked, says, heard, file, folded } = reader();
  const card = file('ask-1');
  const words = wrote('accept all of them');
  expect(answers.look(card, [words])).toMatchObject({ answered: null, closed: null });
  expect(how(answers, card, words)).toEqual(['wait']);
  expect(answers.readingOf(card)).toEqual({ since: expect.any(String) });
  says({ 1: 'accept all of them' });
  await soon(() => expect(folded(card)).toEqual(['accept all of them']));
  await soon(() => expect(heard).toEqual(['thread-1']));
  expect(answers.look(card, [words])).toMatchObject({ closed: null, answered: { askMessageId: 'ask-1', items: { 0: { by: 'words', said: words.messageId } } } });
  expect(how(answers, card, words)).toEqual(['read']);
  expect(answers.readingOf(card)).toBeUndefined();
  expect(asked).toHaveLength(1);
});

it('asks about what is new alone when the agent repeats an ask with one more item', async () => {
  const { answers, asked, says, file, folded } = reader();
  const first = file('ask-1');
  const words = wrote('accept all of them');
  answers.look(first, [words]);
  says({ 1: 'accept all of them' });
  await soon(() => expect(folded(first)).toHaveLength(1));
  const second = file('ask-2', { items: [...THREE, item('Which colour?')] });
  expect(how(answers, second, words)).toEqual(['wait']);
  expect(asked[1].question.items).toMatchObject([{ number: 4, ask: 'Which colour?' }]);
  says({});
  await soon(() => expect(answers.look(second, [words]).answered?.items).toMatchObject({ 0: { text: 'accept all of them' } }));
  expect(asked).toHaveLength(2);
});

it('waits for the card of an ask that was answered at once, since its group says who may read it', async () => {
  const { answers, asked, heard, file } = reader();
  const early = askCard({ askMessageId: 'ask-1' }) as InboxCard;
  const words = wrote('accept all of them');
  expect(how(answers, early, words)).toEqual(['wait']);
  expect(answers.readingOf(early)).toEqual({ since: expect.any(String) });
  expect(asked).toHaveLength(0);
  await soon(() => expect(heard).toEqual(['thread-1']));
  expect(how(answers, file('ask-1'), words)).toEqual(['wait']);
  expect(asked).toHaveLength(1);

  // One that gets no card goes by the rules in the end, and one with a single item does so at once.
  const never = askCard({ askMessageId: 'ask-2' }) as InboxCard;
  expect(how(answers, never, words)).toEqual(['wait']);
  const short = reader({ waitMs: 1 });
  await soon(() => expect(how(short.answers, never, words)).toEqual(['rules']));
  expect(how(answers, askCard({ askMessageId: 'ask-3', items: [item('Go on?')] }) as InboxCard, words)).toEqual(['rules']);
});

it('leaves it to the rules when the plan takes too long, and still counts what it says then', async () => {
  const { answers, says, heard, file, folded } = reader({ waitMs: 20 });
  const card = file('ask-1');
  const words = wrote('accept all of them');
  answers.look(card, [words]);
  await soon(() => expect(how(answers, card, words)).toEqual(['rules']));
  expect(answers.readingOf(card)).toBeUndefined();
  await soon(() => expect(heard).toHaveLength(1));
  says({ 1: 'accept all of them' });
  await soon(() => expect(folded(card)).toEqual(['accept all of them']));
});

it('does not ask twice what no plan could read', async () => {
  const { answers, asked, file } = reader();
  const card = file('ask-1');
  const words = wrote('accept all of them');
  answers.look(card, [words]);
  asked[0].answer(null);
  await soon(() => expect(how(answers, card, words)).toEqual(['rules']));
  expect(asked).toHaveLength(1);
});

it('reads a message anew that the person changed while it waited, and takes back what the old words settled', async () => {
  const { answers, asked, says, file, now, folded } = reader();
  const card = file('ask-1');
  const words = wrote('all of it, and I am signed in');
  answers.look(card, [words]);
  says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in' });
  await soon(() => expect(now(card).status).toBe('done'));
  const changed = { ...words, text: 'only the first one, yes' };
  expect(how(answers, card, changed)).toEqual(['wait']);
  expect(now(card)).toMatchObject({ status: 'open' });
  expect(folded(card)).toEqual([]);
  expect(asked[1].question).toMatchObject({ words: 'only the first one, yes', before: [] });
});

it('takes back what a message settled that never got to the agent, and counts it again when T3 brings it after all', async () => {
  const { answers, asked, says, file, now, folded } = reader();
  const card = file('ask-1');
  const words = wrote('all of it, and I am signed in');
  answers.look(card, [words]);
  says({ 1: 'all of it', 2: 'all of it', 3: 'I am signed in' });
  await soon(() => expect(now(card).status).toBe('done'));
  answers.gone('thread-1', words.messageId);
  expect(now(card)).toMatchObject({ status: 'open' });
  expect(now(card).metadata.closedByWords).toBeUndefined();
  expect(folded(card)).toEqual([]);
  expect(how(answers, card, words)).toEqual(['read']);
  expect(now(card)).toMatchObject({ status: 'done', metadata: { closedByWords: { said: words.messageId } } });
  expect(asked).toHaveLength(1);
});

it('opens a card that two messages had closed when the agent never gets the first of them', async () => {
  const { answers, says, file, now, folded, store } = reader();
  const cards = [file('ask-1'), file('ask-2', { threadId: 'thread-2' })];
  for (const card of cards) {
    const [first, second] = [wrote('accept all of them'), wrote('send it, and I am signed in')];
    answers.look(card, [first]);
    says({ 1: 'accept all of them' });
    await soon(() => expect(folded(card)).toHaveLength(1));
    if (card === cards[0]) {
      answers.look(card, [first, second]);
      says({ 2: 'send it', 3: 'I am signed in' });
      await soon(() => expect(now(card).status).toBe('done'));
    } else {
      store.updateCardStatus(card.id, 'done', { resolutionNote: 'marked_done_in_inbox' });
    }
    answers.gone(card.threadId!, first.messageId);
  }
  expect(now(cards[0])).toMatchObject({ status: 'open', resolutionNote: null });
  expect(now(cards[0]).metadata.closedByWords).toBeUndefined();
  expect(folded(cards[0])).toEqual(['send it', 'I am signed in']);
  // The person closed this one by hand, whatever became of what they had written.
  expect(now(cards[1])).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox' });
});

it('leaves a card closed that the person closed by hand before the rules came to their words', async () => {
  const { answers, says, heard, file, now, store } = reader({ waitMs: 20 });
  const card = file('ask-1');
  const at = new Date().toISOString();
  const close = vi.fn();
  const words = answers.begin(card, 'one moment', at, { closes: true, close });
  words.sent('words-1', at);
  store.updateCardStatus(card.id, 'done', { resolutionNote: 'marked_done_in_inbox', resolvedAt: new Date(Date.now() + 1).toISOString() });
  await soon(() => expect(close).toHaveBeenCalled());
  says({});
  await soon(() => expect(heard).toHaveLength(2));
  expect(now(card)).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox' });
});

it('tells the plan what had closed a card when the person writes on, also after a start', async () => {
  const { answers, asked, says, file, now, store } = reader();
  const card = file('ask-1');
  const first = wrote('all of it');
  answers.look(card, [first]);
  says({ 1: 'all of it', 2: 'all of it' });
  await soon(() => expect(Object.keys((now(card).metadata.answeredDecisions as StoredAnsweredDecisionsState).items)).toHaveLength(2));
  answers.look(card, [first, wrote('and I am signed in now')]);
  expect(asked[1].question).toMatchObject({ before: ['all of it'], isMore: false });
  says({ 3: 'I am signed in' });
  await soon(() => expect(now(card).status).toBe('done'));

  const [rule, at] = [{ closes: false, close: () => {} }, new Date(Date.now() + 5).toISOString()];
  answers.begin(now(card), 'what does B cost?', at, rule);
  expect(asked[2].question).toMatchObject({ before: ['all of it', 'and I am signed in now'], isMore: true });
  const reads = plan();
  const later = new AnswerReader({ store, canRead: () => true, read: reads.readAnswer, isBusy: () => false, answered: () => {}, changed: () => {} });
  open.push(later);
  later.begin(now(card), 'what does B cost?', at, rule);
  expect(reads.asked[0].question).toMatchObject({ before: ['all of it', 'I am signed in', 'and I am signed in now'], isMore: true, items: [{ number: 1 }, { number: 2 }, { number: 3 }] });
});

it('tells the plan what the agent asked after it, for words that were typed in T3', () => {
  const { answers, asked, file, store } = reader();
  const [older, newer] = [file('ask-1'), file('ask-2', { askCreatedAt: '2026-12-01T09:05:00.000Z', items: [], summary: 'Order the banner?', kind: 'decision' })];
  answers.look(older, [wrote('yes')]);
  expect(asked[0].question.later).toEqual(['Order the banner?']);
  answers.look(newer, [wrote('yes')]);
  expect(asked[1].question.later).toEqual([]);
  // Words that go out from a card are for that card.
  answers.begin(older, 'yes', new Date().toISOString(), { closes: false, close: () => {} });
  expect(asked[2].question.later).toEqual([]);
  // What is closed by the time they write does not count.
  store.updateCardStatus(newer.id, 'done', { resolutionNote: 'ok', resolvedAt: '2026-12-01T09:06:00.000Z' });
  answers.look(older, [wrote('yes please')]);
  expect(asked[3].question.later).toEqual([]);
});

it('knows what the person wrote since for an ask, from T3 or from here, also after a start', () => {
  const { answers, file, store } = reader();
  const [card, other] = [file('ask-1'), file('ask-2', { askCreatedAt: '2026-12-01T09:05:00.000Z', summary: 'Order the banner?' })];
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const since = (minutes: number, presses = false, one = card) => answers.writtenSince(one, Date.parse(minutesAgo(minutes)), presses);
  expect(since(60)).toBeNull();
  answers.look(card, [wrote('no, keep them', { at: minutesAgo(30) })]);
  expect([since(40), since(20)]).toEqual(['no, keep them', null]);
  // Words that waited here count from when they were written, though T3 dates them by when it got them.
  const rule = { closes: false, close: () => {} };
  answers.begin(card, 'wait until tomorrow', minutesAgo(25), rule).sent('words-waited', minutesAgo(1));
  answers.look(card, [{ messageId: 'words-waited', text: 'wait until tomorrow', at: minutesAgo(1) }]);
  expect([since(28), since(20)]).toEqual(['wait until tomorrow', null]);
  answers.notePress(card, 'press-1', '1. Approve', minutesAgo(10));
  expect([since(20), since(20, true)]).toEqual([null, '1. Approve']);
  // Nothing of this was for the other ask of the thread.
  expect(since(60, true, other)).toBeNull();

  const later = new AnswerReader({ store, canRead: () => true, read: async () => null, isBusy: () => false, answered: () => {}, changed: () => {} });
  open.push(later);
  const closed = store.getCardById(other.id)!;
  expect(later.writtenSince({ ...closed, status: 'done', resolvedAt: minutesAgo(5), metadata: { closedByWords: { at: minutesAgo(4), words: 'yes', said: 'words-0' } } },
    Date.parse(minutesAgo(9)), false)).toBe('yes');
});

it('still knows after a start when words were written that a plan has read', async () => {
  const { answers, says, file, store, folded, now } = reader();
  const card = file('ask-1');
  const at = new Date(Date.now() - 1_800_000).toISOString();
  answers.begin(card, 'accept all of them', at, { closes: false, close: () => {} }).sent('words-1', new Date().toISOString());
  says({ 1: 'accept all of them' });
  await soon(() => expect(folded(card)).toEqual(['accept all of them']));
  const later = new AnswerReader({ store, canRead: () => true, read: async () => null, isBusy: () => false, answered: () => {}, changed: () => {} });
  open.push(later);
  expect(later.writtenSince(now(card), Date.parse(at) - 1, false)).toBe('accept all of them');
  expect(later.writtenSince(now(card), Date.parse(at), false)).toBeNull();
});

it('sends nothing any more once the card is in another group, or closed by a press', () => {
  const { answers, about, file, store } = reader();
  const [first, second] = [file('ask-1'), file('ask-2', { threadId: 'thread-2' })];
  answers.look(first, [wrote('yes')]);
  answers.look(second, [wrote('yes')]);
  expect(about.map((one) => one.stillWanted())).toEqual([true, true]);
  store.db.prepare('UPDATE cards SET workspace = ? WHERE id = ?').run('elsewhere', first.id);
  store.updateCardStatus(second.id, 'done', { resolutionNote: 'no', resolvedAt: new Date().toISOString() });
  expect(about.map((one) => one.stillWanted())).toEqual([false, false]);
});

it('leaves to the rules what is no answer to read, and what is too much for one thread', () => {
  const off = reader({ canRead: () => false });
  expect(how(off.answers, off.file('ask-1'), wrote('yes'))).toEqual(['rules']);
  const { answers, asked, file, store } = reader();
  const card = file('ask-1');
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  store.setMeta('answers_read_since', hoursAgo(100));
  const later = new AnswerReader({ store, canRead: () => true, read: async () => null, isBusy: () => false, answered: () => {}, changed: () => {} });
  open.push(later);
  expect(how(answers, card, wrote('yes', { at: hoursAgo(1) }))).toEqual(['rules']);
  expect(how(later, card, wrote('yes', { at: hoursAgo(13) }))).toEqual(['rules']);
  expect(how(answers, file('ask-2', { threadId: 'thread-2', kind: 'outbound_draft' }), wrote('yes'))).toEqual(['rules']);
  expect(how(answers, file('ask-3', { threadId: 'thread-3', metadata: { t3RuntimeRequest: { requestId: 'r', type: 'user_input_request' } } }), wrote('yes'))).toEqual(['rules']);
  expect(asked).toHaveLength(0);
  const many = Array.from({ length: 31 }, (_, i) => wrote(`and number ${i}`));
  expect(how(answers, card, ...many)).toEqual([...Array(30).fill('wait'), 'rules']);
  expect(asked).toHaveLength(30);
  // Another thread has its own.
  expect(how(answers, file('ask-4', { threadId: 'thread-4' }), wrote('yes'))).toEqual(['wait']);
});
