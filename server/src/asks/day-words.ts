/** Whether words name a day at all, in the languages that people write to an agent in. */

const LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'sv', 'da', 'nb', 'fi', 'pl', 'cs', 'ro', 'hu', 'tr', 'el', 'ru', 'uk', 'ar', 'he', 'fa', 'ur', 'hi', 'bn', 'id', 'vi', 'zh', 'ja', 'ko'];
const SHORT = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
/** What no calendar lists, and Urdu and Hindi in Latin letters. */
const OTHERS = new RegExp(`(?<!\\p{L})(?:${[
  'tonight', 'overnight', 'morning', 'noon', 'weekend', 'fortnight', 'quarter', 'holidays?', 'christmas', 'new year', 'easter', 'eid', 'ramadan', 'diwali',
  'wochenende', 'feiertage?', 'weihnachten', 'ostern', 'silvester', 'no[eë]l', 'navidad', 'natale', 'natal',
  'kal', 'parson?', 'hafte?', 'mahin[ae]', 'mangal', 'budh', 'jumerat', 'jumm?ah?', 'itwar',
].join('|')})(?!\\p{L})`, 'iu');

/** Languages that change the end of a name: "среда" is "в среду". */
const CHANGING = new Set(['pl', 'cs', 'ro', 'fi', 'el', 'ru', 'uk']);
const escaped = (name: string): string => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Chinese, Japanese and Korean have no space between words, and Arabic and Hebrew write short ones as part of the next. */
const isJoined = (name: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}]/u.test(name);
const plain = (words: string): string => words.normalize('NFKC').toLowerCase().replace(/\u2019/g, "'").trim();
/** A long name can have any ending, such as "Dienstagabend". A short one stands alone. */
function pattern(names: Iterable<string>): RegExp {
  const all = [...new Set([...names].map(plain).filter((name) => name.length > 1))];
  const [joined, apart] = [all.filter(isJoined), all.filter((name) => !isJoined(name))];
  return new RegExp([...joined.map(escaped), `(?<!\\p{L})(?:${apart.map((name) => `${escaped(name)}${name.length > 4 ? '' : '(?!\\p{L})'}`).join('|')})`].join('|'), 'u');
}

/** For each language: its weekdays from Monday on, its months, and what "tomorrow", a day, a week and a month are called. */
const calendars = () => LANGUAGES.map((language) => {
  const named = (options: Intl.DateTimeFormatOptions, dates: number[]) => {
    const format = new Intl.DateTimeFormat(language, { ...options, timeZone: 'UTC' });
    return dates.map((date) => format.format(date)).map((name) => (CHANGING.has(language) && name.length > 4 ? name.slice(0, -1) : name));
  };
  const week = [1, 2, 3, 4, 5, 6, 7].map((date) => Date.UTC(2024, 0, date));
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  return {
    weekdays: [named({ weekday: 'long' }, week).map((name) => name.replace(/曜日$/, '曜')), ...(/^(?:zh|ko)$/.test(language) ? [named({ weekday: 'short' }, week)] : [])],
    // "May I" is no month. With a number beside it the number counts.
    others: [
      ...named({ month: 'long' }, [...Array(12).keys()].map((month) => Date.UTC(2024, month, 1))).filter((name) => name !== 'May'),
      ...[0, 1, 2].map((days) => relative.format(days, 'day')),
      ...(['day', 'week', 'month'] as const).flatMap((unit) => {
        const format = new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' });
        return [1, 2, 5].map((count) => format.format(count));
      }),
    ].map((words) => words.replace(/\p{N}+/gu, '').trim()),
  };
});

let known: { weekdays: RegExp[]; others: RegExp } | undefined;

/** `day`: the one that a plan read in these words, "2026-12-29". A weekday has to be its own, and a date its number. */
export function namesDay(words: string, day: string): boolean {
  if (!known) {
    const all = calendars();
    known = {
      weekdays: SHORT.map((short, index) => pattern([short, ...all.flatMap((one) => one.weekdays.map((names) => names[index]))])), others: pattern(all.flatMap((one) => one.others)),
    };
  }
  const text = plain(words);
  const date = new Date(day);
  const number = date.getUTCDate();
  return known.weekdays[(date.getUTCDay() + 6) % 7].test(text) || new RegExp(`(?<![\\d.,:])0?${number}(?![\\d:%]|[.,]\\d{3})`).test(text) ||
    known.others.test(text) || OTHERS.test(text);
}
