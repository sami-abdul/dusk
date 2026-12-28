import type { AskQuestion, PlanAnswer, ThreadMessage } from '../../asks/question.js';
import type { AboutAsk, ReadAskWithPlan } from '../../asks/reader.js';
import type { NotAsked } from '../../services/ask-at-once.js';

/** Made-up conversations, and a plan that says of them what a test wants it to say. */

export type Said = string | [by: ThreadMessage['by'], text: string];
/** One message each ten minutes from 19:00 on the clock of a person in Karachi. */
export const conversation = (...said: Said[]): ThreadMessage[] => said.map((one, index) => {
  const [by, text] = typeof one === 'string' ? ['agent', one] as const : one;
  return { id: `message-${index}`, by, text, at: new Date(Date.UTC(2026, 11, 24, 14, index * 10)).toISOString() };
});

type Item = PlanAnswer['items'][number];
/** The number of the sentence that holds these words, or the numbers from there to the sentence with the others. */
export type At = (words: string, last?: string) => number[];

export const item = (lines: number[], more: Partial<Item> = {}): Item => ({
  kind: 'ask', ask: 'Shall it go on?', about: '', lines, part: '', guesses: [], answers: [], recommends: [], words: false, default: [], brings: [], needed: [], urgency: 'normal', ...more,
});
export const when = ([line, ...more]: number[], day: string, time = '', is: 'by' | 'from' = 'by'): Item['needed'] => [{ is, day, line, time, more }];

/** What a plan answers, written with the words of the sentences and not with their numbers. */
export function answerTo(question: AskQuestion, says: (at: At) => Partial<PlanAnswer> | Item[]): PlanAnswer {
  const placeOf = (start: string, from = 0) => {
    const place = question.sentences.findIndex(({ message, span }, index) => index >= from && message.text.slice(span.start, span.end).includes(start));
    if (place < 0) throw new Error(`no sentence with ${start}`);
    return place;
  };
  const at: At = (start, last = start) => {
    const from = placeOf(start);
    return Array.from({ length: placeOf(last, from) - from + 1 }, (_, index) => from + index + 1);
  };
  const said = says(at);
  return { guesses: [], items: [], finished: [], next: [], title: 'A matter', ...(Array.isArray(said) ? { items: said } : said) };
}

/** A plan that answers when the test says so. */
export function askPlan() {
  const asked: { question: AskQuestion; about: AboutAsk; answer: (answer: { data: PlanAnswer; by: string } | NotAsked) => void }[] = [];
  const readAsk: ReadAskWithPlan = (question, about) => new Promise((answer) => { asked.push({ question, about, answer }); });
  /** Answers the newest question, or the one at this place. */
  const says = (what: ((at: At) => Partial<PlanAnswer> | Item[]) | NotAsked, at = -1) => {
    const { question, answer } = asked.at(at)!;
    answer(typeof what === 'function' ? { data: answerTo(question, what), by: 'Haiku 5.5' } : what);
  };
  return { asked, readAsk, says };
}
