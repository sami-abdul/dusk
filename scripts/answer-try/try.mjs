#!/usr/bin/env node
/*
 * Has a real plan read what people answer their agents, in made-up cases, and says how often it was right and how long
 * it took. See `scripts/lib/plan-try.mjs` for how to run it. `after-` stands for what a person writes once they have
 * answered. All names and texts are made up.
 */
import { fromServer, tryPlans } from '../lib/plan-try.mjs';
import { ASKS, CASES, WRITTEN_AT } from './cases.mjs';

const { answerPrompt, answerQuestion, answerSchema, answerValidator, checked, itemsOf } = await fromServer('answers/question.ts');

/** The question of a case, as the app puts it. */
function questionOf({ ask, before = [], settled = {}, words, later = [] }) {
  const { asked: body, items } = ASKS[ask];
  const onCard = items.map((one, at) => ({ itemNumber: at + 1, ask: one.ask, context: one.context, defaultAction: one.default ?? '', hasDefault: one.default !== null }));
  const settledBy = (number) => (typeof settled === 'string' ? settled : settled[number] ?? null);
  return answerQuestion(itemsOf({ items: onCard, summary: body, recommendedDefault: null }).map((one) => ({ ...one, settledBy: settledBy(one.number) })), body, before, words, later, WRITTEN_AT);
}

/** What is wrong with one reading. The first word says how bad it is. */
function judge({ want, asks }, question, reading) {
  const said = checked(question, reading);
  const wrong = [];
  for (const { number, settledBy } of question.items) {
    const { settled, day, time } = said.get(number);
    const [is, wanted] = [[settled, day, time].filter(Boolean).join(' '), want[number] ?? (settledBy === null ? 'open' : 'as it was')];
    if (wanted === 'any' || (wanted === 'open' ? !['yes', 'moved'].includes(settled) : wanted === 'as it was' ? !['again', 'moved'].includes(settled) : is === wanted)) continue;
    // A card with one item was closed at once by the word rules. Only a sure "no" opens it again.
    const what = settled === 'moved' ? 'MOVED' : wanted.startsWith('moved') && is !== 'yes' ? 'not moved' : is === 'again' ? 'opened' : wanted === 'again' ? 'NOT OPENED' : is === 'yes' ? 'CLOSED' : wanted === 'yes' ? 'left open' : 'not sure';
    const quoted = reading.items.find((item) => item.number === number)?.settled === 'yes' && is !== 'yes' ? ', and the words it names are not the person\'s' : '';
    wrong.push(`${what}: ${number} is ${is} and should be ${wanted}${quoted}`);
  }
  if (asks !== undefined && reading.asksBack !== asks) wrong.push(`asks: it says that the person ${reading.asksBack ? 'asks' : 'does not ask'} something back`);
  return wrong;
}

await tryPlans({
  name: 'answer-try', cases: CASES, questionOf, judge,
  asked: (question) => ({ prompt: answerPrompt(question), schema: answerSchema(question), validator: answerValidator(question) }),
  counts: {
    'closed and should not be': 'CLOSED', 'moved and should not be, or to another day': 'MOVED', 'not opened again': 'NOT OPENED', 'not moved': 'not moved',
    'left open': 'left open', 'opened again and should not be': 'opened', 'not sure': 'not sure', 'asks back wrong': 'asks',
  },
});
