import { putOffWords, type StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import { afterEach, expect, it, vi } from 'vitest';
import { askCard, dayIn, item, plan, THREE, TUESDAY } from '../__tests__/fixtures/answers.js';
import { Store } from '../db.js';
import { forAsk, replyIds } from '../t3-host/reply-ids.js';
import type { InboxCard } from '../types.js';
import { itemsOf } from './question.js';
import { AnswerReader, type AboutReading, type PersonsWords } from './reader.js';

const open: { close: () => void }[] = [];
const isQuestion = (_card: InboxCard, words: string) => words.endsWith('?');
afterEach(() => { for (const one of open.splice(0).reverse()) one.close(); });

/** The reader of answers over an inbox of its own, as a reader of T3 uses it. */
function reader({ waitMs, canRead = () => true }: { waitMs?: number; canRead?: () => boolean } = {}) {
  const store = new Store(':memory:');
  const reads = plan();
  const about: AboutReading[] = [];
  const heard: string[] = [];
  const answers = new AnswerReader({
    store, canRead, waitMs, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: (threadId) => heard.push(threadId),
    read: (question, signal, what) => { about.push(what); return reads.readAnswer(question, signal); },
  });
  open.push(store, answers);
  const file = (askMessageId: string, over: Partial<InboxCard> = {}) => store.upsertCard(askCard({ askMessageId, ...over })).card;
  const now = (card: InboxCard) => store.getCardById(card.id)!;
  const progress = (card: InboxCard) => now(card).metadata.answeredDecisions as StoredAnsweredDecisionsState | undefined;
  const folded = (card: InboxCard) => Object.values(progress(card)?.items ?? {}).map(({ text }) => text);
  /** The person puts the item with this number on Hold, or picks something for it, as the server writes it down. */
  const press = (card: InboxCard, number: number, at = soonAfter(), text: string | null = null) => {
    const { items = {}, revisions = {} } = progress(card) ?? {};
    const { [number - 1]: _, ...others } = items;
    const picked = text === null ? {} : { [number - 1]: { choice: 'override' as const, text, answeredAt: at, itemHash: itemsOf(card)[number - 1].mark } };
    store.updateCardMetadata(card.id, { ...now(card).metadata, answeredDecisions: { askMessageId: card.askMessageId, items: { ...others, ...picked }, revisions: { ...revisions, [number - 1]: at } } });
    answers.notePress(card, `press-${++count}`, text ?? 'hold', at, [number - 1]);
  };
  return { store, answers, asked: reads.asked, says: reads.says, about, heard, file, now, folded, press };
}
let count = 0;
let last = 0;
/** The next moment. What happens one after the other has one time after the other. */
const soonAfter = () => new Date(last = Math.max(last + 1, Date.now())).toISOString();
const wrote = (text: string, over: Partial<PersonsWords> = {}): PersonsWords => ({ messageId: `words-${++count}`, text, at: soonAfter(), ...over });
const soon = (check: () => void) => vi.waitFor(check, { timeout: 2000 });
const pause = () => new Promise((resolve) => setTimeout(resolve, 30));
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

const MORE = [...THREE, item('Delete the old shop?')];

it('leaves open what the agent asked for the first time after the words were written', async () => {
  const { answers, asked, says, file, folded, now } = reader();
  const first = file('ask-1');
  const words = wrote('yes to all of it');
  answers.look(first, [words]);
  says({ 1: 'yes', 2: 'yes', 3: 'yes to all of it' });
  await soon(() => expect(now(first).status).toBe('done'));
  const second = file('ask-2', { items: MORE, askCreatedAt: soonAfter() });
  // T3 can date what waited in its queue by when it began on it.
  for (const seen of [words, { ...words, at: soonAfter() }]) {
    const look = answers.look(second, [seen]);
    expect(look).toMatchObject({ closed: null, words: new Map([[words.messageId, 'read']]) });
    expect(Object.keys(look.answered!.items)).toEqual(['0', '1', '2']);
  }
  // Something else that it asks then has nothing to do with them, also when it is the only thing.
  const third = file('ask-3', { items: MORE.slice(3), askCreatedAt: soonAfter() });
  expect(answers.look(third, [words])).toEqual({ answered: null, closed: null, keepsOpen: false, words: new Map([[words.messageId, 'read']]) });
  // Nobody can tell what words were about that no plan had read by then.
  expect(answers.look(second, [wrote('and yes to that', { at: words.at })])).toMatchObject({ answered: null, closed: null });
  expect(asked).toHaveLength(1);
  expect(folded(third)).toEqual([]);
});

it('leaves it open as well when the agent asks while a plan still reads the words', async () => {
  const { answers, asked, says, file, folded, now } = reader();
  const words = wrote('yes to all of it');
  answers.look(file('ask-1'), [words]);
  const second = file('ask-2', { items: MORE, askCreatedAt: soonAfter() });
  const other = file('ask-3', { items: MORE.slice(3), askCreatedAt: soonAfter() });
  expect([...how(answers, second, words), ...how(answers, other, words)]).toEqual(['wait', 'read']);
  says({ 1: 'yes', 2: 'yes', 3: 'yes to all of it' });
  await soon(() => expect(folded(second)).toEqual(['yes', 'yes', 'yes to all of it']));
  expect([second, other].map((card) => now(card).status)).toEqual(['open', 'open']);
  expect(folded(other)).toEqual([]);
  expect(asked).toHaveLength(1);
});

it('counts what was written while the agent still wrote its question for an earlier one alone', async () => {
  const { answers, asked, says, file, folded } = reader();
  const [begun, words] = [soonAfter(), wrote('yes to all of it')];
  answers.look(file('ask-1'), [words]);
  says({ 1: 'yes', 2: 'yes', 3: 'yes to all of it' });
  const second = { ...file('ask-2', { items: MORE, askCreatedAt: begun }), finishedAt: soonAfter() };
  await soon(() => expect(Object.keys(answers.look(second, [words]).answered?.items ?? {})).toEqual(['0', '1', '2']));
  // Where there is none they are about something else: the question stands at the end of the message.
  const alone = { ...file('ask-3', { threadId: 'thread-2', askCreatedAt: begun }), finishedAt: soonAfter() };
  expect(how(answers, alone, words)).toEqual(['read']);
  expect(asked).toHaveLength(1);
  expect(how(answers, alone, wrote('yes to 1'))).toEqual(['wait']);
  says({ 1: 'yes to 1' });
  await soon(() => expect(folded(alone)).toEqual(['yes to 1']));
});

it('counts the note that a draft went out for the ask in its ID alone, also when the next one has the same row', async () => {
  const { answers, file, now } = reader({ canRead: () => false });
  const draft = { kind: 'outbound_draft' as const, items: [item('Send it')] };
  const first = file('ask-1', draft);
  const note = wrote('Sent message to Dana Reyes. This is about your Mail draft that reads "Hi Dana.".', { messageId: forAsk(replyIds('note', 'draft-1'), 'ask-1').messageId });
  answers.look(first, [{ ...note, isForIt: true }]);
  await soon(() => expect(now(first).status).toBe('done'));
  const second = file('ask-2', { ...draft, askCreatedAt: soonAfter() });
  for (const seen of [{ ...note, to: first, isForAnother: true as const }, { ...note, at: soonAfter(), isForIt: true as const }]) {
    expect(answers.look(second, [seen])).toMatchObject({ closed: null, words: new Map([[note.messageId, 'read']]) });
  }
});

it('takes words for older than a question when the clock of either computer says so', async () => {
  const { answers, asked, says, file, now } = reader();
  const first = file('ask-1');
  const words = wrote('yes to all of it');
  answers.begin(first, words.text, words.at, { closes: false, close: () => {} }).sent(words.messageId, words.at);
  says({ 1: 'yes', 2: 'yes', 3: 'yes to all of it' });
  await soon(() => expect(now(first).status).toBe('done'));
  // The clock of the computer that asks is slow. There the words came a minute earlier, and the ask half a minute after them.
  const slow = (seconds: number) => new Date(Date.parse(words.at) + seconds * 1000).toISOString();
  const look = answers.look(file('ask-2', { items: MORE, askCreatedAt: slow(-30) }), [{ ...words, at: slow(-60) }]);
  expect(Object.keys(look.answered!.items)).toEqual(['0', '1', '2']);
  expect(asked).toHaveLength(1);
});

it('reads messages to one ask one after the other, and opens again what the later one asks about', async () => {
  const { answers, asked, says, file, folded, now } = reader();
  const card = file('ask-1');
  const [first, second] = [wrote('Yes to 1 and 2'), wrote('Wait, what does 2 cost?')];
  expect(how(answers, card, first, second)).toEqual(['wait', 'wait']);
  expect(asked.map(({ question }) => question.words)).toEqual(['Yes to 1 and 2']);
  says({ 1: 'Yes to 1', 2: 'Yes to 1 and 2' });
  await soon(() => expect(asked).toHaveLength(2));
  expect(asked[1].question).toMatchObject({ words: 'Wait, what does 2 cost?', before: ['Yes to 1 and 2'], items: [
    { number: 1, settledBy: 'Yes to 1' }, { number: 2, settledBy: 'Yes to 1 and 2' }, { number: 3, settledBy: null }] });
  says({}, { again: [2] });
  await soon(() => expect(folded(card)).toEqual(['Yes to 1']));
  // The reader of T3 comes to the same, also when the agent repeats the ask before it has read them.
  const repeated = file('ask-2', { askCreatedAt: soonAfter() });
  for (const ask of [now(card), repeated]) {
    const look = answers.look(ask, [first, second]);
    expect(look).toMatchObject({ closed: null, answered: { items: { 0: { text: 'Yes to 1' } }, revisions: { 1: second.at } } });
    expect(Object.keys(look.answered!.items)).toEqual(['0']);
  }
  expect(asked).toHaveLength(2);
  // A new answer to it counts.
  answers.look(card, [first, second, wrote('then yes to 2')]);
  says({ 2: 'yes to 2' });
  await soon(() => expect(folded(card)).toEqual(['Yes to 1', 'yes to 2']));
});

it('gives the plan what the person wrote about the same ask before, and nothing about another one', async () => {
  const { answers, asked, says, file } = reader();
  answers.look(file('ask-1', { items: MORE.slice(3) }), [wrote('yes, delete it')]);
  const second = file('ask-2', { askCreatedAt: soonAfter() });
  const words = [wrote('hm, the first one'), wrote('yes to that')];
  answers.look(second, words);
  says({}, { rest: 'unsure' });
  await soon(() => expect(asked).toHaveLength(3));
  expect(asked.map(({ question }) => [question.words, question.before])).toEqual([
    ['yes, delete it', []], ['hm, the first one', []], ['yes to that', ['hm, the first one']]]);
});

it('settles nothing with older words that come to light after a later question', async () => {
  const { answers, asked, says, file, folded, now } = reader();
  const card = file('ask-1');
  const [first, second] = [wrote('Yes to all of it'), wrote('Wait, what does 2 cost?')];
  // This one went out from here, and the first was typed in T3 a moment before.
  answers.begin(card, second.text, second.at, { closes: false, close: () => {} }).sent(second.messageId, second.at);
  expect(how(answers, card, first)).toEqual(['wait']);
  says({}, { asksBack: true });
  await soon(() => expect(how(answers, card, first)).toEqual(['read']));
  expect(answers.look(card, [first, second])).toMatchObject({ answered: null, closed: null });
  expect(folded(card)).toEqual([]);
  expect(now(card).status).toBe('open');
  expect(asked).toHaveLength(1);
});

it('reads on with the next message when no plan can read the one before', async () => {
  const { answers, asked, says, file, folded } = reader();
  const card = file('ask-1');
  answers.look(card, [wrote('Yes to 1 and 2'), wrote('and I am signed in')]);
  asked[0].answer(null);
  await soon(() => expect(asked).toHaveLength(2));
  says({ 3: 'I am signed in' });
  await soon(() => expect(folded(card)).toEqual(['I am signed in']));
});

/** A card with three items that these words, typed in T3, have closed. */
async function closed(over: Parameters<typeof reader>[0] = {}) {
  const one = reader(over);
  const card = one.file('ask-1');
  const words = wrote('yes to all of it');
  one.answers.look(card, [words]);
  one.says({ 1: 'yes', 2: 'yes to all', 3: 'yes to all of it' });
  await soon(() => expect(one.now(card).status).toBe('done'));
  return { ...one, card, words };
}

it('opens a card again for a second thought that is typed in T3, until the agent has gone on with the first words', async () => {
  const { answers, asked, says, card, words, now, folded } = await closed();
  const thought = wrote('Wait, what does 2 cost?');
  expect(how(answers, now(card), words, thought)).toEqual(['read', 'rules']);
  expect(now(card).status).toBe('done');
  expect(asked).toHaveLength(1);
  const ask = { ...now(card), said: words.messageId };
  expect(how(answers, ask, words, thought)).toEqual(['read', 'wait']);
  says({}, { again: [2] });
  await soon(() => expect(now(card)).toMatchObject({ status: 'open', resolutionNote: null, reopenedAt: thought.at }));
  expect(folded(card)).toEqual(['yes', 'yes to all of it']);
  expect(now(card).metadata.closedByWords).toBeUndefined();
});

it('leaves a card closed when the second message is a word of thanks', async () => {
  const { answers, asked, says, heard, card, words, now, folded } = await closed();
  const thanks = wrote('great, thank you');
  answers.look({ ...now(card), said: words.messageId }, [words, thanks]);
  says({}, { rest: 'unsure' });
  await soon(() => expect(how(answers, now(card), words, thanks)).toEqual(['read', 'read']));
  expect(now(card)).toMatchObject({ status: 'done', metadata: { closedByWords: { said: words.messageId } } });
  expect(folded(card)).toHaveLength(3);
  expect([asked.length, heard.length > 0]).toEqual([2, true]);
});

it('opens all of a card for a question back that no plan can read, by the word rules', async () => {
  const ways: ((given: Awaited<ReturnType<typeof closed>>, text: string) => void)[] = [
    // Typed in T3, and the plan gives no answer.
    ({ answers, asked, card, words, now }, text) => {
      answers.look({ ...now(card), said: words.messageId }, [words, wrote(text)]);
      asked.at(-1)!.answer(null);
    },
    // Typed in T3, or sent from here, while no plan may be asked.
    ({ answers, card, words, now }, text) => { able = false; answers.look({ ...now(card), said: words.messageId }, [words, wrote(text)]); },
    ({ answers, card, now }, text) => {
      able = false;
      const at = soonAfter();
      answers.begin(now(card), text, at, { closes: false, close: () => {} }).sent(`sent-${++count}`, at);
    },
  ];
  let able = true;
  for (const way of ways) {
    for (const [text, status, left] of [['thank you', 'done', 3], ['Wait, what does 2 cost?', 'open', 0]] as const) {
      able = true;
      const given = await closed({ canRead: () => able });
      // Whether a plan may be asked is looked up twice a second.
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_000);
      way(given, text);
      await pause();
      vi.restoreAllMocks();
      expect(given.now(given.card).status).toBe(status);
      expect(given.folded(given.card)).toHaveLength(left);
    }
  }
});

it('lets a press win over words from before it, also while a plan reads them', async () => {
  const { answers, asked, says, file, folded, now, press } = reader();
  const card = file('ask-1');
  const words = wrote('yes to all of it');
  answers.look(card, [words]);
  press(card, 2);
  says({ 1: 'yes', 2: 'yes to all', 3: 'yes to all of it' });
  await soon(() => expect(folded(card)).toEqual(['yes', 'yes to all of it']));
  expect(now(card).status).toBe('open');
  expect(answers.look(card, [words])).toMatchObject({ closed: null, answered: { items: { 0: { text: 'yes' }, 2: { text: 'yes to all of it' } } } });
  // And in the ask that the agent repeats before it has any of it.
  const look = answers.look(file('ask-2', { askCreatedAt: soonAfter() }), [words]);
  expect(look.closed).toBeNull();
  expect(Object.keys(look.answered!.items)).toEqual(['0', '2']);
  // Words from after the press count again.
  answers.look(card, [words, wrote('and yes to 2 now')]);
  expect(asked[1].question.items.map(({ settledBy }) => settledBy)).toEqual(['yes', null, 'yes to all of it']);
  says({ 2: 'yes to 2' });
  await soon(() => expect(now(card).status).toBe('done'));
});

it('opens a card that words had closed for a Hold, with that item alone', async () => {
  const { answers, card, words, now, folded, press, file } = await closed();
  const at = soonAfter();
  press(card, 2, at);
  expect(now(card)).toMatchObject({ status: 'open', reopenedAt: at });
  expect(now(card).metadata.closedByWords).toBeUndefined();
  expect(folded(card)).toEqual(['yes', 'yes to all of it']);
  // Neither the ask nor one that repeats it closes with the same words again.
  for (const ask of [now(card), file('ask-2', { askCreatedAt: soonAfter() })]) {
    expect(answers.look(ask, [words])).toMatchObject({ closed: null, answered: { items: { 0: { text: 'yes' }, 2: { text: 'yes to all of it' } } } });
  }
});

it('leaves a card closed for a press that settles, and for one from before the words that closed it', async () => {
  const { card, now, press } = await closed();
  press(card, 2, soonAfter(), 'the smaller one');
  expect(now(card).status).toBe('done');
  const other = await closed();
  other.press(other.card, 2, new Date(Date.parse(other.words.at) - 1_000).toISOString());
  expect(other.now(other.card).status).toBe('done');
});

it('asks about a message as things stood when it was written', async () => {
  const { answers, asked, says, file, press } = reader();
  const card = file('ask-1');
  press(card, 1, soonAfter(), 'yes');
  const words = wrote('yes');
  press(card, 3);
  // Two were open then, so that a bare yes is for neither of them alone.
  answers.look(card, [words]);
  expect(asked[0].question.items).toMatchObject([{ number: 2, settledBy: null }, { number: 3, settledBy: null }]);
  says({}, { rest: 'unsure' });
  await soon(() => expect(how(answers, card, words)).toEqual(['read']));
  // The person has gone on from both of them, so nobody has to read an older one.
  press(card, 2);
  const older = wrote('no', { at: words.at });
  answers.look(card, [words, older]);
  expect(how(answers, card, words, older)).toEqual(['read', 'read']);
  expect(asked).toHaveLength(1);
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

it('takes no message for a changed one because a reader of T3 hides a code or a long name in it', async () => {
  const { answers, asked, says, file, now } = reader();
  const card = file('ask-1');
  const typed = `all of it, the code is 48151623. The list is at https://docs.example.com/d/${'aB3xY9'.repeat(7)}/edit now`;
  const hidden = 'all of it, the code is [masked:one-time-code]. The list is at https://docs.example.com/d/[masked:high-entropy]/edit now';
  const words = wrote(typed);
  answers.look(card, [words]);
  says({ 1: 'all of it', 2: 'all of it', 3: 'all of it' });
  await soon(() => expect(now(card).status).toBe('done'));
  for (const text of [hidden, typed, hidden]) expect(how(answers, card, { ...words, text })).toEqual(['read']);
  expect(now(card).status).toBe('done');
  expect(asked).toHaveLength(1);
  expect(how(answers, card, { ...words, text: hidden.replace('all of it', 'none of it') })).toEqual(['wait']);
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
  const { answers, says, file, now, store } = reader({ waitMs: 20 });
  const card = file('ask-1');
  const at = new Date().toISOString();
  const close = vi.fn();
  const words = answers.begin(card, 'one moment', at, { closes: true, close });
  words.sent('words-1', at);
  store.updateCardStatus(card.id, 'done', { resolutionNote: 'marked_done_in_inbox', resolvedAt: new Date(Date.now() + 1).toISOString() });
  await soon(() => expect(close).toHaveBeenCalled());
  says({});
  await soon(() => expect(how(answers, card, { messageId: 'words-1', text: 'one moment', at })).toEqual(['read']));
  expect(now(card)).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox' });
});

it('opens a card whose words settle nothing only when these very words had closed it', async () => {
  const later = () => soonAfter();
  const ways: [string, (one: ReturnType<typeof reader>, card: InboxCard, words: PersonsWords) => void, string][] = [
    ['the rules, at the time that T3 has for them', ({ store }, card, words) =>
      store.updateCardStatus(card.id, 'done', { resolutionNote: 'answered_in_t3', resolvedAt: words.t3At }), 'open'],
    ['a newer answer, or a DONE of the agent', ({ store }, card) =>
      store.updateCardStatus(card.id, 'done', { resolutionNote: 'answered_in_t3', resolvedAt: later() }), 'done'],
    ['the link, by these words', ({ store }, card, words) => {
      store.updateCardMetadata(card.id, { closedByThread: { note: 'answered_in_t3', status: 'open', snoozedUntil: null, by: words.messageId } });
      store.updateCardStatus(card.id, 'done', { resolutionNote: 'answered_in_t3' });
    }, 'open'],
    ['the link, by newer ones', ({ store }, card) => {
      store.updateCardMetadata(card.id, { closedByThread: { note: 'answered_in_t3', status: 'open', snoozedUntil: null, by: 'words-later' } });
      store.updateCardStatus(card.id, 'done', { resolutionNote: 'answered_in_t3' });
    }, 'done'],
  ];
  for (const [what, closes, status] of ways) {
    const one = reader({ waitMs: 5 });
    const card = one.file('ask-1');
    const words = wrote('look at the lights first');
    words.t3At = new Date(Date.parse(words.at) + 5).toISOString();
    one.answers.look(card, [words]);
    await soon(() => expect(how(one.answers, card, words)).toEqual(['rules']));
    closes(one, card, words);
    one.says({});
    await soon(() => expect(how(one.answers, card, words)).toEqual(['read']));
    expect(one.now(card).status, what).toBe(status);
  }
});

it('opens a card that slow words had closed for a Hold and for a question back from before they got there', async () => {
  for (const goesOn of ['holds', 'asks'] as const) {
    const { answers, asked, says, store, file, now, folded, press } = reader();
    const card = file('ask-1');
    const [written, since, sent] = [soonAfter(), soonAfter(), new Date(Date.now() + 60_000).toISOString()];
    answers.begin(card, 'yes to all of it', written, { closes: false, close: () => {} }).sent('slow', sent);
    says({ 1: 'yes', 2: 'yes to all', 3: 'yes to all of it' });
    await soon(() => expect(now(card)).toMatchObject({ status: 'done', resolvedAt: sent, metadata: { closedByWords: { writtenAt: written } } }));
    if (goesOn === 'holds') press(card, 2, since);
    else {
      answers.begin(now(card), 'Wait, what does 2 cost?', since, { closes: false, close: () => {} }).sent('question', sent);
      expect(asked.at(-1)!.question.items.map(({ settledBy }) => settledBy)).toEqual(['yes', 'yes to all', 'yes to all of it']);
      says({}, { again: [2] });
    }
    await soon(() => expect(now(card).status).toBe('open'));
    expect(folded(card)).toEqual(['yes', 'yes to all of it']);
    // An ask without a list of items has nothing else that says when.
    const bare = file('ask-2', { items: [], askCreatedAt: soonAfter() });
    store.updateCardStatus(bare.id, 'done', { resolutionNote: 'yes', resolvedAt: sent });
    store.updateCardMetadata(bare.id, { closedByWords: { at: sent, writtenAt: written, words: 'yes', said: 'slow-too' } });
    answers.begin(now(bare), 'Wait, what does it cost?', since, { closes: false, close: () => {} }).sent('question-too', sent);
    expect(asked.at(-1)!.question.items).toMatchObject([{ settledBy: 'yes' }]);
    asked.at(-1)!.answer(null);
    await soon(() => expect(now(bare).status).toBe('open'));
  }
});

it('keeps what older words answered when a later message only did not speak of it', async () => {
  const { answers, says, file, folded, now } = reader();
  const card = file('ask-1');
  const [first, second] = [wrote('1. Use A'), wrote('and I am signed in')];
  // This one went out from here, and the first was typed in T3 a moment before.
  answers.begin(card, second.text, second.at, { closes: false, close: () => {} }).sent(second.messageId, second.at);
  says({ 3: 'I am signed in' });
  await soon(() => expect(folded(card)).toEqual(['I am signed in']));
  answers.look(card, [first, second]);
  await soon(() => expect(folded(card)).toEqual(['Use A', 'I am signed in']));
  expect(now(card).status).toBe('open');
});

it.each(['Not now', 'Defer for now'])('takes back an answer to which somebody says "%s" on another computer, without a plan', async (words) => {
  const { answers, asked, file, folded, now } = reader({ canRead: () => false });
  const card = file('ask-1', { items: MORE.slice(0, 2) });
  const [first, held] = [wrote('1. Use A\n2. yes'), wrote(`1. ${words}. Do not act on this yet.`)];
  answers.look(card, [first]);
  await soon(() => expect(now(card).status).toBe('done'));
  expect(how(answers, { ...now(card), said: first.messageId } as InboxCard, first, held)).toEqual(['read', 'read']);
  await soon(() => expect(now(card).status).toBe('open'));
  expect(folded(card)).toEqual(['yes']);
  expect(answers.look(card, [first, held])).toMatchObject({ closed: null, answered: { items: { 1: { text: 'yes' } } } });
  expect(asked).toHaveLength(0);
});

it('tells the plan what earlier words had settled when the person writes on, also after a start', async () => {
  const { answers, asked, says, file, now, folded, store } = reader();
  const card = file('ask-1');
  const first = wrote('all of it');
  answers.look(card, [first]);
  says({ 1: 'all of it', 2: 'all of it' });
  await soon(() => expect(folded(card)).toHaveLength(2));
  answers.look(card, [first, wrote('and I am signed in now')]);
  const before = [{ number: 1, settledBy: 'all of it' }, { number: 2, settledBy: 'all of it' }];
  expect(asked[1].question).toMatchObject({ before: ['all of it'], items: [...before, { number: 3, settledBy: null }] });
  says({ 3: 'I am signed in' });
  await soon(() => expect(now(card).status).toBe('done'));

  const [rule, at] = [{ closes: false, close: () => {} }, soonAfter()];
  answers.begin(now(card), 'what does B cost?', at, rule);
  const all = [...before, { number: 3, settledBy: 'I am signed in' }];
  expect(asked[2].question).toMatchObject({ before: ['all of it', 'and I am signed in now'], items: all });
  const reads = plan();
  const later = new AnswerReader({ store, canRead: () => true, read: reads.readAnswer, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
  open.push(later);
  later.begin(now(card), 'what does B cost?', at, rule);
  expect(reads.asked[0].question.items).toMatchObject(all);
});

it('tells the plan what the agent asked after it, for words that were typed in T3', () => {
  const { answers, asked, file, store } = reader();
  const [older, newer] = [file('ask-1'), file('ask-2', { askCreatedAt: '2026-12-01T09:05:00.000Z', items: [], summary: 'Order the banner?', kind: 'decision' })];
  answers.look(older, [wrote('yes')]);
  expect(asked[0].question.later).toEqual(['Order the banner?']);
  answers.look(newer, [wrote('yes')]);
  expect(asked[1].question.later).toEqual([]);
  // Words that go out from a card are for that card.
  const third = file('ask-3', { askCreatedAt: '2026-12-01T09:01:00.000Z' });
  answers.begin(third, 'yes', soonAfter(), { closes: false, close: () => {} });
  expect(asked[2].question.later).toEqual([]);
  // What is closed by the time they write does not count.
  for (const { id } of [older, newer]) store.updateCardStatus(id, 'done', { resolutionNote: 'ok', resolvedAt: '2026-12-01T09:06:00.000Z' });
  answers.look(file('ask-4', { askCreatedAt: '2026-12-01T09:04:00.000Z' }), [wrote('yes please')]);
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
  answers.notePress(card, 'press-1', '1. Approve', minutesAgo(10), [0]);
  expect([since(20), since(20, true)]).toEqual([null, '1. Approve']);
  // Nothing of this was for the other ask of the thread.
  expect(since(60, true, other)).toBeNull();

  const later = new AnswerReader({ store, canRead: () => true, read: async () => null, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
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
  const later = new AnswerReader({ store, canRead: () => true, read: async () => null, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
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
  const later = new AnswerReader({ store, canRead: () => true, read: async () => null, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
  open.push(later);
  expect(how(answers, card, wrote('yes', { at: hoursAgo(1) }))).toEqual(['rules']);
  expect(how(later, card, wrote('yes', { at: hoursAgo(13) }))).toEqual(['rules']);
  expect(how(answers, file('ask-2', { threadId: 'thread-2', kind: 'outbound_draft', items: [item('Send it to Dana Reyes?')] }), wrote('yes'))).toEqual(['rules']);
  expect(how(answers, file('ask-3', { threadId: 'thread-3', metadata: { t3RuntimeRequest: { requestId: 'r', type: 'user_input_request' } } }), wrote('yes'))).toEqual(['rules']);
  expect(asked).toHaveLength(0);
  const many = Array.from({ length: 31 }, (_, i) => wrote(`and number ${i}`));
  expect(how(answers, card, ...many)).toEqual([...Array(30).fill('wait'), 'rules']);
  // One after the other.
  expect(asked).toHaveLength(1);
  // Another thread has its own.
  expect(how(answers, file('ask-4', { threadId: 'thread-4' }), wrote('yes'))).toEqual(['wait']);
});

it('gives a plan the later ask that the words were written after, and takes no number in them for the older one', async () => {
  const { answers, asked, says, file, now } = reader();
  const older = file('ask-1');
  const after = askCard({ askMessageId: 'ask-2', askCreatedAt: '2026-12-01T09:05:00.000Z', items: [item('Cancel the hall?'), item('Fish or pasta?')] });
  // Nothing is known of the later ask yet but what its thread says.
  const byNumber = answers.look(older, [wrote('1. yes\n2. fish', { after })]);
  expect([asked, byNumber.answered, byNumber.closed]).toEqual([[], null, null]);
  expect(answers.isMissed(older, wrote('1. yes\n2. fish', { after }))).toBe(false);
  answers.look(older, [wrote('Cancel it, and fish.', { after })]);
  expect(asked.map(({ question }) => question.later)).toEqual([['Cancel the hall? / Fish or pasta?']]);
  says({});
  await soon(() => expect(now(older)).toMatchObject({ status: 'open' }));
  // Another list than the later one can only be for this ask, and a plan reads it.
  answers.look(older, [wrote('3. yes', { after })]);
  await soon(() => expect(asked).toHaveLength(2));
});

it('takes nothing from words that are for another ask, and leaves those from before this version to the word rules', () => {
  const { answers, asked, file } = reader();
  const card = file('ask-1');
  const early = new Date(answers.from - 1000).toISOString();
  expect(how(answers, card, wrote('1. Done.', { isElsewhere: true }), wrote('1. Done.', { isElsewhere: true, at: early }))).toEqual(['read', 'rules']);
  // Any words of a person end a failed run.
  const failed = file('ask-2', { kind: 'failed_run', items: [] });
  expect(how(answers, failed, wrote('Try it again.', { isElsewhere: true }), wrote('1. Done.', { isElsewhere: true, to: card }))).toEqual(['rules', 'read']);
  expect(asked).toEqual([]);
});

it('takes no answer for the ask before when no plan can read, and leaves a run that failed after it to the word rules', () => {
  const { answers, file } = reader({ canRead: () => false });
  const card = file('ask-1');
  expect(how(answers, card, wrote('Yes', { isForAnother: true }), wrote('Yes'))).toEqual(['read', 'rules']);
  expect(how(answers, file('ask-2', { kind: 'failed_run', items: [] }), wrote('Yes', { isForAnother: true, to: card }))).toEqual(['rules']);
});

it('keeps an ask put off when the words begin with a move and the plan finds none in them', async () => {
  const { answers, says, file } = reader();
  for (const [i, words, isPutOff] of [[1, 'Move all of it to Tuesday next week.', true], [2, 'Tell Dana Reyes about Tuesday.', false]] as const) {
    const card = file(`ask-${i}`, { threadId: `thread-${i}` });
    answers.look(card, [wrote(words)]);
    says({});
    await soon(() => expect(answers.readingOf(card)).toBeUndefined());
    expect(answers.isPutOff(card)).toBe(isPutOff);
  }
});

it('keeps an ask put off by words that may move something of it, and takes no answer from them', () => {
  const { answers, asked, file } = reader();
  const card = file('ask-1');
  const text = '1. yes\n2. Move to Tuesday next week.';
  expect(answers.look(card, [wrote(text, { isElsewhere: true })])).toMatchObject({ answered: null, closed: null, keepsOpen: false });
  expect(answers.isPutOff(card)).toBe(false);
  const words = wrote(text, { isElsewhere: true, isMaybe: true });
  for (let i = 0; i < 2; i += 1) expect(answers.look(card, [words])).toMatchObject({ answered: null, closed: null, keepsOpen: true, words: new Map([[words.messageId, 'read']]) });
  expect(answers.isPutOff(card)).toBe(true);
  expect(asked).toEqual([]);
});

it('keeps an ask put off once something of it was moved, until the words turn out never to have got to the agent', async () => {
  const { answers, says, file, now, press } = reader();
  const card = file('ask-1');
  const isPutOff = () => answers.isPutOff(card);
  expect(isPutOff()).toBe(false);
  const words = wrote('Move the first to Tuesday next week, please.');
  answers.look(card, [words]);
  // Also while a plan reads it.
  expect(isPutOff()).toBe(true);
  says({}, { moved: { 1: { words: 'Move the first to Tuesday next week', day: TUESDAY } } });
  await soon(() => expect(now(card).items[0].needed?.saidBy).toBe('person'));
  answers.undoMove(now(card), 0);
  expect([isPutOff(), now(card).items[0].needed?.saidBy, answers.look(card, [words]).keepsOpen]).toEqual([true, undefined, true]);
  press(now(card), 1, soonAfter(), 'done');
  expect(isPutOff()).toBe(true);
  answers.gone(card.threadId!, words.messageId);
  expect(isPutOff()).toBe(false);
});

it('keeps an ask put off that a button gave a day, and finds the day in the words of another computer', () => {
  const day = dayIn(364); // Near the end of the year the picker offers, even in January.
  const [pressed, linked] = [reader(), reader()];
  const [card, copy] = [pressed.file('ask-1'), linked.file('ask-1')];
  const isPutOff = () => pressed.answers.isPutOff(card);
  const words = wrote(`1. ${putOffWords(day)}\n2. Default: I keep it.`);
  pressed.store.recordDispatchedReply(card.threadId!, card.id, 'hash', words.at, words.messageId, card.askMessageId);
  pressed.press(card, 2, words.at, 'I keep it.');
  pressed.answers.notePress(card, words.messageId, words.text, words.at, [0, 1], new Map([[0, day]]));
  expect(isPutOff()).toBe(true);
  // T3 shows the message a moment later, and it says what was pressed.
  const needed = { day, at: null, is: 'from', quote: '', messageId: null, saidBy: 'person' };
  for (const [{ answers, asked }, ask] of [[pressed, card], [linked, copy]] as const) {
    expect(answers.look(ask, [words])).toMatchObject({ keepsOpen: true, closed: null, answered: { moved: { 0: needed } }, words: new Map([[words.messageId, 'read']]) });
    expect(asked).toHaveLength(0);
  }
  expect(linked.now(copy).items[0].needed).toEqual(needed);
  // It is no words of theirs, which would refuse a press from before it, also after a start.
  const later = new AnswerReader({ store: pressed.store, canRead: () => true, read: async () => null, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
  open.push(later);
  for (const answers of [pressed.answers, later]) expect(answers.writtenSince(card, Date.parse(words.at) - 60_000, false)).toBeNull();
  pressed.answers.undoMove(pressed.now(card), 0);
  expect([isPutOff(), pressed.answers.look(card, [words]).answered?.moved]).toEqual([true, undefined]);
});

it('has words read anew in which an earlier question to the plan found nothing, and keeps what it settled', async () => {
  const { answers, asked, says, file, folded, store } = reader();
  const card = file('ask-1');
  const words = [wrote('Accept A, B and C.'), wrote('Not now for the rest, I will come back to it.')];
  answers.look(card, words);
  says({ 1: 'Accept A, B and C.' });
  await soon(() => expect(asked).toHaveLength(2));
  says({});
  await soon(() => expect(answers.hasRead(card, words[1].messageId)).toBe(true));
  store.db.exec('UPDATE answer_readings SET question = 1');
  answers.close();

  const reads = plan();
  const later = new AnswerReader({ store, canRead: () => true, read: reads.readAnswer, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
  open.push(later);
  later.look(card, words);
  expect(reads.asked.map(({ question }) => question.words)).toEqual([words[1].text]);
  reads.says({}, { moved: { 2: { words: 'Not now for the rest', day: '' } } });
  await soon(() => expect([later.isPutOff(card, itemsOf(card)[1].mark), later.isPutOff(card, itemsOf(card)[0].mark)]).toEqual([true, false]));
  expect(folded(card)).toEqual(['Accept A, B and C.']);
});

it('keeps an ask put off when this stops while a plan reads the words of its card, and has them read once more', async () => {
  const { answers, asked, file, store, now } = reader();
  const card = file('ask-1');
  const [words, other] = [wrote('Move all of it to Tuesday next week.'), wrote('Move it to Friday.')];
  const begin = ({ messageId, text, at }: PersonsWords) => answers.begin(card, text, at, { closes: true, close: () => {} }).sent(messageId, at);
  begin(words);
  begin(other);
  expect(asked).toHaveLength(1);
  answers.close();

  const reads = plan();
  const later = new AnswerReader({ store, canRead: () => true, read: reads.readAnswer, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
  open.push(later);
  expect(later.isPutOff(card)).toBe(true);
  // The last words say meanwhile why the card is still there.
  expect(later.keptBy(card)).toEqual({ messageId: other.messageId, quote: other.text });
  // Nobody has read them, so a second try of the page has them read, and so has a reader of T3 that finds them.
  expect(later.hasRead(card, words.messageId)).toBe(false);
  expect(later.readFor('thread-1', 'ask-1').map(({ messageId }) => messageId)).toEqual([words.messageId, other.messageId]);
  expect(later.look(card, [words])).toMatchObject({ keepsOpen: true, closed: null });
  const move = { words: 'Move all of it to Tuesday next week', day: TUESDAY };
  reads.says({}, { moved: { 1: move, 2: move } });
  await soon(() => expect(now(card).items.map(({ needed }) => needed?.day === TUESDAY && needed.saidBy === 'person')).toEqual([true, true, false]));
  expect([later.isPutOff(card), later.hasRead(card, words.messageId)]).toEqual([true, true]);
  // The agent never got either of them.
  for (const { messageId } of [words, other]) later.gone('thread-1', messageId);
  expect(later.isPutOff(card)).toBe(false);
});

it('takes back what a button answered when words by themselves move it, and for nothing else', async () => {
  const { answers, asked, says, file, now, folded, press } = reader();
  const card = file('ask-1');
  for (const number of [1, 2]) press(now(card), number, soonAfter(), `button ${number}`);
  answers.look(card, [wrote('Move the first one to Tuesday after all.')]);
  expect(asked[0].question.items.map(({ number, settledBy }) => [number, settledBy])).toEqual([[1, 'button 1'], [2, 'button 2'], [3, null]]);
  says({}, { again: [2], moved: { 1: { words: 'Move the first one to Tuesday after all', day: TUESDAY } } });
  await soon(() => expect(now(card).items.map(({ needed }) => needed?.day)).toEqual([TUESDAY, undefined, undefined]));
  expect(folded(card)).toEqual(['button 2']);
  // Any other words are not asked about it.
  answers.look(card, [wrote('What does the second one cost?')]);
  expect(asked[1].question.items.map(({ number }) => number)).toEqual([1, 3]);
});

it.each([
  ['closes it when they move nothing', true, {}, ['done', '0 1 2', undefined, false]],
  ['opens what they move', true, { moved: { 1: { words: 'Move the first one to Tuesday after all', day: TUESDAY } } }, ['open', '1 2', TUESDAY, false]],
  ['says why it is open when no plan can read any more', false, {}, ['open', '0 1 2', undefined, true]],
])('has words beside the last buttons of a card read once more when this stopped meanwhile, and %s', async (_name, canRead, says, expected) => {
  const { answers, store, file, now, press } = reader();
  const card = file('ask-1');
  press(now(card), 1, soonAfter(), 'I did it.');
  const words = wrote('2. Done.\n3. Done.\n\nMove the first one to Tuesday after all.', { isForIt: true });
  const onTheirWay = answers.begin(now(card), words.text, words.at, { closes: false, close: () => {} }, { toRead: [], mayMove: true, pressed: { 1: 'I did it.', 2: 'I did it.' } });
  for (const number of [2, 3]) press(now(card), number, words.at, 'I did it.');
  onTheirWay.sent(words.messageId, soonAfter());
  answers.close();

  const reads = plan();
  const later = new AnswerReader({ store, canRead: () => canRead, read: reads.readAnswer, isBusy: () => false, asksBack: isQuestion, answered: () => {}, changed: () => {} });
  open.push(later);
  expect(later.keptBy(now(card))).toEqual({ messageId: words.messageId, quote: 'Move the first one to Tuesday after all.' });
  later.look(now(card), [words]);
  if (canRead) reads.says({ 2: '2. Done.', 3: '3. Done.' }, says);
  const answered = () => Object.keys((now(card).metadata.answeredDecisions as StoredAnsweredDecisionsState).items).join(' ');
  await soon(() => expect([now(card).status, answered(), now(card).items[0].needed?.day, !!later.keptBy(now(card))]).toEqual(expected));
  expect(reads.asked).toHaveLength(canRead ? 1 : 0);
});

it('holds nothing for words beside a button once the person has opened the card again that the button closed', async () => {
  const { answers, asked, store, file, now } = reader({ waitMs: 5 });
  const card = file('ask-1', { items: THREE.slice(0, 1) });
  const words = wrote('Done.\n\nMove the standup to Friday too.');
  answers.begin(card, words.text, words.at, { closes: true, close: (_messageId, at) => store.updateCardStatus(card.id, 'done', { resolutionNote: 'Done.', resolvedAt: at }) },
    { toRead: [], mayMove: true, pressed: { 0: 'Done.' } }).sent(words.messageId, words.at);
  // The plan takes too long, so the card goes by its button, with Undo. Then no answer comes.
  await soon(() => expect(now(card).metadata.closedByWords).toMatchObject({ said: words.messageId }));
  const closed = now(card);
  store.updateCardStatus(card.id, 'open');
  store.updateCardMetadata(card.id, {});
  answers.takenBack(closed);
  asked[0].answer(null);
  await pause();
  expect([now(card).status, answers.keptBy(now(card)), answers.isPutOff(card)]).toEqual(['open', undefined, false]);
});

it('leaves the item of a "Not now" put off when the person says that the line below it moves nothing', async () => {
  const { answers, says, file, now } = reader();
  const card = file('ask-1');
  const words = wrote('1. Not now. Do not act on this yet.\n2. Move it to Friday.');
  answers.look(card, [words]);
  says({});
  await soon(() => expect(answers.keptBy(now(card))).toEqual({ messageId: words.messageId, quote: 'Move it to Friday.' }));
  const isPutOff = () => itemsOf(card).map(({ mark }) => answers.isPutOff(card, mark));
  expect(isPutOff()).toEqual([true, true, false]);
  expect(answers.movedNothing(now(card), words.messageId)).toBe(true);
  expect(isPutOff()).toEqual([true, false, false]);
});

it('opens a card that its button had closed when the plan finds late that the words move it, and leaves the answer of the button', async () => {
  const { answers, says, store, file, now, press, folded } = reader({ waitMs: 5 });
  const card = file('ask-1', { items: THREE.slice(0, 1) });
  const words = wrote('Done.\n\nMove the review to Friday.');
  press(card, 1, words.at, 'Done.');
  answers.begin(now(card), words.text, words.at, { closes: true, close: (_messageId, at) => store.updateCardStatus(card.id, 'done', { resolutionNote: 'Done.', resolvedAt: at }) },
    { toRead: [], mayMove: true, pressed: { 0: 'Done.' } }).sent(words.messageId, words.at);
  await soon(() => expect(now(card).status).toBe('done'));
  says({}, { moved: { 1: { words: 'Move the review to Friday', day: TUESDAY } } });
  await soon(() => expect(now(card).status).toBe('open'));
  expect([folded(card), answers.keptBy(now(card))?.quote]).toEqual([['Done.'], 'Move the review to Friday']);
  expect(answers.movedNothing(now(card), words.messageId)).toBe(true);
  expect([now(card).status, folded(card)]).toEqual(['done', ['Done.']]);
});

it('counts a press that waited for a connection from when the person pressed, for later words that move its item', async () => {
  const { answers, asked, says, store, file, now, folded, press } = reader();
  const card = file('ask-1');
  const [pressedAt, words, arrivedAt] = [soonAfter(), wrote('Move the first one to Tuesday after all.'), soonAfter()];
  press(now(card), 1, arrivedAt, 'button 1');
  const { answeredDecisions: answered } = now(card).metadata as { answeredDecisions: StoredAnsweredDecisionsState };
  store.updateCardMetadata(card.id, { answeredDecisions: { ...answered, revisions: { 0: pressedAt } } });
  answers.look(card, [words]);
  expect(asked[0].question.items[0]).toMatchObject({ number: 1, settledBy: 'button 1' });
  says({}, { moved: { 1: { words: 'Move the first one to Tuesday after all', day: TUESDAY } } });
  await soon(() => expect(now(card).items[0].needed?.day).toBe(TUESDAY));
  expect(folded(card)).toEqual([]);
});

it('keeps an ask put off when no plan can tell what was moved, or to which day, and says nothing for words that move nothing', () => {
  for (const [text, isPutOff] of [['Move it all to Tuesday next week.', true], ['1. Move to Tuesday next week.', true], ['Move the folder to the archive.', false], ['later', false]] as const) {
    const { answers, file } = reader({ canRead: () => false });
    const card = file('ask-1');
    expect([text, answers.look(card, [wrote(text)]).keepsOpen, answers.isPutOff(card)]).toEqual([text, isPutOff, isPutOff]);
    // The same for words that go out from the card.
    const other = file('ask-2', { threadId: 'thread-2' });
    answers.begin(other, text, soonAfter(), { closes: false, close: () => {} }).sent(`sent-${++count}`, soonAfter());
    expect([text, answers.isPutOff(other)]).toEqual([text, isPutOff]);
  }
  // Without a list a failed run asks for nothing that could go to another day.
  const { answers, file } = reader({ canRead: () => false });
  const [card, failed] = [file('ask-1'), askCard({ askMessageId: 'ask-2', kind: 'failed_run', items: [] })];
  answers.look(card, [wrote('Move it all to Tuesday next week.', { after: failed })]);
  expect(answers.isPutOff(card)).toBe(true);
});

it('keeps the colour and the new day from a reply that also gives access', async () => {
  const { answers, asked, file, folded, now, says } = reader();
  const card = file('mixed', { items: [item('Which colour?'), item('What is the password?'), item('When can we print?')] });
  const move = 'Move the print to Tuesday';
  answers.look(card, [wrote('Green, and the password is cedar-blue. ' + move + '.')]);
  expect(asked[0].question.words).not.toContain('cedar');
  says({ 1: 'Green' }, { moved: { 3: { words: move, day: TUESDAY } } });
  await soon(() => expect(folded(card)).toEqual(['Green']));
  expect(now(card).items[2].needed?.day).toBe(TUESDAY);
});
