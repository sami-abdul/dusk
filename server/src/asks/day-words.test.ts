import { expect, it } from 'vitest';
import { namesDay } from './day-words.js';

/** Tuesday, 29 December. */
const DAY = '2026-12-29';

it.each([
  'by Tue', 'Move it to Tuesday next week', 'on the 29th', 'by 29 December', '12/29 at noon', 'on 2026-12-29', 'in five days', 'at the end of the month', 'over the weekend', 'tomorrow morning',
  'bis Dienstag', 'am Dienstagabend', 'bis zum 29.12.', 'morgen früh', 'mardi prochain', 'aujourd\u2019hui', "aujourd'hui", 'el martes', 'mañana', 'domani', 'we wtorek', 'zítra', 'во вторник', 'завтра',
  'يوم الثلاثاء', 'מחר', '明天', '周二之前', '火曜までに', '화요일까지', 'kal tak',
])('finds the day in: %s', (words) => { expect(namesDay(words, DAY)).toBe(true); });

it.each([
  'Shall I send the text to Nora?', 'Friday is done, shall I go on?', 'Merge the 2 branches?', 'Pay 1,290.00?', 'Can you sign in at 10:29?', 'It is 29% smaller.', 'May I delete it?', 'Is the sun icon right?',
  'Soll ich die Seite löschen?', '¿Borro todas las páginas?', 'Hai una domanda?', 'Voulez-vous que je continue ?',
])('finds none in: %s', (words) => { expect(namesDay(words, DAY)).toBe(false); });
