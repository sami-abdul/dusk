/** A day in a text of a person or an agent: a date, "today", "tomorrow" or a day of the week. */
export const DAY_TOKEN = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?|today|tomorrow|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)(?=\b|T\d)/gi;

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const NAMES_DAY = new RegExp(`${DAY_TOKEN.source}|\\b(?:${MONTHS})\\.? \\d{1,2}|\\b\\d{1,2}(?:st|nd|rd|th)\\b|\\bnext (?:week|month|year)\\b`, 'i');
/** Whether a text names a day, such as "Tuesday", "31 Dec", "the 4th" or "next week". */
export const namesDay = (text: string): boolean => NAMES_DAY.test(text);

/** The number of an item, and what the person says of it: "2. no", "2) no", "2: no" or "2 - no". */
export const NUMBERED_LINE = /^(\d{1,3})(?:[.):]| [-\u2013\u2014](?= ))(?:\s+|(?=[a-z]))(\S.*)$/i;

/**
 * A note replaces a button only on a card with several questions and a unique number. When reading the thread, a
 * numbered line can also name the only question left on this computer.
 */
export function numberedAnswer(line: string, shown: readonly (number | null)[], source: 'note' | 'thread'): { index: number; words: string } | null {
  if (source === 'note' && shown.length < 2) return null;
  const match = NUMBERED_LINE.exec(line.trim());
  if (!match) return null;
  const number = Number(match[1]);
  const index = shown.indexOf(number);
  return index < 0 || shown.lastIndexOf(number) !== index ? null : { index, words: match[2] };
}

const MOVES = /^(?:please )?(?:move|shift|push|reschedule)\b/i;
const linesOf = (text: string) => text.split(/\r?\n/).map((line) => line.trim().replace(NUMBERED_LINE, '$2'));
const moves = (words: string) => MOVES.test(words) && namesDay(words);
/**
 * Whether somebody writes that a thing shall move to another day, also in a line with its number. That is no answer to it: it stays
 * open, and stands under its new day.
 */
export const movesAway = (text: string): boolean => [text.trim(), ...linesOf(text)].some(moves);

/** Moves "it" to a day, and says nothing else. The day stands in the first group. */
export const MOVES_IT = /^(?:please )?(?:move|shift|push|reschedule)(?: (?:it|this|that|these|them|both|all))? (?:to|until|till) (\S.{2,30}?)[\s.!]*$/i;
/** The line that says no more than "Move it to Tuesday". It is about what it stands beside. Null when there is none. */
export const lineThatMovesIt = (text: string): string | null => linesOf(text).find((line) => namesDay(MOVES_IT.exec(line)?.[1] ?? '')) ?? null;

/**
 * Whether words that somebody types on an item itself move that item. An answer to it can move something else in a later line. A move
 * can also have its day in the line below it.
 */
export const movesItem = (text: string): boolean =>
  moves(linesOf(text.trim())[0]) || lineThatMovesIt(text) !== null || (moves(text.trim()) && !linesOf(text).some(moves));

/** Whether words speak of a move, with a day or without. "Not now" only puts something off. */
export const speaksOfMove = (text: string): boolean => linesOf(text).some((line) => MOVES.test(line));

/** The words that move something, for whoever wonders later why it did not go: the first such line, or all from where the move begins. */
export const movingWords = (text: string): string => {
  const lines = linesOf(text);
  const from = lines.findIndex((line) => MOVES.test(line));
  return lines.find(moves) ?? (from < 0 ? text : lines.slice(from).join('\n')).trim();
};
