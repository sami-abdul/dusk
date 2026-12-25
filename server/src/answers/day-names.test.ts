import { expect, it } from 'vitest';
import { namesThisDay } from './day-names.js';

/** A Thursday. */
const WRITTEN_AT = '2026-12-24T12:00:00.000Z';
const names = (words: string, day: string, time: string | null = null) => namesThisDay(words, { day, time }, WRITTEN_AT, 2);

it.each<[string, string, string?]>([
  ['Move to Tuesday next week.', '2026-12-29'], ['the lease can wait until Monday', '2026-12-28'], ['Mon', '2026-12-28'], ['thurs', '2026-12-31'],
  ['Move to 31 Dec.', '2026-12-31'], ['remind me on the 31st', '2026-12-31'], ['12/31', '2026-12-31'], ['2026-12-31', '2026-12-31'], ['2. on the 2nd', '2027-01-02'], ['in January', '2027-01-01'],
  ['the rest I look at tomorrow', '2026-12-25'], ['the day after tomorrow', '2026-12-26'], ['tmrw', '2026-12-25'], ['tommorow', '2026-12-25'], ['on wendesday', '2026-12-30'],
  ['in two weeks', '2027-01-07'], ['at the weekend', '2026-12-26'], ['next week', '2026-12-28'], ['end of the month', '2026-12-31'],
  ['at 5pm', '2026-12-24', '17:00'], ['tomorrow at 9', '2026-12-25', '09:00'], ['in an hour', '2026-12-24', '18:00'],
  ['Den Mietvertrag mache ich am 4. Januar', '2027-01-04'], ['übermorgen', '2026-12-26'], ['in zwei Wochen', '2027-01-07'], ['am Wochenende', '2026-12-26'], ['nächstes Jahr', '2027-01-04'],
  ['Lo demás mañana.', '2026-12-25'], ['lo demas manana', '2026-12-25'], ['en dos días', '2026-12-26'], ['après-demain', '2026-12-26'], ['la semaine prochaine', '2026-12-28'], ['aujourd’hui à 17h', '2026-12-24', '17:00'],
  ['w sobotę', '2026-12-26'], ['i morgon', '2026-12-25'], ['pazartesi', '2026-12-28'], ['kal', '2026-12-25'],
  ['za trzy dni', '2026-12-27'], ['üç gün sonra', '2026-12-27'], ['om en uge', '2026-12-31'], ['en un mes', '2027-01-24'],
  ['passa para sexta', '2027-01-01'], ['na terça', '2026-12-29'],
])('finds the day that "%s" names: %s', (words, day, time) => {
  expect(names(words, day, time)).toBe(true);
});

it.each<[string, string, string?]>([
  ['2. later', '2027-01-02'], ['later', '2026-12-25'], ['soon', '2026-12-25'], ['let me think', '2026-12-25'], ['put it off', '2026-12-25'], ['when I am back', '2026-12-28'], ['after lunch', '2026-12-25'],
  ['the band has to wait until my salary is there', '2026-12-29'], ['another day', '2026-12-25'], ['one of these days', '2026-12-26'], ['some other time', '2026-12-25'],
  // A word or a name can look like a day in another language.
  ['I ask Dana later', '2026-12-25'], ['the main page later', '2026-12-25'], ['transfer the domain later', '2026-12-25'], ['the energy bill later', '2027-01-04'],
  ['später', '2026-12-25'], ['plus tard', '2026-12-25'], ['luego', '2026-12-25'],
  // They name another one, or no time.
  ['Move to Tuesday', '2026-12-30'], ['on Tuesday next week', '2026-12-30'], ['nächste Woche am Dienstag', '2026-12-30'], ['tomorrow', '2026-12-28'], ['tonight', '2026-12-24', '20:00'],
  ['Move to 31 Dec.', '2026-12-30'], ['December 31st', '2026-12-30'], ['am 4. Januar', '2027-01-05'], ['a segunda parte depois', '2026-12-28'],
])('finds none in "%s": %s', (words, day, time) => {
  expect(names(words, day, time)).toBe(false);
});

it('tells the number of the item from a day with the same number', () => {
  const ofFifth = (words: string) => namesThisDay(words, { day: '2027-01-05', time: null }, WRITTEN_AT, 5);
  expect(['on 5th', '5th', '5. on the 5th', '5/1'].filter((words) => !ofFifth(words))).toEqual([]);
  expect(['5. later', '5) later', '5 later', '5: later'].filter(ofFifth)).toEqual([]);
});

it('leaves the day to the plan where the letters are no Latin ones', () => {
  expect([names('завтра', '2026-12-25'), names('明天', '2026-12-25'), names('перенеси demo на завтра', '2026-12-25')]).toEqual([true, true, true]);
});
