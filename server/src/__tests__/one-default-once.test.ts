import { beforeEach, describe, expect, it } from 'vitest';
import { numberedAnswers } from '../answers/numbered.js';
import { lay, withReading } from '../asks/on-card.js';
import { askQuestion, type PlanAnswer } from '../asks/question.js';
import { readAnswer, type ReadAsk } from '../asks/reading.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { setPersonTimeZone } from '../person-time.js';
import { extractDecisionProgress, hashDecisionItem, validateAndComposeDecisions, type DecisionSelectionInput } from '../services/decisions.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { answerTo, conversation, item, type At } from './fixtures/asks.js';

/** One default below several questions: which of them it is for, and what the agent reads of it. All of it is made up. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));

const DATES = 'both dates stay as they are, and I review the page next.';
const BODY = `Four pages are in.\n\nNEEDS YOU\nNeeds operator:\n1. New dates, if you want them changed, for the poster (target was 27 Dec) and for the flyer (due 31 Dec).\n2. Tomorrow, the two questions to Dana.\n\nDefault: ${DATES}`;
type Item = PlanAnswer['items'][number];

const cardOf = (body: string, metadata: InboxCard['metadata'] = {}): InboxCard => {
  const { items } = parseClosingBlock(body)!;
  return { id: 'card', kind: 'decision', status: 'open', askMessageId: 'message-0', askCreatedAt: '2026-12-24T14:00:00.000Z', items, summary: items[0].ask, recommendedDefault: null, body, metadata } as never;
};
function read(card: InboxCard, says: (at: At) => Item[], rules = card.items): ReadAsk {
  const question = askQuestion(conversation(card.body), 'message-0', rules)!;
  const reading = readAnswer(answerTo(question, says), question, rules);
  if ('wrong' in reading) throw new Error(reading.wrong);
  return reading;
}
/** What the plan makes of it: two dates in the first point, and something to send. `named`: for which of the three it names the default. */
const three = (...named: number[]) => (at: At): Item[] => [
  item(at('New dates'), { ask: 'Which new date should the poster get?', part: 'for the poster (target was 27 Dec)', guesses: [1], words: true }),
  item(at('New dates'), { ask: 'Which new date should the flyer get?', part: 'for the flyer (due 31 Dec)', guesses: [1], words: true }),
  item(at('Tomorrow'), { kind: 'do', ask: 'Send Dana the two questions.', guesses: [2], answers: [{ says: '', effect: 'here' }] }),
].map((one, index) => (named.includes(index) ? { ...one, default: [{ lines: at('both dates'), effect: 'none' as const }] } : one));
const does = (items: readonly NeedsOperatorItem[]) => items.map(({ reading }) => reading!.default?.does ?? null);
const laid = (card: InboxCard, reading: ReadAsk): InboxCard => ({ ...card, metadata: { ...card.metadata, askReading: lay(card, reading, { by: 'a plan', at: '2026-12-24T15:00:00.000Z' }).askReading } });

describe('a default below several questions', () => {
  it('is only for those that the plan names it for', () => {
    const card = cardOf(BODY);
    expect(does(read(card, three(0, 1)).items)).toEqual([DATES, DATES, null]);
    const { items } = withReading(laid(card, read(card, three(0, 1))));
    expect(items.map(({ ask, hasDefault, reading }) => [ask, hasDefault, reading!.default?.does])).toEqual([
      ['Which new date should the poster get?', false, DATES], ['Send Dana the two questions.', false, undefined], ['Which new date should the flyer get?', false, DATES],
    ]);
  });

  it('is for all of them where the plan names it for none', () => {
    expect(does(read(cardOf(BODY), three()).items)).toEqual([DATES, DATES, DATES]);
  });

  it('stands whole where the plan names a piece of it, and still for no other question', () => {
    const both = 'The dates stay as they are. Then I delete the old pages.';
    const { items } = read(cardOf(BODY.replace(DATES, both)), (at) => three()(at).map((one, index) => (index ? one : { ...one, default: [{ lines: at('The dates stay'), effect: 'none' as const }] })));
    expect(does(items)).toEqual([both, null, null]);
  });

  it('stays with each question that the agent wrote it for', () => {
    const card = cardOf('NEEDS YOU\nNeeds operator:\n1. Merge the page?\n   Default: I merge it.\n2. Merge the shop?\n   Default: I merge it.');
    expect(card.items.map(({ defaultAction }) => defaultAction)).toEqual(['I merge it.', 'I merge it.']);
    expect(does(read(card, (at) => [
      item(at('Merge the page'), { guesses: [1], default: [{ lines: at('Default: I merge it.').slice(0, 1), effect: 'here' }] }), item(at('Merge the shop'), { guesses: [2] }),
    ]).items)).toEqual(['I merge it.', 'I merge it.']);
  });

  it('is no default of each question because the agent wrote the same words above them', () => {
    const card = cardOf(BODY.replace('Four pages are in.', DATES));
    expect(does(read(card, three(0, 1)).items)).toEqual([DATES, DATES, null]);
  });

  it('makes no question out of an offer that it is not for, and gives that no time', () => {
    const card = cardOf('NEEDS YOU\nNeeds operator:\n1. Which colour, red or blue?\n2. I could also draw a second page.\nDefault: Monday at 18:00.');
    const says = (named: boolean) => (at: At): Item[] => [
      item(at('Which colour'), { guesses: [1], default: named ? [{ lines: at('Monday at'), effect: 'here' }] : [] }), item(at('I could also'), { kind: 'offer', guesses: [2] }),
    ];
    const kinds = (named: boolean) => read(card, says(named)).items.map(({ reading, deadlineAt }) => [reading!.kind, Boolean(deadlineAt)]);
    expect(kinds(true)).toEqual([['ask', true], ['offer', false]]);
    expect(kinds(false)).toEqual([['ask', true], ['ask', true]]);
  });

  it('goes from a question that the plan read in the words of the agent', () => {
    const card = cardOf('NEEDS YOU\nNeeds operator:\n1. Which colour gets the sign?\n2. Which size gets the sign?\nDefault: I take the blue one.');
    const { items } = withReading(laid(card, read(card, (at) => [
      item(at('Which colour'), { guesses: [1], default: [{ lines: at('I take the blue'), effect: 'here' }] }), item(at('Which size'), { ask: 'Which size gets the sign?', guesses: [2], words: true }),
    ])));
    expect(items.map(({ hasDefault, reading }) => [hasDefault, reading?.default?.does ?? null])).toEqual([[true, 'I take the blue one.'], [false, null]]);
  });
});

describe('a card from before, on which each question had the default', () => {
  /** What the version before this one laid on a card: the default of the rules on every question. */
  const before = () => {
    const card = cardOf(BODY);
    const all = read(card, three());
    return laid(card, all);
  };
  const answer = (card: InboxCard, ...places: number[]): InboxCard => {
    const items = withReading(card).items;
    return { ...card, metadata: { ...card.metadata, answeredDecisions: {
      askMessageId: 'message-0', revisions: Object.fromEntries(places.map((place) => [place, '2026-12-24T16:00:00.000Z'])),
      items: Object.fromEntries(places.map((place) => [place, { choice: 'override', text: 'the 3rd', answeredAt: '2026-12-24T16:00:00.000Z', itemHash: hashDecisionItem(items[place]), itemNumber: 1 }])),
    } } };
  };
  /** The next reading, with what a plan found before among its guesses, as the reader of asks gives them. */
  const again = (card: InboxCard, ...named: number[]) => readWith(card, true, named);
  const readWith = (card: InboxCard, isFoundGuessed: boolean, named: number[]) => {
    const found = !isFoundGuessed ? [] : withReading(card).items.slice(card.items.length).map(({ mark, reading }): NeedsOperatorItem => ({ ask: reading!.quote, mark, defaultAction: '', reversible: false, deadlinePkt: null }));
    const rules = [...card.items, ...found];
    return laid(card, { ...read(card, three(...named), rules), marks: rules.map((one) => hashDecisionItem(one)) });
  };

  it.each([[[0]], [[2]], [[0, 2]], [[0, 1, 2]]])('keeps the answers to the questions at %j, wherever the default goes', (places) => {
    const old = answer(before(), ...places);
    for (const named of [[0], [1], [0, 1], [2]]) {
      const now = again(old, ...named);
      expect(now.items).toEqual(old.items);
      expect(withReading(now).items).toHaveLength(3);
      expect(Object.keys(extractDecisionProgress(now).items).map(Number)).toEqual(places);
    }
  });

  it('keeps them also when the question to the plan had no room for what an earlier reading found', () => {
    const old = answer(before(), 2);
    const now = readWith(old, false, [0]);
    expect(withReading(now).items).toHaveLength(3);
    expect(Object.keys(extractDecisionProgress(now).items)).toEqual(['2']);
  });

  it('takes the default from the question that it is not for, and asks nothing twice', () => {
    expect(withReading(again(before(), 0, 1)).items.map(({ reading }) => reading!.default?.does ?? null)).toEqual([DATES, null, DATES]);
    expect(withReading(again(before(), 0)).items.map(({ reading }) => reading!.default?.does ?? null)).toEqual([DATES, null, null]);
  });
});

describe('a later reading that finds the default elsewhere', () => {
  const card = cardOf('NEEDS YOU\nNeeds operator:\n1. Which colour gets the sign?\n2. Which size gets the sign?\nDefault: I take the blue one.');
  const says = (...named: number[]) => (at: At): Item[] => ['Which colour', 'Which size'].map((words, index) =>
    item(at(words), { ask: `${words} gets the sign?`, guesses: [index + 1], words: true, default: named.includes(index) ? [{ lines: at('I take the blue'), effect: 'here' }] : [] }));
  const shows = (from: InboxCard) => withReading(from).items.map(({ hasDefault, reading }) => (reading ? reading.default !== null : hasDefault));

  it('gives it back to the question that an earlier one took it from', () => {
    const first = laid(card, read(card, says(0)));
    expect(shows(first)).toEqual([true, false]);
    expect(shows(laid(first, read(first, says(0, 1))))).toEqual([true, true]);
    expect(shows(laid(first, read(first, says(1))))).toEqual([false, true]);
  });
});

describe('the reply', () => {
  const reply = (card: InboxCard, decisions: DecisionSelectionInput[]) => {
    const out = validateAndComposeDecisions(card, { decisions, expectedAskMessageId: 'message-0' }, '/tmp');
    if (!out.ok) throw new Error(out.error);
    return out;
  };
  /** Which questions another Dusk without a plan takes for answered. */
  const readElsewhere = (card: InboxCard, message: string) => [...(numberedAnswers(card, message)?.settled.keys() ?? [])];
  const takes = (card: InboxCard, ...places: number[]): DecisionSelectionInput[] => places.map((index) => {
    const { defaultAction, reversible } = card.items[index];
    return { index, choice: reversible ? 'default' : 'approve', expectedDefaultAction: defaultAction };
  });
  const list = (count: number, end: string) => cardOf(`NEEDS YOU\nNeeds operator:\n${Array.from({ length: count }, (_, at) => `${at + 1}. Which colour for page ${'abcdefgh'[at]}?`).join('\n')}\n${end}`);

  it.each([2, 3, 8])('has the words once for %i questions, and another Dusk knows that all are answered', (count) => {
    const card = list(count, 'Default: I keep the blue one.');
    const places = card.items.map((_, index) => index);
    const { message, nextAnsweredDecisions } = reply(card, takes(card, ...places));
    expect(message.split('\n')).toEqual(['1. Default: I keep the blue one.', ...places.slice(1).map((at) => `${at + 1}. Take this default too.`)]);
    expect(readElsewhere(card, message)).toEqual(places);
    expect(Object.values(nextAnsweredDecisions!.items).map(({ text }) => text)).toEqual(places.map(() => 'I keep the blue one.'));
  });

  it('says each default beside those that take it, and an answer by hand stays what it is', () => {
    const card = list(4, 'Default:\n1. I keep the blue one.\n2. I take the red one.\n3. I keep the blue one.\n4. I take the red one.');
    expect(reply(card, takes(card, 0, 1, 2, 3)).message.split('\n')).toEqual([
      '1. Default: I keep the blue one.', '3. Take this default too.', '2. Default: I take the red one.', '4. Take this default too.',
    ]);
    const { message } = reply(card, [{ index: 0, choice: 'override', overrideText: 'green' }, ...takes(card, 2)]);
    expect(message.split('\n')).toEqual(['1. Answer: green', '3. Default: I keep the blue one.']);
  });

  it('names the questions of one number by the words of the agent, on a card that a plan read', () => {
    const shown = withReading(laid(cardOf(BODY), read(cardOf(BODY), three(0, 1))));
    const press = (index: number): DecisionSelectionInput => ({ index, choice: 'offered', offered: 'default', reading: shown.askReading!.id });
    const { message } = reply(shown, [press(0), press(2)]);
    expect(message.split('\n')).toEqual([
      `1, “for the poster (target was 27 Dec)”: Your default is fine: ${DATES} Leave it so and ask again only when something changes.`,
      '1, “for the flyer (due 31 Dec)”: Take this default too.',
    ]);
  });

  it('counts for a step of the person too', () => {
    const card = cardOf('NEEDS YOU\nNeeds operator:\n1. Which colour?\n2. Sign in to the shop.\nDefault: I keep the blue one.');
    expect(readElsewhere(card, '1. Default: I keep the blue one.\n2. Take this default too.')).toEqual([0, 1]);
  });
});
