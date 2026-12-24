import { answersFor, answersMark, answersText, questionsMark, toldAnswers, type CardQuestion, type T3Drafts, type T3Question, type ToldAnswer } from '@dusk/shared/t3-asks';
import { cutText } from '../long-texts.js';
import { NOT_PENDING } from './asks.js';
import { SIGN_IN_ENDS } from './sign-ins.js';
import type { TriedAnswer } from './tried-answers.js';
import { hide } from './types.js';

/**
 * The questions an agent asks with T3's own form. T3 keeps the words in one entry of the thread, and in another record
 * whether an answer to them is still awaited.
 */

/** A question as its card keeps it. `itemId` names the entry with its words. */
export type KeptQuestion = CardQuestion & { itemId: string };

const maybe = (text: string | null) => (text === null ? null : hide(text));

/** What a card shows of a question: every token in its words is hidden, and the mark names what the agent really asked. */
export function keep(requestId: string, itemId: string, questions: readonly T3Question[]): KeptQuestion {
  return {
    requestId, itemId, mark: questionsMark(requestId, questions),
    questions: questions.map((q) => ({
      ...q, header: hide(q.header), question: hide(q.question), initialAnswer: maybe(q.initialAnswer),
      options: q.options.map(({ label, description, value, preview }) => ({
        label: hide(label), description: hide(description), value: maybe(value), preview: maybe(preview),
      })),
    })),
  };
}

/** What a card says while the words of a question are not known, or are more than it can show. */
export const UNREAD_QUESTION = 'The agent asks something in T3';
/** What a list, a title and an alert have of a question, as it was written: they take the marks out when they show it. The card itself shows every word. */
export const headline = ([first]: readonly T3Question[]): string => cutText(first.question.trim(), 300);

/** The question that a card shows, or null for any other card. */
export function questionOf(card: { metadata: Record<string, unknown> }): KeptQuestion | null {
  const question = card.metadata.t3Question as KeptQuestion | null | undefined;
  return question && Array.isArray(question.questions) ? question : null;
}

/**
 * What was answered, as the card tells it. Tokens are hidden there too. `shown`: the words on the card, where the history
 * reader hid tokens that `hide` does not know.
 */
export const told = (questions: readonly T3Question[], answers: Readonly<Record<string, unknown>>, shown = questions): ToldAnswer[] =>
  toldAnswers(questions, answers, shown).map(({ question, answer }) => ({ question: hide(question), answer: answer.map(hide) }));

/** A token that a reader hid. */
const HIDDEN = /\[masked:[a-z-]+\]/;

/** Whether a text is the one that a reader shows, with something else only where the reader hid a token. */
function shownAs(shown: string, text: string): boolean {
  const [first, ...parts] = shown.split(HIDDEN);
  const last = parts.pop();
  if (last === undefined) return shown === text;
  if (!text.startsWith(first)) return false;
  let at = first.length;
  for (const part of parts) {
    const found = text.indexOf(part, at + 1);
    if (found < 0) return false;
    at = found + part.length;
  }
  return text.length - last.length > at && text.endsWith(last);
}

/**
 * Whether the agent still asks what a card shows. The history reader of this computer hides tokens in its own way, so
 * its cards have no mark of the very words. There each text is compared, but for what is hidden.
 */
export function asksTheSame({ requestId, mark, questions }: CardQuestion, now: readonly T3Question[], byReader: boolean): boolean {
  if (questionsMark(requestId, now) === mark) return true;
  const texts = (all: readonly T3Question[]) => all.flatMap((q) => [q.header, q.question, q.initialAnswer ?? '',
    ...q.options.flatMap((one) => [one.label, one.description, one.value ?? '', one.preview ?? ''])]);
  const rules = (all: readonly T3Question[]) => JSON.stringify(all.map((q) => [q.multiSelect, q.minSelections, q.allowCustomAnswer, q.required,
    q.initialAnswer === null, q.options.map((one) => [one.value === null, one.preview === null])]));
  if (!byReader || rules(questions) !== rules(now)) return false;
  const [shown, asked] = [texts(questions), texts(now)];
  return shown.every((text, i) => shownAs(text, asked[i]));
}

/**
 * What a person chose, by T3's own names of the questions. The card may show a hidden token as a name, or as the text
 * that an answer starts with. A start that nobody touched goes back as the agent wrote it.
 */
export function choicesFor(shown: readonly T3Question[], now: readonly T3Question[], chosen: T3Drafts): T3Drafts {
  return Object.fromEntries(now.flatMap((q, i) => {
    const { id, initialAnswer } = shown[i];
    const draft = Object.hasOwn(chosen, id) ? chosen[id] : null;
    return draft ? [[q.id, { ...draft, own: draft.own !== null && draft.own === initialAnswer ? q.initialAnswer : draft.own }] as const] : [];
  }));
}

/**
 * Whether a person chose now what set out from here before. Another page may have sent something else. `now`: the words
 * that T3 has, where they are known. The card can hide tokens in its own.
 */
export function choseTheSame({ mark, questions }: CardQuestion, earlier: Pick<TriedAnswer, 'mark' | 'drafts' | 'answers'>, chosen: T3Drafts,
  now: readonly T3Question[] = questions): boolean {
  const answers = answersFor(now, choicesFor(questions, now, chosen));
  if (answers && answersMark(answers) === earlier.answers) return true;
  // Two choices can look alike on the card, so the places count and not the words.
  const places = (drafts: T3Drafts) => JSON.stringify(questions.map(({ id }) => {
    const draft = Object.hasOwn(drafts, id) ? drafts[id] : null;
    return [[...draft?.picks ?? []].sort((a, b) => a - b), draft?.own?.trim() || null];
  }));
  return earlier.drafts !== null && earlier.mark === mark && places(earlier.drafts) === places(chosen);
}

/**
 * What still stands for a hidden token in a person's own words, or null. The agent would get that in place of the token.
 * It happens where an answer starts with one and the person changed something next to it.
 */
export function maskIn(shown: readonly T3Question[], chosen: T3Drafts): string | null {
  const typed = shown.map(({ id, initialAnswer }) => (Object.hasOwn(chosen, id) && chosen[id].own !== initialAnswer ? chosen[id].own : null));
  return typed.map((own) => own?.match(HIDDEN)?.[0]).find(Boolean) ?? null;
}

/** How T3 ended a question or an approval without an answer. */
export const REQUEST_ENDS = { expired: 't3_request_expired', cancelled: 't3_request_cancelled' } as const;

/**
 * How a request ended, by the note that its card closes with. `tried`: the answer that set out from here. `shown`: the
 * questions as the history reader shows them. It hides tokens in the answers too, in its own way, so those are compared
 * with what was chosen, but for what is hidden.
 */
export function howItEnded({ status, answers }: { status?: string | null; answers?: Record<string, unknown> | null },
  tried: Pick<TriedAnswer, 'answers' | 'drafts'> | null, shown?: readonly T3Question[]): string {
  if (status === 'expired' || status === 'cancelled') return REQUEST_ENDS[status];
  if (!answers) return NOT_PENDING;
  const sent = shown && tried?.drafts ? answersFor(shown, tried.drafts) : null;
  const isOurs = tried?.answers === answersMark(answers) || (sent !== null && shownAs(answersText(answers), answersText(sent)));
  return isOurs ? 'answered_in_dusk' : 'answered_in_t3';
}

/** The same for a sign-in or a machine to connect, by the state that T3 gives it. */
export function signInEnd(state: string): string {
  return Object.hasOwn(SIGN_IN_ENDS, state) ? SIGN_IN_ENDS[state as keyof typeof SIGN_IN_ENDS] : NOT_PENDING;
}
