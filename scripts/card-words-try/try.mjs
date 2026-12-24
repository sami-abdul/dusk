#!/usr/bin/env node
/*
 * Has a real plan read what people type on a card that no thread waits behind, in made-up cases, and says how often it did what
 * was asked for and how long that took. See `scripts/lib/plan-try.mjs` for how to run it. "Did what nobody asked for" has to be
 * zero. All names and texts are made up.
 */
import { fromServer, tryPlans } from '../lib/plan-try.mjs';
import { CARDS, CASES, WRITTEN_AT } from './cases.mjs';

// The clock of the made-up person, whatever this computer's is.
process.env.TZ = 'Europe/Berlin';
const { cardOrderPrompt, cardOrderSchema, cardOrderValidator, cardQuestion, orderOf } = await fromServer('requests/card-order.ts');
const { personOffsetMs } = await fromServer('person-time.ts');

const now = Date.parse(WRITTEN_AT);
const questionOf = ({ card, words }) => {
  const { tasks = [], title = '', channel = null, priority } = CARDS[card];
  return cardQuestion({ title, channel, priority }, tasks, words, now);
};

/** What the app would do with the card. A plan's answer that does not hold is an order for an agent. */
function doneWith(question, reading) {
  const order = orderOf(question, reading, now);
  if (!order) return { does: [], agent: true };
  const until = order.until && new Date(Date.parse(order.until) + personOffsetMs(Date.parse(order.until))).toISOString().slice(0, 16);
  return { does: [...(order.to ? [until ? `later ${until}` : order.to] : []), ...(order.priority ? [order.priority] : [])], agent: order.needsAgent };
}

function judge({ want, agent: wanted }, question, reading) {
  const { does, agent } = doneWith(question, reading);
  const allowed = [want].flat();
  const wrong = [];
  for (const one of does) if (!allowed.includes(one)) wrong.push(`DID: ${one}, and ${allowed.join(' or ')} was asked for`);
  if (!does.length && !allowed.includes('nothing')) wrong.push(`left: nothing was done, and ${allowed.join(' or ')} was asked for`);
  if (wanted === true && !agent) wrong.push('LOST: no agent hears of the rest');
  if (wanted === false && agent) wrong.push('agent: one starts, and nothing is left for it');
  return wrong;
}

await tryPlans({
  name: 'card-words-try', cases: CASES, questionOf, judge,
  asked: (question) => ({ prompt: cardOrderPrompt(question), schema: cardOrderSchema, validator: cardOrderValidator }),
  counts: { 'did what nobody asked for': 'DID', 'a part of the words went nowhere': 'LOST', 'left to an agent what the app can do': 'left', 'started an agent for nothing': 'agent' },
});
