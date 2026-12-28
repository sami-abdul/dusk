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

it('leaves a question for a password to its own rules', { timeout: 60_000 }, async () => {
  // A plan never cuts one of these, so only what the agent wrote can differ.
  const d = await shop('a paired machine', false, { ...LIST, text: LIST.text.replace(LINE, `Send me the password of the shop, and ${FRAME}.`) });
  const now = await d.card();
  const seen = { ...now, items: [{ ...now.items[0], context: 'Other words.' }, ...now.items.slice(1)] };
  expect(await d.decideOn(seen, { index: 0, ...TYPED })).toMatch(/^409: /);
  expect(await d.decideOn(now, { index: 0, ...TYPED })).toBe('sent');
  expect(d.sent()).toHaveLength(1);
});
