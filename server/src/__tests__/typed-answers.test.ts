import { askTextHash } from '@dusk/shared/decisions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaidReading } from '../asks/laid.js';
import { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import type { InboxCard } from '../types.js';
import { plan as answerPlan } from './fixtures/answers.js';
import { ASKS, shop, type Where } from './fixtures/ask-shop.js';
import { item, type At } from './fixtures/asks.js';
import { cleanUp, said, type Said } from './fixtures/linked-machine.js';

/** What the person typed or put off, after a plan has cut the same message of the agent into other questions. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));
afterEach(cleanUp);

const [EPIC, FRAME, DOOR] = ['A date for the epic', 'a date for the frame', 'a colour for the door'];
const LINE = `${EPIC}, ${FRAME}, and ${DOOR}.`;
const DAY = 'Which day suits Nora?';
const LIST: Said = { ...ASKS, text: `The board is up to date.\n\nNEEDS YOU\nNeeds operator:\n1. ${LINE}\n2. ${DAY}\nDefault: wait` };
/** Something later in the thread, which has the plan read the ask again. */
const LATER = [{ ...said('told', 'user', 'The printer is back.', 8), createdBy: 'agent', senderThreadId: 'the-other-one' }, said('noted', 'assistant', 'Good to know.', 9)];

type Cut = (say: At) => ReturnType<typeof item>[];
const part = (words: string, ask: string, guesses: number[] = []) => (say: At) => item(say(EPIC), { ...(words && { part: words }), guesses, ask, words: true });
const nora = (say: At) => item(say(DAY), { guesses: [2], ask: 'Which day suits Nora best?', about: 'She prints it.', words: true });
const cut = (...parts: ReturnType<typeof part>[]): Cut => (say) => [...parts.map((one) => one(say)), nora(say)];
const WHOLE = cut(part('', 'Which dates and which colour?', [1]));
const PARTS = cut(part(EPIC, 'Which date gets the epic?', [1]), part(FRAME, 'Which date gets the frame?'), part(DOOR, 'Which colour gets the door?'));
const JOINED = cut(part('', 'Which dates and which colour?', [1, 3, 4]));
const TWO = cut(part(`${EPIC}, ${FRAME}`, 'Which dates get the epic and the frame?', [1, 3]), part(DOOR, 'Which colour gets the door?', [4]));
const STEPS: Cut = (say) => PARTS(say).map((one) => ({ ...one, kind: 'do' }));

const TYPED = { choice: 'override', overrideText: 'Take the first one.' };
const PUT_OFF = { choice: 'hold', until: null };
const placeOf = ({ items }: InboxCard, words: string) => items.findIndex(({ ask }) => ask.includes(words));
const quotes = ({ items, metadata }: InboxCard, of: 'items' | 'held') =>
  Object.keys((metadata.answeredDecisions as Record<string, object> | undefined)?.[of] ?? {}).map((index) => items[Number(index)].reading!.quote);

/** A card whose page shows the first reading, while Dusk has the second. */
async function readTwice(where: Where, first: Cut, then: Cut, list = LIST, answers?: ReturnType<typeof answerPlan>) {
  const d = await shop(where, true, list, answers?.readAnswer);
  const laid = () => (d.inbox.store.getCardById(shown.id)!.metadata.askReading as LaidReading | undefined);
  d.says(first);
  await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
  const shown = await d.card();
  const before = laid();
  await d.writes(...LATER);
  expect(d.asked).toHaveLength(2);
  d.says(then);
  await vi.waitFor(() => expect(laid()?.id).not.toBe(before!.id));
  const { metadata } = d.inbox.store.getCardById(shown.id)!;
  return {
    ...d, shown, before, metadata,
    /** The card as it was before a press. */
    resets: (more: object = {}) => {
      d.inbox.store.updateCardMetadata(shown.id, { ...metadata, ...more });
      d.inbox.store.updateCardStatus(shown.id, 'open');
    },
  };
}
const lastSent = (d: { sent: () => string[] }) => d.sent().at(-1)!.replace(/^\[Re: [^\n]+\]\n\n/, '');

const CUTS: [name: string, first: Cut, then: Cut, answered: string, line: string, settled: string[]][] = [
  ['joined the parts', PARTS, JOINED, 'epic', `1, “${EPIC}”: `, []],
  ['split the question', WHOLE, PARTS, 'dates', `1, “${LINE}”: `, [EPIC, DOOR, FRAME]],
  ['has the question at another place', PARTS, TWO, 'door', `1, “${DOOR}”: `, [DOOR]],
  ['calls it something to do', PARTS, STEPS, 'epic', `1, “${EPIC}”: `, [EPIC]],
];

describe.each(['a paired machine', 'this computer'] as const)('an answer to a card of %s', { timeout: 60_000 }, (where) => {
  it.each(CUTS)('goes out when the plan %s meanwhile, typed or put off', async (_, first, then, answered, line, settled) => {
    const d = await readTwice(where, first, then);
    const index = placeOf(d.shown, answered);
    expect(await d.decideOn(d.shown, { index, ...TYPED })).toBe('sent');
    expect(lastSent(d)).toBe(`${line}Answer: Take the first one.`);
    const typed = await d.card();
    expect([typed.status, quotes(typed, 'items').sort()]).toEqual(['open', [...settled].sort()]);

    d.resets();
    expect(await d.decideOn(d.shown, { index, ...PUT_OFF })).toBe('sent');
    expect(lastSent(d)).toBe(`${line}Not now. Do not act on this yet.`);
    const held = await d.card();
    expect([held.status, quotes(held, 'items'), quotes(held, 'held').sort()]).toEqual(['open', [], [...settled].sort()]);
    expect(d.sent()).toHaveLength(2);
  });

  it('goes out when the plan reads the card while it is on its way, and settles what the card asks then', async () => {
    const d = await readTwice(where, WHOLE, PARTS);
    d.resets({ askReading: d.before });
    const record = Store.prototype.recordDispatchedReply;
    const spy = vi.spyOn(Store.prototype, 'recordDispatchedReply').mockImplementation(function (this: Store, ...args) {
      d.resets();
      return record.apply(this, args);
    });
    expect(await d.decideOn(d.shown, { index: 0, ...TYPED })).toBe('sent');
    expect(spy).toHaveBeenCalledOnce();
    expect(lastSent(d)).toBe('1. Answer: Take the first one.');
    expect(quotes(await d.card(), 'items').sort()).toEqual([EPIC, DOOR, FRAME].sort());
  });

  it('is refused for a button, for words that the agent never wrote, and once the agent changed its text', async () => {
    const d = await readTwice(where, PARTS, JOINED);
    const index = placeOf(d.shown, 'frame');
    for (const press of [{ choice: 'default', expectedDefaultAction: 'wait' }, { choice: 'approve', expectedDefaultAction: '' }, { choice: 'done' }, { choice: 'offered', offered: 'default' }]) {
      expect(await d.decideOn(d.shown, { index, ...press })).toMatch(/^409: /);
    }
    for (const given of [TYPED, PUT_OFF]) {
      expect(await d.decideOn(d.shown, { index, ...given, expectedQuote: 'a date for the roof' })).toMatch(/^409: /);
      // An older page has only the words of the plan.
      expect(await d.decideOn(d.shown, { index, ...given, expectedQuote: undefined })).toMatch(/^409: /);
    }
    const now = new Date().toISOString();
    d.holds({ ...LIST, text: LIST.text.replace(FRAME, 'a date for the window'), createdAt: now, updatedAt: now });
    for (const given of [TYPED, PUT_OFF]) expect(await d.decideOn(d.shown, { index, ...given })).toMatch(/^409: /);
    expect(d.sent()).toEqual([]);
  });
});

it('sends all of a press at once, and has the plan tell whether the parts answer the joined question', { timeout: 60_000 }, async () => {
  const answers = answerPlan();
  const d = await readTwice('a paired machine', PARTS, JOINED, LIST, answers);
  const to = (words: string, given: object) => ({ index: placeOf(d.shown, words), ...given });
  const press = () => d.decideOn(d.shown, to('epic', { choice: 'override', overrideText: 'Friday.' }), to('frame', { choice: 'override', overrideText: 'Monday.' }),
    to('door', { choice: 'override', overrideText: 'Red.' }), to('Nora', PUT_OFF));
  expect(await press()).toBe('sent');
  expect(lastSent(d).split('\n')).toEqual([`1, “${EPIC}”: Answer: Friday.`, `1, “${FRAME}”: Answer: Monday.`, `1, “${DOOR}”: Answer: Red.`, '2. Not now. Do not act on this yet.']);
  expect(answers.asked).toHaveLength(1);
  expect(quotes(await d.card(), 'items')).toEqual([]);
  answers.says({ 1: 'Friday.' });
  await vi.waitFor(async () => expect(quotes(await d.card(), 'items')).toEqual([LINE]));
  expect(quotes(await d.card(), 'held')).toEqual([DAY]);
});

it('names the words that the person saw when another question has the same wording by then', { timeout: 60_000 }, async () => {
  const [first, then] = ['', FRAME].map((words) => cut(part(words, 'Which date?', [1])));
  const d = await readTwice('a paired machine', first, then);
  const now = await d.card();
  expect([d.shown, now].map(({ items: [one] }) => [one.ask, one.reading!.quote])).toEqual([['Which date?', LINE], ['Which date?', FRAME]]);
  // The words around them are the same too, as when the agent wrote none.
  const seen = { ...d.shown, items: [{ ...d.shown.items[0], context: now.items[0].context }, ...d.shown.items.slice(1)] };
  expect(await d.decideOn(seen, { index: 0, ...TYPED })).toBe('sent');
  expect(lastSent(d)).toBe(`1, “${LINE}”: Answer: Take the first one.`);
  expect(quotes(await d.card(), 'items')).toEqual([FRAME]);
});

it('lets a line of the note with the number of a question count more than what was typed on it', { timeout: 60_000 }, async () => {
  const d = await readTwice('a paired machine', WHOLE, cut(part(FRAME, 'Which date gets the frame?', [1])));
  const { ask, context, reading } = d.shown.items[0];
  expect(await d.send(d.shown, 'decide', {
    expectedTextHash: askTextHash(d.shown), note: '1. Monday',
    decisions: [{ index: 0, ...TYPED, expectedAsk: ask, expectedContext: context ?? '', expectedQuote: reading!.quote, expectedPriorAnsweredAt: null }],
  })).toBe('sent');
  expect(lastSent(d)).toBe('1. Monday');
  expect(quotes(await d.card(), 'items')).toEqual([FRAME]);
});

/** The hall and the barn, which the agent asks about in the same words. */
const SAME = 'Which day and which colour?';
type Halves = [name: string, list: string, line: string, starts: string[]];
const TWICE: Halves[] = [
  ['their numbers', `The hall:\n1. ${SAME}\nThe barn:\n2. ${SAME}`, `2, “${SAME}”: `, ['1. Which', '2. Which']],
  ['their order', `1. The hall is next. ${SAME}\n2. The barn is later. ${SAME}`, `On “${SAME}” (2): `, ['The hall is', 'The barn is']],
];
describe.each(['a paired machine', 'this computer'] as const)('words that the message holds twice, on a card of %s', { timeout: 60_000 }, (where) => {
  const needs = (list: string): Said => ({ ...ASKS, text: `NEEDS YOU\nNeeds operator:\n${list}\nDefault: wait` });
  /** The question of each place, as one or in these parts. */
  const asking = (starts: string[], parts = ['']): Cut => (say) => starts.flatMap((start, at) => {
    const line = say(start).map((one) => (start.includes('Which') ? one : one + 1));
    return parts.map((words) => item(line, { part: words, guesses: [at + 1], ask: `${words || 'Both'} for the ${at ? 'barn' : 'hall'}?`, words: true }));
  });

  it.each(TWICE)('get their answer at the place that the person saw, by %s', async (_, list, line, starts) => {
    const d = await readTwice(where, asking(starts), asking(starts, ['Which day', 'which colour']), needs(list));
    const barn = { index: placeOf(d.shown, 'barn') };
    const settled = (card: InboxCard, of: 'items' | 'held') => Object.keys((card.metadata.answeredDecisions as Record<string, object>)[of]).map((index) => card.items[Number(index)].ask).sort();
    // Neither a page that says nothing of the place nor one that cannot tell it has it sent.
    for (const expectedPlace of [undefined, 0]) expect(await d.decideOn(d.shown, { ...barn, ...TYPED, expectedPlace })).toMatch(/^409: /);
    expect(await d.decideOn(d.shown, { ...barn, ...TYPED })).toBe('sent');
    expect(lastSent(d)).toBe(`${line}Answer: Take the first one.`);
    expect(settled(await d.card(), 'items')).toEqual(['Which day for the barn?', 'which colour for the barn?']);
    d.resets();
    expect(await d.decideOn(d.shown, { ...barn, ...PUT_OFF })).toBe('sent');
    expect(settled(await d.card(), 'held')).toEqual(['Which day for the barn?', 'which colour for the barn?']);
    expect(d.sent()).toHaveLength(2);
  });

  const COLOUR = 'Which colour?';
  const THREE = needs(`1. Pick a name, and pick a day.\n2. The hall is next. ${COLOUR} The barn is later. ${COLOUR} The shed is last. ${COLOUR}`);
  const colour = (say: At, of: string, guess: number, ask = 'Which colour for the') => item(say(`The ${of} is`).map((one) => one + 1), { guesses: [guess], ask: `${ask} ${of}?`, words: true });
  const name = (say: At, words: string, guesses: number[]) => item(say('Pick a name'), { part: words, guesses, ask: words || 'Pick a name and a day.', words: true });

  it('get it also when a question before them went, and the next one has their place in the list', async () => {
    const d = await readTwice(where, (say) => [name(say, 'Pick a name', [1]), name(say, 'pick a day', []), ...['hall', 'barn', 'shed'].map((of) => colour(say, of, 2))],
      (say) => [name(say, '', [1, 3]), ...['hall', 'barn', 'shed'].map((of, at) => ({ ...colour(say, of, [2, 4, 5][at], 'Pick a colour for the'), kind: 'do' as const }))], THREE);
    expect(await d.decideOn(d.shown, { index: placeOf(d.shown, 'barn'), ...TYPED })).toBe('sent');
    expect(lastSent(d)).toBe(`On “${COLOUR}” (2): Answer: Take the first one.`);
    const { items, metadata } = await d.card();
    expect(Object.keys((metadata.answeredDecisions as { items: object }).items).map((index) => items[Number(index)].ask)).toEqual(['Pick a colour for the barn?']);
  });

  it('get none while the plan had left out one of them, since nobody can tell which it was', async () => {
    const d = await readTwice(where, (say) => [name(say, '', [1]), colour(say, 'hall', 2), colour(say, 'shed', 2)],
      (say) => [name(say, '', [1]), colour(say, 'hall', 2, 'Pick a colour for the'), colour(say, 'barn', 0), colour(say, 'shed', 3, 'Pick a colour for the')].map((one) => ({ ...one, guesses: one.guesses.filter(Boolean) })), THREE);
    const { items }: InboxCard = d.shown;
    expect(items.map(({ reading }) => reading?.place)).toEqual([undefined, 0, 0]);
    for (const given of [TYPED, PUT_OFF]) expect(await d.decideOn(d.shown, { index: placeOf(d.shown, 'shed'), ...given })).toMatch(/^409: /);
    expect(d.sent()).toEqual([]);
  });
});

it('sends words that nobody can place only while the card has the very reading that the person saw', { timeout: 60_000 }, async () => {
  const COLOUR = 'Which colour?';
  const list: Said = { ...ASKS, text: `NEEDS YOU\nNeeds operator:\n1. ${['hall', 'barn', 'shed', 'roof'].map((of) => `The ${of} is next. ${COLOUR}`).join(' ')}\nDefault: wait` };
  const asks = (...of: string[]): Cut => (say) => of.map((one, at) => item(say(`The ${one} is`).map((line) => line + 1), { guesses: at ? [] : [1], ask: COLOUR, words: true }));
  const d = await readTwice('a paired machine', asks('hall', 'shed'), asks('hall', 'barn', 'shed'), list);
  const [then, now]: InboxCard[] = [d.shown, await d.card()];
  // The plan words them all the same, and the page shows the same beside each.
  const seen = { ...then, items: then.items.map((one, index) => ({ ...one, context: now.items[index].context })) };
  expect([seen, now].map(({ items }) => items.map(({ ask, reading }) => [ask, reading?.place]))).toEqual([[[COLOUR, 0], [COLOUR, 0]], [[COLOUR, 0], [COLOUR, 0], [COLOUR, 0]]]);
  expect(await d.decideOn(seen, { index: 1, ...TYPED })).toMatch(/^409: /);
  expect(await d.decideOn(now, { index: 1, ...TYPED })).toBe('sent');
  expect(d.sent()).toHaveLength(1);
});

it.each(['a paired machine', 'this computer'] as const)('is refused for a part on %s once the agent changed its text, also where that still has the words', { timeout: 60_000 }, async (where) => {
  const d = await readTwice(where, PARTS, JOINED);
  const now = new Date().toISOString();
  d.holds({ ...LIST, text: `Nora chose for me: ${LINE}\n\nNEEDS YOU\nNeeds operator:\n1. ${DAY}\nDefault: wait`, createdAt: now, updatedAt: now });
  for (const words of ['epic', 'frame']) expect(await d.decideOn(d.shown, { index: placeOf(d.shown, words), ...TYPED })).toMatch(/^409: /);
  expect(d.sent()).toEqual([]);
});

it('leaves a question for a password to its own rules', { timeout: 60_000 }, async () => {
  // A plan never cuts one of these, so only what the agent wrote can differ.
  const d = await shop('a paired machine', false, { ...LIST, text: LIST.text.replace(LINE, `Send me the password of the shop, and ${FRAME}.`) });
  const now = await d.card();
  const seen = { ...now, items: [{ ...now.items[0], context: 'Other words.' }, ...now.items.slice(1)] };
  expect(await d.decideOn(seen, { index: 0, ...TYPED })).toMatch(/^409: /);
  expect(await d.decideOn(now, { index: 0, ...TYPED })).toBe('sent');
  expect(d.sent()).toHaveLength(1);
});
