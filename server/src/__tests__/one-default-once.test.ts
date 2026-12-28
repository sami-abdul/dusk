import { itemPrefix } from '@dusk/shared/decisions';
import { beforeEach, describe, expect, it } from 'vitest';
import { allItems } from '../asks/laid.js';
import { lay, withReading } from '../asks/on-card.js';
import { outcomeOf } from '../asks/outcome.js';
import { askQuestion, type PlanAnswer } from '../asks/question.js';
import { readAnswer, type ReadAsk } from '../asks/reading.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { setPersonTimeZone } from '../person-time.js';
import { extractDecisionProgress, hashDecisionItem } from '../services/decisions.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { answerTo, conversation, item, type At } from './fixtures/asks.js';

/** One default below several questions: which of them it is for. All of it is made up. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));

type Item = PlanAnswer['items'][number];
const DATES = 'both dates stay as they are, and I review the page next.';
const BODY = `NEEDS YOU\nNeeds operator:\n1. New dates, if you want them changed, for the poster (target was 27 Dec) and for the flyer (due 31 Dec).\n2. The two questions to Dana.\n\nDefault: ${DATES}`;

const cardOf = (body: string): InboxCard => {
  const { items } = parseClosingBlock(body)!;
  return { id: 'card', kind: 'decision', status: 'open', askMessageId: 'message-0', askCreatedAt: '2026-12-24T14:00:00.000Z', items, summary: items[0].ask, recommendedDefault: null, body, metadata: {} } as never;
};
function read(card: InboxCard, says: (at: At) => Item[]): ReadAsk {
  const question = askQuestion(conversation(card.body), 'message-0', card.items)!;
  const reading = readAnswer(answerTo(question, says), question, card.items);
  if ('wrong' in reading) throw new Error(reading.wrong);
  return reading;
}
/** The card after a reading, as the store has it. */
const after = (card: InboxCard, says: (at: At) => Item[]): InboxCard => {
  const { askReading, reading } = lay(card, read(card, says), { by: 'a plan', at: '2026-12-24T15:00:00.000Z' });
  const next = { ...card, metadata: { ...card.metadata, askReading } };
  const { needed, undated } = outcomeOf(next, reading);
  return { ...next, metadata: { ...next.metadata, askRead: { askMessageId: card.askMessageId, needed, undated } } } as InboxCard;
};
const does = (items: readonly NeedsOperatorItem[]) => items.map(({ reading }) => reading?.default?.does ?? null);

/** Two dates in the first point, and something to send. `named`: for which of the three the plan names the default. */
const three = (...named: number[]) => (at: At): Item[] => [
  item(at('New dates'), { ask: 'Which new date should the poster get?', part: 'for the poster (target was 27 Dec)', guesses: [1], words: true }),
  item(at('New dates'), { ask: 'Which new date should the flyer get?', part: 'for the flyer (due 31 Dec)', guesses: [1], words: true }),
  item(at('The two questions'), { kind: 'do', ask: 'Send Dana the two questions.', guesses: [2], answers: [{ says: '', effect: 'here' }] }),
].map((one, index) => (named.includes(index) ? { ...one, default: [{ lines: at('both dates'), effect: 'none' as const }] } : one));

/** Two questions and what stands below them. `named`: the start of the default that the plan names for each, `null` for none. One that is missing gets no word. */
const two = (below: string, above = '') => cardOf(`${above}\n\nNEEDS YOU\nNeeds operator:\n1. Which colour for the sky?\n2. Which size for the door?\nDefault: ${below}`);
const naming = (...named: (string | null)[]) => (at: At): Item[] => named.map((words, index) => item(at(['Which colour', 'Which size'][index]), {
  ask: ['Which colour for the sky?', 'Which size for the door?'][index], guesses: [index + 1], words: true, default: words ? [{ lines: at(words), effect: 'here' }] : [],
}));

/** The card once these questions have an answer by hand and the plan read it again, with what the last reading said of each, as the reader hands it on. */
function again(card: InboxCard, answered: number[], says: (at: At) => Item[]): InboxCard {
  const rules = allItems(card).map(({ after: behind, ...one }) => (behind === undefined ? one : { ...one, hasDefault: undefined, defaultAction: '' }));
  const answers = Object.fromEntries(answered.map((place) => [place, { choice: 'override', text: 'the 3rd', answeredAt: '2026-12-24T16:00:00.000Z', itemHash: hashDecisionItem(allItems(card)[place]), itemNumber: 1 }]));
  const question = askQuestion(conversation(card.body), 'message-0', rules.map(({ ask, reading }) => ({ ask: reading?.quote ?? ask })), { answers })!;
  const reading = readAnswer(answerTo(question, says), question, rules);
  if ('wrong' in reading) throw new Error(reading.wrong);
  const filed = { ...card, metadata: { ...card.metadata, answeredDecisions: { askMessageId: 'message-0', revisions: {}, items: answers } } } as InboxCard;
  return { ...filed, metadata: { ...filed.metadata, askReading: lay(filed, { ...reading, marks: rules.map((one) => one.mark ?? hashDecisionItem(one)) }, { by: 'a plan', at: '2026-12-24T17:00:00.000Z' }).askReading } };
}

describe('a default below several questions', () => {
  it('is only for those that the plan names it for, and for all where it names it for none', () => {
    expect(does(read(cardOf(BODY), three(0, 1)).items)).toEqual([DATES, DATES, null]);
    expect(does(read(cardOf(BODY), three()).items)).toEqual([DATES, DATES, DATES]);
  });

  it('stands whole on all of them where the plan names only a piece of it, and by piece where it names every one', () => {
    const [keep, go] = ['I keep the blue one.', 'Then I delete the old pages.'];
    const named = (...pieces: (string | null)[]) => read(two(`${keep} ${go}`), naming(...pieces)).items;
    for (const items of [named(keep, null), named(keep, keep)]) {
      expect(items.map(({ reading }) => [reading!.default!.does, reading!.default!.confirm])).toEqual([[`${keep} ${go}`, true], [`${keep} ${go}`, true]]);
    }
    expect(does(named(keep, go))).toEqual([keep, go]);
  });

  it('stays with each question that the agent wrote it for', () => {
    const card = cardOf('NEEDS YOU\nNeeds operator:\n1. Which colour for the sky?\n   Default: I merge it.\n2. Which size for the door?\n   Default: I merge it.');
    expect(does(read(card, (at) => naming('I merge it', null)(at).map((one) => ({ ...one, default: one.default.map((of) => ({ ...of, lines: of.lines.slice(0, 1) })) }))).items)).toEqual(['I merge it.', 'I merge it.']);
  });

  it('makes no question out of an offer that it is not for', () => {
    const kinds = (words: string | null) => read(two('Monday at 18:00.'), (at) => naming(words, null)(at).map((one, index) => (index ? { ...one, kind: 'offer' as const } : one))).items
      .map(({ reading, deadlineAt }) => [reading!.kind, Boolean(deadlineAt)]);
    expect(kinds('Monday at')).toEqual([['ask', true], ['offer', false]]);
    expect(kinds(null)).toEqual([['ask', true], ['ask', true]]);
  });

  it('names the letters that it was cut from, which its words leave out, and nothing where some were hidden', () => {
    const sources = (one: string, other: string) => read(two(`\n1. ${one}\n2. ${other}`), naming(null, null)).items.map(({ reading }) => reading!.default!.source);
    expect(new Set(sources('I delete `a.log`.', 'I delete `a.log`.')).size).toBe(1);
    for (const [one, other] of [['I delete old', 'I delete old*'], ['I merge [it](https://example.com/1).', 'I merge [it](https://example.com/2).'], ['I use Dev.', 'I use dev.']]) {
      expect(new Set(sources(one, other)).size).toBe(2);
    }
    expect(sources('I use [it](https://example.com/[masked:high-entropy]).', 'I use it.')[0]).toBeUndefined();
  });

  it.each([['names them again', [0, 1, 2]], ['leaves them out', [2]]])('comes back on no other question once those that have it are answered and the plan %s', (_, only) => {
    const card = cardOf(`NEEDS YOU\nNeeds operator:\n1. Which date for the poster?\n2. Which date for the flyer?\n3. Which question goes to Dana?\nDefault: ${DATES}`);
    const says = (named: number[], some = [0, 1, 2]) => (at: At): Item[] => some.map((index) => item(at(['Which date for the poster', 'Which date for the flyer', 'Which question'][index]),
      { ask: 'What now?', guesses: [index + 1], words: true, default: named.includes(index) ? [{ lines: at('both dates'), effect: 'here' }] : [] }));
    const shown = (given: InboxCard) => withReading(given).items.map(({ reading }) => (reading ? reading.default !== null : true));
    const first = after(card, says([0, 1]));
    expect(shown(again(first, [0, 1], says([0, 1], only)))).toEqual([true, true, false]);
    // The plan can still say that it is for that one now.
    expect(shown(again(first, [0, 1], says([2], only)))).toEqual([true, true, true]);
    // One of them waits, and the plan names it for none any more.
    expect(shown(again(first, [0], says([], [1, 2])))).toEqual([true, true, true]);
    // The plan never named it for some alone.
    expect(shown(again(after(card, says([])), [0, 1], says([], only)))).toEqual([true, true, true]);
    // The newest reading takes it from one that it says nothing about.
    expect(shown(again(first, [], says([0], [0, 2])))).toEqual([true, false, false]);
  });

  it.each([
    ['another sentence', 'I take blue. I delete the old door files.', 'I take blue'], ['the hour', 'I take blue. At 18:00 PKT I delete the old door files.', 'I take blue'],
    ['the words of another one', 'I take blue. I delete the old door files.', 'For the door'],
  ])('stays whole on the open one when the other is answered and the plan names less than %s of it', (_, whole, words) => {
    for (const first of [[null, null], [null, 'I take blue'], ['I take blue', 'I take blue']]) {
      const card = after(two(whole, 'For the door I choose a tall one.'), naming(...first));
      for (const says of [(at: At) => naming(null, words)(at).slice(1), naming(null, words)]) {
        const { reading, defaultAction, reversible, deadlineAt } = withReading(again(card, [0], says)).items[1];
        // Without a reading of its own the card shows what the rules found.
        const { does: action, confirm } = reading ? reading.default! : { does: defaultAction, confirm: !reversible };
        expect([action, confirm, Boolean(deadlineAt)]).toEqual([whole, true, whole.includes('18:00')]);
      }
    }
  });

  it('stays with the open one of two questions that the plan made out of one', () => {
    const first = after(cardOf(BODY), three(0, 1));
    expect(does(allItems(first))).toEqual([DATES, null, DATES]);
    for (const answered of [[0], [2], [0, 2]]) expect(does(allItems(again(first, answered, three(0, 1))))).toEqual([DATES, null, DATES]);
    expect(does(allItems(again(first, [0], (at) => three()(at).slice(1))))[2]).toBe(DATES);
  });

  it('keeps the time of the whole on a question that has a piece of it', () => {
    const times = (body: string, ...named: (string | null)[]) => read(two(body), naming(...named)).items.map(({ deadlineAt }) => Boolean(deadlineAt));
    for (const by of ['18:00 PKT', 'Friday']) expect(times(`Without an answer by ${by} I take blue. I delete the old door files.`, 'Without an answer', 'I delete')).toEqual([true, true]);
    expect(times('I take blue at 18:00 PKT.', 'I take blue', null)).toEqual([true, false]);
  });

  it('goes by the newest reading, with its time, beside a question that has another one', () => {
    const [BLUE, TALL] = ['I take blue at 18:00 PKT.', 'For the door I choose a tall one.'];
    const [blue, tall, none] = [[BLUE, true], [TALL, false], [null, false]];
    let card = two(BLUE, TALL);
    for (const [named, expected] of [
      [['I take blue', null], [blue, none]], [['I take blue', 'For the door'], [blue, tall]], [['I take blue', 'I take blue'], [blue, blue]], [['For the door', 'I take blue'], [tall, blue]],
      // The plan says nothing about the second one.
      [['I take blue'], [blue, none]],
      // Nobody would hear of the first one otherwise.
      [[null, 'For the door'], [blue, blue]], [['I take blue', 'For the door'], [blue, tall]],
    ] as const) {
      card = after(card, naming(...named));
      const { items } = withReading(card);
      expect(items.map(({ defaultAction, hasDefault, reading, deadlineAt }) => [reading ? reading.default?.does ?? null : hasDefault ? defaultAction : null, Boolean(deadlineAt)])).toEqual(expected);
      expect(itemPrefix(items[1], 1, true)).toBe('2. ');
    }
  });
});

describe('a card from before, on which each question had the default', () => {
  const before = () => after(cardOf(BODY), three());

  it('loses it where it is not for a question, and asks nothing twice', () => {
    expect(does(withReading(after(before(), three(0, 1))).items)).toEqual([DATES, null, DATES]);
    expect(does(withReading(after(after(before(), three(0)), three(0, 1))).items)).toEqual([DATES, null, DATES]);
  });

  it.each([[[0]], [[2]], [[0, 2]], [[0, 1, 2]]])('keeps the answers to the questions at %j, wherever the default goes', (places) => {
    const { items } = withReading(before());
    const answeredDecisions = { askMessageId: 'message-0', revisions: {}, items: Object.fromEntries(places.map((place) =>
      [place, { choice: 'override', text: 'the 3rd', answeredAt: '2026-12-24T16:00:00.000Z', itemHash: hashDecisionItem(items[place]), itemNumber: 1 }])) };
    for (const named of [[0], [1], [0, 1], [2]]) {
      const now = after({ ...before(), metadata: { ...before().metadata, answeredDecisions } }, three(...named));
      expect(withReading(now).items).toHaveLength(3);
      expect(Object.keys(extractDecisionProgress(now).items).map(Number)).toEqual(places);
    }
  });
});
