import { describe, expect, it } from 'vitest';
import {
  answersFor, answersMark, headingOf, pick, picksNeeded, questionsMark, questionsText, readQuestions, startDraft, stateOf, takesOwnWords, toldAnswers,
  writeOwn,
  type T3Draft, type T3Question,
} from '../index.js';

const choice = (label: string, more = {}) => ({ label, description: '', value: null, preview: null, ...more });
const question = (more: Partial<T3Question> = {}): T3Question => ({
  id: 'colour', header: 'Colour', question: 'Which colour?', options: [choice('Blue'), choice('Green'), choice('Red')],
  multiSelect: false, minSelections: null, allowCustomAnswer: true, initialAnswer: null, required: null, ...more,
});
const picked = (...picks: number[]): T3Draft => ({ picks, own: null });
const typed = (own: string): T3Draft => ({ picks: [], own });
/** What T3 gets for one question. */
const sent = (q: T3Question, draft: T3Draft) => answersFor([q], { [q.id]: draft })?.[q.id];

describe('what T3 asks', () => {
  it('reads every field of a question, and what T3 leaves out', () => {
    expect(readQuestions([{ id: 'a', question: 'Go on?' }])).toEqual([{
      id: 'a', header: '', question: 'Go on?', options: [], multiSelect: false, minSelections: null, allowCustomAnswer: true,
      initialAnswer: null, required: null,
    }]);
    const whole = {
      id: 'b', header: 'Files', question: 'Which files?', multiSelect: true, minSelections: 2, allowCustomAnswer: false,
      initialAnswer: 'none', required: true, options: [{ label: 'One', description: 'The first', value: '1', preview: '`one`' }],
    };
    expect(readQuestions([whole])).toEqual([whole]);
  });

  it('shows nothing rather than a part of what is asked', () => {
    const whole = { id: 'a', question: 'Go on?', options: [{ label: 'Yes', description: '' }] };
    for (const wrong of [
      null, {}, [], 'Go on?', [whole, null], [whole, whole], [{ ...whole, id: '' }], [{ ...whole, question: ' ' }], [{ ...whole, options: {} }],
      [{ ...whole, options: [{ label: '' }] }], [{ ...whole, options: ['Yes'] }], [{ ...whole, options: [{ label: 'Yes', value: 1 }] }],
      [{ ...whole, multiSelect: 'yes' }], [{ ...whole, minSelections: 1.5 }], [{ ...whole, required: 1 }], [{ ...whole, question: 'x'.repeat(70_000) }],
    ]) expect(readQuestions(wrong), JSON.stringify(wrong)?.slice(0, 80)).toBeNull();
  });

  it('gives a question a heading only where that says something of its own', () => {
    expect(headingOf(question())).toBe('Colour');
    for (const header of ['', ' ', 'Question', 'Question 12', 'Which colour? ']) expect(headingOf(question({ header })), header).toBe('');
    expect(headingOf(question({ header: 'Question of taste' }))).toBe('Question of taste');
  });

  it('names a request by all that is shown or sent', () => {
    const q = question();
    const marks = [
      questionsMark('one', [q]), questionsMark('two', [q]), questionsMark('one', [q, question({ id: 'b' })]),
      ...([{ id: 'b' }, { header: '' }, { question: 'Which color?' }, { multiSelect: true }, { minSelections: 1 }, { allowCustomAnswer: false },
        { initialAnswer: '' }, { required: false }, { options: [choice('Green'), choice('Blue'), choice('Red')] }, { options: [] },
        ...[{ value: 'b' }, { description: 'Like the sea' }, { preview: 'sea' }]
          .map((more) => ({ options: [choice('Blue', more), choice('Green'), choice('Red')] })),
      ] as Partial<T3Question>[]).map((more) => questionsMark('one', [question(more)])),
    ];
    expect(new Set(marks).size).toBe(marks.length);
    expect(questionsMark('one', [question()])).toBe(marks[0]);
  });
});

describe('what counts as an answer', () => {
  it('sends the value of a choice, or its label when it has none', () => {
    const q = question({ options: [choice('Blue', { value: 'b-1' }), choice(' Green ')] });
    expect(sent(q, picked(0))).toBe('b-1');
    expect(sent(q, picked(1))).toBe('Green');
    expect(sent({ ...q, multiSelect: true }, picked(0, 1))).toEqual(['b-1', 'Green']);
    expect(sent({ ...q, multiSelect: true }, picked(1))).toEqual(['Green']);
  });

  it('takes an own answer in place of the picks', () => {
    const q = question();
    expect(sent(q, { picks: [0], own: '  Teal ' })).toBe('Teal');
    expect(sent(q, { picks: [0], own: '  ' })).toBe('Blue');
    expect(sent({ ...q, multiSelect: true }, { picks: [0, 1], own: 'Teal' })).toBe('Teal');
    // Whatever a page says, a question that takes no own answer gets none.
    expect(answersFor([{ ...q, allowCustomAnswer: false }], { colour: typed('Teal') })).toBeNull();
  });

  it('sends the text as it stands where the agent wrote a first one', () => {
    const q = question({ options: [], initialAnswer: 'main ' });
    expect(startDraft(q)).toEqual(typed('main '));
    expect(sent(q, startDraft(q))).toBe('main ');
    expect(sent(q, typed(''))).toBe('');
    expect(startDraft({ ...q, allowCustomAnswer: false })).toEqual({ picks: [], own: null });
  });

  it('waits for as many picks as the agent wants', () => {
    const q = question({ multiSelect: true, required: true, minSelections: 2 });
    expect(picksNeeded(q)).toBe(2);
    expect(takesOwnWords(q)).toBe(false);
    expect(stateOf(q, picked(0))).toBe('missing');
    expect(stateOf(q, { picks: [], own: 'Teal' })).toBe('missing');
    expect(sent(q, { picks: [0, 2], own: 'Teal' })).toEqual(['Blue', 'Red']);
    // T3 would leave these picks out without a word.
    const some = { ...q, required: false };
    expect(stateOf(some, picked(0))).toBe('missing');
    expect(answersFor([some], { colour: picked(0) })).toBeNull();
    expect(stateOf(some, picked())).toBe('open');
  });

  it('knows which questions may stay open', () => {
    const several = { multiSelect: true };
    expect(stateOf(question(), undefined)).toBe('missing');
    expect(stateOf(question({ required: false }), undefined)).toBe('open');
    expect(stateOf(question(several), undefined)).toBe('open');
    expect(stateOf(question({ ...several, required: true }), undefined)).toBe('missing');
    expect(stateOf(question(), picked(1))).toBe('answered');
    // T3 gets nothing for the first, an empty text for one without choices, and an empty list where several can be picked.
    expect(answersFor([question({ id: 'a', required: false }), question({ id: 'b', required: false, options: [] }), question({ id: 'c', ...several })], {}))
      .toEqual({ b: '', c: [] });
  });

  it('sends a form only when it is whole, and takes no pick that is not in the list', () => {
    const form = [question({ id: 'a' }), question({ id: 'b' })];
    expect(answersFor(form, { a: picked(0) })).toBeNull();
    expect(answersFor(form, { a: picked(0), b: typed('Teal') })).toEqual({ a: 'Blue', b: 'Teal' });
    expect(answersFor(form, { a: picked(0), b: picked(7) })).toBeNull();
    // An ID is any text, also one that every object seems to have.
    const odd = [question({ id: 'constructor' }), question({ id: '__proto__' })];
    expect(answersFor(odd, {})).toBeNull();
    expect(JSON.stringify(answersFor(odd, JSON.parse('{"constructor":{"picks":[0]},"__proto__":{"picks":[1]}}'))))
      .toBe('{"constructor":"Blue","__proto__":"Green"}');
  });
});

describe('a person fills in the form', () => {
  it('keeps one pick, or several where the agent takes them', () => {
    const one = question();
    expect(pick(one, picked(0), 1)).toEqual(picked(1));
    expect(pick(one, picked(1), 1)).toEqual(picked());
    const several = question({ multiSelect: true });
    expect(pick(several, picked(2), 0)).toEqual(picked(0, 2));
    expect(pick(several, picked(0, 2), 2)).toEqual(picked(0));
  });

  it('lets a pick and an own answer take each other\'s place', () => {
    const q = question();
    expect(pick(q, typed('Teal'), 0)).toEqual(picked(0));
    expect(writeOwn(q, picked(0), 'T')).toEqual(typed('T'));
    expect(writeOwn(q, picked(0), ' ')).toEqual({ picks: [0], own: ' ' });
    expect(writeOwn({ ...q, initialAnswer: 'Teal' }, picked(0), '')).toEqual(typed(''));
  });
});

describe('what T3 holds in the end', () => {
  it('knows the answers that went out, in every form T3 keeps them', () => {
    const mine = { a: 'Blue', b: ['One', 'Two'], c: '', d: [] };
    expect(answersMark({ b: { answers: ['One', 'Two'] }, a: ['Blue'] })).toBe(answersMark(mine));
    for (const other of [{}, { a: 'Blue' }, { a: 'Green', b: ['One', 'Two'] }, { a: 'Blue', b: ['Two', 'One'] }, { ...mine, e: 'More' }]) {
      expect(answersMark(other), JSON.stringify(other)).not.toBe(answersMark(mine));
    }
  });

  it('tells an answer in the words of the form', () => {
    const form = [question({ options: [choice('Blue', { value: 'b-1' }), choice('Green')], multiSelect: true }), question({ id: 'why', question: 'Why?' }),
      question({ id: 'more', question: 'Anything else?' })];
    expect(toldAnswers(form, { colour: ['b-1', 'Green'], why: { answers: ['It is calm'] }, more: '', gone: 'x' })).toEqual([
      { question: 'Which colour?', answer: ['Blue', 'Green'] }, { question: 'Why?', answer: ['It is calm'] },
    ]);
  });

  it('takes a choice that stands for an empty text as an answer', () => {
    const q = question({ options: [choice('Nothing at all', { value: '' }), choice('Green')], required: false });
    expect([stateOf(q, picked(0)), stateOf(q, picked()), sent(q, picked(0))]).toEqual(['answered', 'open', '']);
    expect(toldAnswers([q], { colour: '' })).toEqual([{ question: 'Which colour?', answer: ['Nothing at all'] }]);
    expect(toldAnswers([question()], { colour: '' })).toEqual([]);
  });

  it('writes the form as text', () => {
    expect(questionsText([question({ options: [choice('Blue', { description: 'Like the sea' }), choice('Green', { description: 'Green' })] }),
      question({ id: 'b', header: 'Which colour?', options: [] })]))
      .toBe('Colour\nWhich colour?\n- Blue: Like the sea\n- Green\n\nWhich colour?');
  });
});
