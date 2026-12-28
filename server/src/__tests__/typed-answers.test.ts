import { randomUUID } from 'node:crypto';
import { askTextHash } from '@dusk/shared/decisions';
import { rowsOfCard } from '@dusk/shared/when-needed';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaidReading } from '../asks/laid.js';
import { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import type { InboxCard } from '../types.js';
import { plan as answerPlan } from './fixtures/answers.js';
import { ASKS, shop, type Where } from './fixtures/ask-shop.js';
import { item, when, type At } from './fixtures/asks.js';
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
  await vi.waitFor(() => expect(d.asked).toHaveLength(1));
  d.says(first);
  await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
  const shown = await d.card();
  const before = laid();
  await d.writes(...LATER);
  await vi.waitFor(() => expect(d.asked).toHaveLength(2), { timeout: 5000 });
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

  it('goes out once in all when T3 had it, nobody heard of that, and the plan reads the card before the second try', async () => {
    const d = await readTwice(where, WHOLE, PARTS);
    d.resets({ askReading: d.before });
    const clientRequestId = randomUUID();
    const press = (more: object = {}) => d.pressOn(d.shown, { clientRequestId, ...more }, { index: 0, ...TYPED });
    d.losesAnswers(true);
    expect(await press()).toMatch(/^50\d: /);
    expect(lastSent(d)).toBe('1. Answer: Take the first one.');
    // T3 has it in the thread. What comes through its own command is written as by an agent.
    const now = new Date().toISOString();
    d.holds({ ...said(d.t3?.state.commands.at(-1)!.messageId ?? 'sent-1', 'user', d.sent().at(-1)!, 0), createdBy: d.t3 ? 'user' : 'agent', createdAt: now, updatedAt: now });
    d.losesAnswers(false);
    d.resets();
    await vi.waitFor(async () => expect(await press({ confirmNotDelivered: true })).toBe('sent'), { timeout: 15_000, interval: 300 });
    expect(d.sent()).toHaveLength(1);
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

describe.each(['a paired machine', 'this computer'] as const)('a word of the agent that is a button, on a card of %s', { timeout: 60_000 }, (where) => {
  const FIX = 'Say "fix it" to have the repair built.';
  const REPAIR: Cut = (say) => [item(say(FIX), { guesses: [1], ask: 'Shall the agent build the repair?', answers: [{ says: 'fix it', effect: 'here' }] }), nora(say)];
  const PRESSED = { index: 0, choice: 'override', overrideText: 'fix it', quoted: true };
  const TYPED_BESIDE = { index: 1, ...TYPED };

  /** The page shows the words of the rules, and the plan reads the card after that. */
  async function readSince() {
    const d = await shop(where, true, { ...LIST, text: LIST.text.replace(LINE, FIX) });
    await vi.waitFor(() => expect(d.asked).toHaveLength(1));
    const shown: InboxCard = await d.card();
    expect(shown.items.map(({ ask, reading, words }) => [ask, reading, words?.map(({ says }) => says)])).toEqual([[FIX, undefined, ['fix it']], [DAY, undefined, undefined]]);
    const unread = d.inbox.store.getCardById(shown.id)!.metadata;
    d.says(REPAIR);
    await vi.waitFor(async () => expect((await d.card()).askReading).toBeDefined());
    const { metadata } = d.inbox.store.getCardById(shown.id)!;
    const has = (which: InboxCard['metadata']) => {
      d.inbox.store.updateCardMetadata(shown.id, { ...metadata, askReading: undefined, ...which });
      d.inbox.store.updateCardStatus(shown.id, 'open');
    };
    return { ...d, shown, unread: () => has(unread), read: () => has(metadata) };
  }

  it('is refused once the plan has read the card, alone and with a typed answer beside it, and that one goes out by itself', async () => {
    const d = await readSince();
    expect(await d.decideOn(d.shown, PRESSED)).toMatch(/^409: /);
    for (const both of [[PRESSED, TYPED_BESIDE], [TYPED_BESIDE, PRESSED]]) expect(await d.decideOn(d.shown, ...both)).toMatch(/^409: /);
    expect([d.sent(), quotes(await d.card(), 'items')]).toEqual([[], []]);

    expect(await d.decideOn(d.shown, TYPED_BESIDE)).toBe('sent');
    expect(lastSent(d)).toBe('2. Answer: Take the first one.');
    expect(quotes(await d.card(), 'items')).toEqual([DAY]);
    // The same word is an answer of one's own when somebody typed it.
    expect(await d.decideOn(d.shown, { ...PRESSED, quoted: undefined })).toBe('sent');
    expect(lastSent(d)).toMatch(/Answer: fix it$/);
  });

  it('is refused when the plan reads the card while it is on its way, and what was typed goes out', async () => {
    const d = await readSince();
    const press = (...answers: Record<string, unknown>[]) => {
      d.unread();
      const get = Store.prototype.getCardById;
      let isRead = false;
      const spy = vi.spyOn(Store.prototype, 'getCardById').mockImplementation(function (this: Store, id) {
        const found = get.call(this, id);
        if (!isRead && id === d.shown.id) {
          isRead = true;
          d.read();
        }
        return found;
      });
      return d.decideOn(d.shown, ...answers).finally(() => spy.mockRestore());
    };
    expect(await press(PRESSED)).toMatch(/^409: /);
    expect(await press(PRESSED, TYPED_BESIDE)).toMatch(/^409: /);
    expect(d.sent()).toEqual([]);
    expect(await press(TYPED_BESIDE)).toBe('sent');
    expect(d.sent()).toHaveLength(1);
  });

  it('goes out while no plan has read the card', async () => {
    const d = await readSince();
    d.unread();
    expect(await d.decideOn(d.shown, PRESSED, TYPED_BESIDE)).toBe('sent');
    expect(lastSent(d)).toBe('1. Answer: fix it\n2. Answer: Take the first one.');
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

describe.each(['a paired machine', 'this computer'] as const)('a question that did not change, on a card of %s', { timeout: 60_000 }, (where) => {
  const COLOUR = 'Which colour gets the door?';
  const door = (say: At, kind: 'ask' | 'do') => item(say(COLOUR), { kind, ask: kind === 'do' ? 'Pick a colour for the door.' : 'Which colour?', words: true });
  const once = (say: At) => [item(say('Needs operator').slice(0, 1), { guesses: [1], ask: 'Which day suits Nora best?', words: true })];
  const twice = (say: At) => ['day', 'hour'].map((of, at) => item(say('Which day and hour'), { guesses: at ? [] : [1], ask: `Which ${of}?`, words: true }));
  const ends = (ask: string) => `NEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;

  it.each<[string, string, Cut, string]>([
    ['the agent asks it in its report and once more at the end', `The hall is done.\n${DAY}\n${COLOUR}\n\n${ends(DAY)}`, once, 'Nora'],
    ['the agent quotes its words above', `> ${DAY}\n\nI do not know that. ${COLOUR}\n\n${ends(DAY)}`, once, 'Nora'],
    ['it shares its sentence with another one', `Done.\n${COLOUR}\n\n${ends('Which day and hour?')}`, twice, 'hour'],
  ])('gets its typed answer when the plan reads another one anew, where %s', async (_, text, asks, words) => {
    const d = await readTwice(where, (say) => [door(say, 'ask'), ...asks(say)], (say) => [door(say, 'do'), ...asks(say)], { ...ASKS, text });
    const [index, now] = [placeOf(d.shown, words), await d.card()];
    expect([d.shown, now].map(({ items }) => items[index].reading?.place)).toEqual([0, 0]);
    expect(await d.decideOn(d.shown, { index, ...TYPED })).toBe('sent');
    const { items, metadata } = await d.card();
    expect(Object.keys((metadata.answeredDecisions as { items: object }).items).map((at) => items[Number(at)].ask)).toEqual([d.shown.items[index].ask]);
  });
});

it('sends no typed answer to another question that has the wording of the one that the person saw', { timeout: 60_000 }, async () => {
  const COLOUR = 'Which colour?';
  const text = `NEEDS YOU\nNeeds operator:\n1. ${['hall', 'barn', 'shed'].map((of) => `The ${of} is next. ${COLOUR}`).join(' ')}\nDefault: wait`;
  const one = (say: At, of: string, ask: string, guesses: number[] = []) => item(say(`The ${of} is`).map((line) => line + 1), { guesses, ask, words: true });
  const d = await readTwice('a paired machine', (say) => [one(say, 'shed', COLOUR, [1])], (say) => [one(say, 'hall', COLOUR, [1]), one(say, 'shed', 'Pick a colour for the shed.')], { ...ASKS, text });
  const now: InboxCard = await d.card();
  const seen = { ...d.shown, items: [{ ...d.shown.items[0], context: now.items[0].context }] };
  expect([seen, now].map(({ items: [{ ask, reading }] }) => [ask, reading?.place])).toEqual([[COLOUR, 0], [COLOUR, 0]]);
  expect(await d.decideOn(seen, { index: 0, ...TYPED })).toMatch(/^409: /);
  expect(d.sent()).toEqual([]);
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

describe('on one row of a card with questions for two days, which the plan has cut another way since', { timeout: 60_000 }, () => {
  /** In three days, as the agent would write it. */
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'Asia/Karachi' }).format(Date.now() + 3 * 86_400_000);
  const COLOUR = `a colour for the door by ${weekday}`;
  const DATED: Said = { ...LIST, text: LIST.text.replace(DOOR, COLOUR) };
  const door: ReturnType<typeof part> = (say) => ({ ...part(COLOUR, 'Which colour gets the door?')(say), needed: when(say(EPIC), weekday.slice(0, 3)) });
  const THREE = cut(part(EPIC, 'Which date gets the epic?', [1]), part(FRAME, 'Which date gets the frame?'), door);
  const TWO_NOW = cut(part(`${EPIC}, ${FRAME}`, 'Which dates get the epic and the frame?', [1, 3]), door);
  const ONE_NOW = cut(part('', 'Which dates and which colour?', [1, 3, 4]));
  const rows = (card: InboxCard) => rowsOfCard(card, Date.now(), 'Asia/Karachi').map(({ part: shown }) => shown?.shows);
  const quoteAt = ({ items }: InboxCard, index: number) => items[index].reading!.quote;
  /** The row for the door, as its page sends it along. */
  const doorRow = (shown: InboxCard) => ({ questions: [3], questionsQuoted: [quoteAt(shown, 3)] });
  const typedFor = (shown: InboxCard, more: object = {}) => ({ index: placeOf(shown, 'door'), ...TYPED, ...more });

  it('goes to its own question at its new place, and leaves those for today with their numbers', async () => {
    const answers = answerPlan();
    const d = await readTwice('a paired machine', THREE, TWO_NOW, DATED, answers);
    expect([rows(d.shown), rows(await d.card())]).toEqual([[[0, 1, 2], [3]], [[0, 1], [2]]]);
    expect(await d.pressOn(d.shown, { ...doorRow(d.shown), note: '1. Friday\n2. Monday' }, typedFor(d.shown))).toBe('sent');
    expect(d.sent().at(-1)).toContain('Take the first one.');
    const card = await d.card();
    expect([card.status, quotes(card, 'items')]).toEqual(['open', [COLOUR]]);
    expect([rows(card), [0, 1].map((index) => card.items[index].reading!.number)]).toEqual([[undefined], [1, 2]]);
  });

  it('goes out and settles nothing when the plan joined it to one for today', async () => {
    const answers = answerPlan();
    const d = await readTwice('a paired machine', THREE, ONE_NOW, DATED, answers);
    expect(await d.pressOn(d.shown, doorRow(d.shown), typedFor(d.shown))).toBe('sent');
    expect(lastSent(d)).toBe(`1, “${COLOUR}”: Answer: Take the first one.`);
    expect(answers.asked).toEqual([]);
    const card = await d.card();
    expect([card.status, quotes(card, 'items')]).toEqual(['open', []]);
  });

  it.each<[string, Cut, string[]]>([['at another place', TWO_NOW, [COLOUR]], ['joined to one for today', ONE_NOW, []]])('is read as plain words for that question alone when it is %s', async (_, then, settled) => {
    const answers = answerPlan();
    const d = await readTwice('a paired machine', THREE, then, DATED, answers);
    const { id } = d.shown;
    expect(await d.send(d.shown, 'reply', { message: 'Take the first one.', expectedTextHash: askTextHash(d.shown), ...doorRow(d.shown) })).toBe('sent');
    expect(d.sent().at(-1)).toMatch(new RegExp(`Re: ${COLOUR}`));
    expect(answers.asked.map(({ question }) => question.items.length)).toEqual(settled.map(() => 1));
    if (settled.length > 0) answers.says({ [answers.asked[0].question.items[0].number]: 'Take the first one.' });
    await vi.waitFor(async () => expect(quotes(await d.card(), 'items')).toEqual(settled));
    expect(d.inbox.store.getCardById(id)!.status).toBe('open');
  });
});
