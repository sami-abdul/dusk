/**
 * What an agent asks a person with T3's own form, and what counts as an answer to it. The rules are those of T3's
 * page, so an agent gets from here what it would get from there. A page uses them for its button and the server for
 * what it sends.
 */

import { sha256Hex } from './decisions.js';

export interface T3Choice {
  label: string;
  description: string;
  /** What the agent gets for it. Without one it gets the label. */
  value: string | null;
  /** More about the choice, such as an example, in Markdown. */
  preview: string | null;
}

/** One question of a request, with T3's own names. A person reads `header`, `question` and the choices. */
export interface T3Question {
  id: string;
  header: string;
  question: string;
  options: T3Choice[];
  multiSelect: boolean;
  minSelections: number | null;
  allowCustomAnswer: boolean;
  /** What stands in the field for an own answer from the start. */
  initialAnswer: string | null;
  /** Null when the agent did not say. T3 then wants an answer, but lets a question with several picks go without any. */
  required: boolean | null;
}

/** What a person chose for one question: the places of the choices in its list, and the text in the field. */
export interface T3Draft {
  picks: number[];
  own: string | null;
}
export type T3Drafts = Record<string, T3Draft>;

/** The answers as T3 takes and keeps them, by the ID of the question. */
export type T3Answers = Record<string, string | string[]>;

/** A question that T3 waits on, as its card shows it. Tokens in its words are hidden. */
export interface CardQuestion {
  /** T3's ID of the request. */
  requestId: string;
  /** Names all that the agent asked, so that an answer goes to nothing else. */
  mark: string;
  questions: T3Question[];
  /** What a person chose, when that set out and nobody knows whether it arrived. Only this can be sent again. */
  tried?: T3Drafts;
  /** Whether T3 took that. It is not done with the question yet. */
  taken?: boolean;
  /** What was answered, once it was. */
  told?: ToldAnswer[];
}

/** More than this is no form for a person. The card then says that the agent asks something in T3. */
const MOST_QUESTIONS = 50;
const MOST_CHOICES = 200;
const MOST_LETTERS = 60_000;

/**
 * The heading of a question where it says something of its own. T3 wants one from every agent, so one that has none
 * repeats the question there or counts, as "Question 2".
 */
export const headingOf = ({ header, question }: Pick<T3Question, 'header' | 'question'>): string => {
  const heading = header.trim();
  return heading === question.trim() || /^Question(?: \d+)?$/.test(heading) ? '' : heading;
};

/** What a choice says about itself. T3 repeats the label there when the agent gave no explanation. */
export const explanationOf = ({ label, description }: Pick<T3Choice, 'label' | 'description'>): string => (description.trim() === label.trim() ? '' : description);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** A field T3 may leave out. Undefined when it holds something else. */
const optional = <T>(value: unknown, is: (value: unknown) => value is T): T | null | undefined =>
  (value === undefined || value === null ? null : is(value) ? value : undefined);
const isText = (value: unknown): value is string => typeof value === 'string';
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

function readChoice(raw: unknown): T3Choice | null {
  if (!isRecord(raw) || !isText(raw.label) || !raw.label.trim()) return null;
  const description = optional(raw.description, isText);
  const value = optional(raw.value, isText);
  const preview = optional(raw.preview, isText);
  if (description === undefined || value === undefined || preview === undefined) return null;
  return { label: raw.label, description: description ?? '', value, preview };
}

function readQuestion(raw: unknown): T3Question | null {
  if (!isRecord(raw) || !isText(raw.id) || !raw.id || !isText(raw.question) || !raw.question.trim()) return null;
  const header = optional(raw.header, isText);
  const multiSelect = optional(raw.multiSelect, isFlag);
  const minSelections = optional(raw.minSelections, isCount);
  const allowCustomAnswer = optional(raw.allowCustomAnswer, isFlag);
  const initialAnswer = optional(raw.initialAnswer, isText);
  const required = optional(raw.required, isFlag);
  const listed = raw.options ?? [];
  if (!Array.isArray(listed) || listed.length > MOST_CHOICES) return null;
  const options = listed.map(readChoice);
  if (header === undefined || multiSelect === undefined || minSelections === undefined || allowCustomAnswer === undefined ||
      initialAnswer === undefined || required === undefined || !options.every((option) => option !== null)) return null;
  return {
    id: raw.id, header: header ?? '', question: raw.question, options, multiSelect: multiSelect === true, minSelections,
    allowCustomAnswer: allowCustomAnswer !== false, initialAnswer, required,
  };
}

/**
 * The questions of a request, or null when Dusk cannot show every one of them whole. A person who saw only a part
 * would answer something else than what the agent asked.
 */
export function readQuestions(raw: unknown): T3Question[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MOST_QUESTIONS) return null;
  const questions = raw.map(readQuestion);
  if (!questions.every((question) => question !== null)) return null;
  // An answer names its question by the ID.
  if (new Set(questions.map(({ id }) => id)).size !== questions.length) return null;
  return JSON.stringify(questions).length > MOST_LETTERS ? null : questions;
}

/** Names a request with everything in it that is shown or sent, so that an answer goes to nothing else. */
export function questionsMark(requestId: string, questions: readonly T3Question[]): string {
  return sha256Hex(JSON.stringify([requestId, questions.map((q) => [
    q.id, q.header, q.question, q.options.map((o) => [o.label, o.description, o.value, o.preview]),
    q.multiSelect, q.minSelections, q.allowCustomAnswer, q.initialAnswer, q.required,
  ])]));
}

/** Whether a question takes nothing but picks, and at least so many. T3 drops an own answer to it. */
const onlyPicks = (q: T3Question) => q.multiSelect && q.required === true && q.minSelections !== null;
/** Whether a question has a field for an own answer. */
export const takesOwnWords = (q: T3Question) => q.allowCustomAnswer && !onlyPicks(q);
/** How many choices have to be picked when any are. */
export const picksNeeded = (q: T3Question) => (q.multiSelect ? q.minSelections ?? 1 : 1);
export const startDraft = (q: T3Question): T3Draft => ({ picks: [], own: q.allowCustomAnswer ? q.initialAnswer : null });

/** Picks a choice or takes it back. A pick takes the place of an own answer. */
export function pick(q: T3Question, draft: T3Draft, index: number): T3Draft {
  const picked = draft.picks.includes(index);
  if (!q.multiSelect) return picked ? { ...draft, picks: [] } : { picks: [index], own: null };
  const picks = picked ? draft.picks.filter((one) => one !== index) : [...draft.picks, index].sort((a, b) => a - b);
  return { picks, own: picks.length ? null : draft.own };
}

/** Writes an own answer, which takes the place of the picks. An empty field takes nothing's place. */
export const writeOwn = (q: T3Question, draft: T3Draft, own: string): T3Draft =>
  ({ own, picks: own.trim() || q.initialAnswer !== null ? [] : draft.picks });

const valueOf = (option: T3Choice) => option.value ?? option.label.trim();

/** What T3 gets for one question, or null while it has no whole answer. */
function answerTo(q: T3Question, draft: T3Draft | undefined): string | string[] | null {
  const typed = !q.allowCustomAnswer ? null : q.initialAnswer === null ? draft?.own?.trim() || null : draft?.own ?? null;
  if (typed && !onlyPicks(q)) return typed;
  if (q.required === false && !q.options.length) return '';
  const values = [...new Set((draft?.picks ?? []).flatMap((index) => (q.options[index] ? [valueOf(q.options[index])] : [])))];
  if (!q.multiSelect) return values[0] ?? typed;
  if (!values.length) return onlyPicks(q) ? null : typed ?? (q.required ? null : []);
  return values.length >= picksNeeded(q) ? values : null;
}

/**
 * How far a question is. T3 lets some stay open. One with some picks but too few is missing the rest, since T3 would
 * drop those without a word. A choice can stand for an empty text, and is an answer all the same.
 */
export function stateOf(q: T3Question, draft: T3Draft | undefined): 'answered' | 'open' | 'missing' {
  const answer = answerTo(q, draft);
  const picked = Boolean(draft?.picks.length);
  if (answer?.length || (answer !== null && picked)) return 'answered';
  return answer !== null || (q.required === false && !picked) ? 'open' : 'missing';
}

/** What T3 gets for the whole form, or null while an answer is missing. */
export function answersFor(questions: readonly T3Question[], drafts: T3Drafts): T3Answers | null {
  const answers: [string, string | string[]][] = [];
  for (const q of questions) {
    const draft = Object.hasOwn(drafts, q.id) ? drafts[q.id] : undefined;
    if (stateOf(q, draft) === 'missing') return null;
    const answer = answerTo(q, draft);
    if (answer !== null) answers.push([q.id, answer]);
  }
  return Object.fromEntries(answers);
}

/** An answer as T3 keeps it, which is a text, a list, or a list inside a record. */
const listed = (answer: unknown): string[] => {
  const values = isRecord(answer) ? answer.answers : answer;
  return (Array.isArray(values) ? values : [values]).filter(isText);
};

/** The answers to a request as one text, whichever form T3 keeps them in. */
export const answersText = (answers: Readonly<Record<string, unknown>>): string => JSON.stringify(Object.keys(answers).sort()
  .map((id) => [id, listed(answers[id])] as const).filter(([, values]) => values.some(Boolean)));

/** Names the answers to a request, so that they can be told apart without being kept. */
export const answersMark = (answers: Readonly<Record<string, unknown>>): string => sha256Hex(answersText(answers));

/** One question with the answer that T3 got to it, in the words of the form. */
export interface ToldAnswer {
  question: string;
  answer: string[];
}

/**
 * What was answered, question by question. One without an answer is left out. `shown`: the same questions in the words
 * that it is told in, where these hide more than the ones that T3 has.
 */
export function toldAnswers(questions: readonly T3Question[], answers: Readonly<Record<string, unknown>>, shown = questions): ToldAnswer[] {
  return questions.flatMap((q, i) => {
    const said = (Object.hasOwn(answers, q.id) ? listed(answers[q.id]) : []).map((value) => {
      const picked = q.options.findIndex((option) => valueOf(option) === value);
      return (picked >= 0 ? shown[i].options[picked].label : value === q.initialAnswer ? shown[i].initialAnswer : null) ?? value;
    }).filter((words) => words.trim());
    return said.length ? [{ question: shown[i].question, answer: said }] : [];
  });
}

/** The whole form as plain text, for a search and wherever a card has no room for the form. */
export const questionsText = (questions: readonly T3Question[]): string => questions.map((q) => [
  headingOf(q), q.question, ...q.options.map((one) => '- ' + [one.label, explanationOf(one)].filter(Boolean).join(': ')),
].filter(Boolean).join('\n')).join('\n\n');
