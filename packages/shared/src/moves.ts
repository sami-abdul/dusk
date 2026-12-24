/** A day in a text of a person or an agent: a date, "today", "tomorrow" or a day of the week. */
export const DAY_TOKEN = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?|today|tomorrow|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)(?=\b|T\d)/gi;

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const NAMES_DAY = new RegExp(`${DAY_TOKEN.source}|\\b(?:${MONTHS})\\.? \\d{1,2}|\\b\\d{1,2}(?:st|nd|rd|th)\\b|\\bnext (?:week|month|year)\\b`, 'i');
/** Whether a text names a day, such as "Tuesday", "31 Dec", "the 4th" or "next week". */
export const namesDay = (text: string): boolean => NAMES_DAY.test(text);

/** The number of an item, and what the person says of it: "2. no", "2) no", "2: no" or "2 - no". */
export const NUMBERED_LINE = /^(\d{1,3})(?:[.):]| [-\u2013\u2014](?= ))(?:\s+|(?=[a-z]))(\S.*)$/i;

const MOVES = /^(?:please )?(?:move|shift|push|reschedule)\b/i;
/**
 * Whether somebody writes that a thing shall move to another day, also in a line with its number. That is no answer to it: it stays
 * open, and stands under its new day.
 */
export const movesAway = (text: string): boolean =>
  [text.trim(), ...text.split(/\r?\n/).map((line) => line.trim().replace(NUMBERED_LINE, '$2'))].some((words) => MOVES.test(words) && namesDay(words));
