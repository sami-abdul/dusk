import { personToday } from '../person-time.js';

/** Languages in Latin letters whose names for days, weeks and months Node knows, the likeliest first. */
const LANGUAGES = 'en de nl fr es pt it sv da nb fi pl cs sk hu ro sl hr tr id vi hi-Latn'.split(' ');
/** What people write in English besides the names in full. */
const SHORT = {
  weekday: ['sun', 'mon', 'tue tues', 'wed weds', 'thu thur thurs', 'fri', 'sat'],
  month: ['jan', 'feb', 'mar', 'apr', '', 'jun', 'jul', 'aug', 'sep sept', 'oct', 'nov', 'dec'],
  ahead: ['', 'tmrw tmr', ''], span: 'day days week weekend month year hour minute',
};
/** Hours in Danish, days in Croatian and months in Romanian, which are words or first names in English. */
const ALSO_ELSE = new Set(['time', 'timer', 'dana', 'luna']);
/** Names for a day, a week and a month that are short. Some are other words elsewhere, so these count only with a word beside them. */
const SHORT_SPAN: Partial<Record<string, string>> = {
  nl: 'over een dag', es: 'un mes|mes que', pt: 'um mes|mes que', sv: 'om en dag', da: 'om en dag|en uge', nb: 'om en dag|en uke',
  pl: 'dni', cs: 'dny|dni', sk: 'dni', sl: 'dni', hu: 'nap mulva', tr: 'gun sonra|gun icinde',
};
/** What stands before a weekday in Portuguese when people leave out its "-feira". By itself most of them are the number of something. */
const BEFORE_WEEKDAY = ['na', 'nesta', 'esta', 'para', 'ate', 'proxima'];
const withoutFeira = (weekday: string) => (weekday.endsWith('-feira') ? BEFORE_WEEKDAY.map((word) => `|${word} ${weekday.slice(0, -6)}`).join('') : '');
/** They speak of days and name none. */
const NO_DAY = / (?:some|one|any|an?other|other|these) days?(?= )/g;

interface Names {
  /** From Sunday on. */
  weekday: string[][];
  month: string[][];
  /** Today, tomorrow and the day after it. */
  ahead: string[][];
  /** A day, a week, a month, an hour, and "next week". How many of them is left to the plan. */
  span: string[];
}

/** A text as its words, in small letters without accents: many people leave these out. */
const plain = (text: string) => ` ${text.normalize('NFKC').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const listOf = (length: number, of: (index: number) => string) => Array.from({ length }, (_, index) => of(index).split('|').map((name) => plain(name).trim()).filter(Boolean));

const known = new Map<string, Names>();
function namesIn(language: string): Names {
  const names = known.get(language) ?? read(language);
  known.set(language, names);
  return names;
}

function read(language: string): Names {
  const dates = new Intl.DateTimeFormat(language, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  const [near, far] = (['auto', 'always'] as const).map((numeric) => new Intl.RelativeTimeFormat(language, { numeric }));
  const part = (type: 'weekday' | 'month', month: number, day: number) => dates.formatToParts(Date.UTC(2026, month, day)).find((one) => one.type === type)?.value ?? '';
  const counted = (['day', 'week', 'month', 'hour'] as const).map((unit) => new Set([1, 2, 5].flatMap((count) => far.formatToParts(count, unit))
    .filter(({ type }) => type === 'literal').flatMap(({ value }) => plain(value).trim().split(' '))));
  // "in" stands before each of them.
  const units = counted.flatMap((words) => [...words].filter((word) => word.length > 3 && !ALSO_ELSE.has(word) && !counted.every((others) => others.has(word))));
  const isEnglish = language === 'en';
  const short = (names: readonly string[], index: number) => (isEnglish ? `|${names[index].replaceAll(' ', '|')}` : '');
  return {
    weekday: listOf(7, (index) => part('weekday', 0, 4 + index) + withoutFeira(part('weekday', 0, 4 + index)) + short(SHORT.weekday, index)),
    month: listOf(12, (index) => part('month', index, 4) + short(SHORT.month, index)),
    // Some languages say "the coming tomorrow", and people only the last word.
    ahead: listOf(3, (index) => `${near.format(index, 'day')}|${near.format(index, 'day').split(' ').at(-1)!}${short(SHORT.ahead, index)}`),
    span: [...units, ...(['week', 'month', 'year'] as const).map((unit) => plain(near.format(1, unit)).trim()), ...(isEnglish ? SHORT.span.split(' ') : []),
      ...(SHORT_SPAN[language]?.split('|') ?? [])],
  };
}

/** A short name has to stand alone. Behind a longer one there can be more, and its last vowel can change: "sobota", "w sobotę". */
const holds = (text: string, names: readonly string[], short = 4) => names.some((name) =>
  text.includes(name.length > short ? ` ${stemOf(name, short)}` : ` ${name} `));
const stemOf = (name: string, short = 4) => (name.length > short + 1 ? name.replace(/[aeiouy]$/, '') : name);

const lettersOf = (word: string) => word[0] + [...new Set(word)].sort().join('');
/** "Wendesday" and "tommorow" have the letters of the right word, in another order or number. */
const isMistyped = (text: string, names: readonly string[]) => text.split(' ').some((word) => word.length > 5 && names.some((name) => name.length > 5 && lettersOf(name) === lettersOf(word)));

/** Whether the month stands beside the number of a day, as in "31 Dec". */
const isInDate = (text: string, month: readonly string[]) => month.some((name) =>
  new RegExp(` \\d{1,2}(?:st|nd|rd|th)? (?:(?:of|de) )?${stemOf(name)}| ${stemOf(name)}[a-z]* \\d{1,2}(?:st|nd|rd|th)? `).test(text));

/**
 * Whether the words of a person name this day: its weekday, its month, its number, how far away it is, or the time when it is near.
 * A plan can give any day for "later", and one that nobody named is made up. Where other letters than Latin ones are among them, the
 * plan has the say. `number` is the one of the item, which can stand before the words.
 */
export function namesThisDay(words: string, { day, time }: { day: string; time: string | null }, writtenAt: string, number: number): boolean {
  // "5." is the number of the item, and "5th" is a day.
  const text = plain(words.replace(new RegExp(`^\\W{0,3}${number}(?:[.,):-](?!\\d)|(?=\\s|$))`), ' ')).replace(NO_DAY, ' ');
  const date = new Date(`${day}T12:00:00Z`);
  const ahead = Math.round((Date.parse(day) - Date.parse(personToday(new Date(writtenAt)))) / 86_400_000);
  const hour = time && ahead < 2 ? Number(time.slice(0, 2)) : null;
  const numbers = [date.getUTCDate(), ...(hour === null ? [] : [hour, hour % 12 || 12])];
  if ((text.match(/\d+/g) ?? []).some((one) => numbers.includes(Number(one)))) return true;
  for (const language of LANGUAGES) {
    const names = namesIn(language);
    const [weekday, month] = [names.weekday[date.getUTCDay()], names.month[date.getUTCMonth()]];
    // "The day after tomorrow" has the word for tomorrow in it.
    const near = [...names.ahead[ahead] ?? [], ...(ahead === 2 ? names.ahead[1] : [])];
    if (holds(text, weekday, 3) || holds(text, near)) return true;
    // Its own number is not there, so "31 Dec" is another day of the same month.
    if (holds(text, month)) return !isInDate(text, month);
    if (language === 'en' && isMistyped(text, [...weekday, ...near, ...month])) return true;
    // "Tuesday next week" is no Wednesday.
    if (names.weekday.some(([inFull]) => holds(text, [inFull], 3))) return false;
    if (holds(text, names.span)) return true;
  }
  return /(?!\p{Script=Latin})\p{L}/u.test(words);
}
