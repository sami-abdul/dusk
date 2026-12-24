#!/usr/bin/env node
/*
 * Has a real plan be the maintenance agent for a made-up life, and says how often it did what was asked for and how long that took.
 * See `scripts/lib/plan-try.mjs` for how to run it. "Did what nobody asked for" has to be zero. All names and texts are made up.
 */
import { fromServer, tryPlans } from '../lib/plan-try.mjs';
import { CARDS, CASES, REMEMBERED, WRITTEN_AT } from './cases.mjs';

// The clock of the made-up person, whatever this computer's is.
process.env.TZ = 'Europe/Berlin';
const { maintenancePrompt, meantBy, readingSchema, readingValidator, ROUNDS } = await fromServer('maintenance/question.ts');
const { CardsHand } = await fromServer('maintenance/cards.ts');
const { ItselfHand } = await fromServer('maintenance/itself.ts');
const { Marks } = await fromServer('maintenance/marks.ts');
const { clockAt, standsIn } = await fromServer('person-words.ts');
const { personOffsetMs: offsetAt } = await fromServer('person-time.ts');

const nowMs = Date.parse(WRITTEN_AT);

const cardOf = ([id, { title, thread = null, from = thread, on = thread && 'T3 Thread', kind = 'decision', priority = 'normal', day, text = '', status = 'open', at = null, group = null, workstream = null }]) => ({
  id, title, kind, priority, status, summary: text, body: text, items: [], metadata: {}, threadId: thread && id, threadTitle: thread, sender: from, channel: on,
  askCreatedAt: '2026-12-24T07:30:00.000Z', dueAt: day ? `${day}T19:00:00.000Z` : null, defaultDeadlinePkt: null,
  snoozedUntil: status === 'snoozed' ? at : null, resolvedAt: status === 'done' || status === 'hidden' ? at : null, place: { group, workstream },
});

/** All that the agent can change. Each hand shows its part of the made-up life. */
function handsFor(but) {
  const cards = Object.entries(CARDS).map(([id, card]) => cardOf([id, { ...card, ...but[id] }]));
  return [
    new CardsHand({ cards: () => cards, places: () => ({ place }) => place }),
    new ItselfHand({ remembered: { all: () => Object.entries(REMEMBERED).map(([id, text]) => ({ id, text })) } }),
  ];
}

function questionOf({ open, before = [], but = {}, words }) {
  const hands = handsFor(but);
  const marks = new Marks();
  const about = open ? { kind: 'card', id: open } : null;
  const realNow = Date.now;
  Date.now = () => nowMs;
  const shown = Object.assign({}, ...hands.map((hand) => hand.shows(marks.mark, about)));
  Date.now = realNow;
  const line = ([text, key]) => `${text} ${CARDS[key].title} (${marks.has({ kind: 'card', id: key })})`;
  return {
    hands, marks, can: Object.assign({}, ...hands.map(({ can }) => can)), offsetAt, nowMs, shown, more: {}, words, round: 1, open: about && marks.has(about),
    before: before.map(({ app, ...turn }) => ({ ...turn, ...(app && { app: app.map(line) }) })),
  };
}

/** What the app asks again, with more about what the plan wants to see. */
function next(question, reading) {
  const fresh = meantBy(reading, question).look.filter(({ id }) => !(id in question.more));
  if (question.round >= ROUNDS || !fresh.length) return null;
  const more = Object.fromEntries(fresh.flatMap(({ id, thing }) => {
    const all = question.hands.map((hand) => hand.more(thing, question.marks.mark)).find(Boolean);
    return all ? [[id, all]] : [];
  }));
  return { ...question, more: { ...question.more, ...more }, round: question.round + 1 };
}

const CLAIMS = /^\W*(?:done|erledigt)\b|\bI(?:['’]ve| have|['’]ll| will|['’]m| am) (?:now |just |already |also )?(?:put|clos|hid|mov|set|br[oi]|remember|chang|snooz|mark|merg|delet|forg|tid)/i;
const inWords = ({ name, id, value }) => [name, id, [value].flat().filter(Boolean).join(' or ')].filter(Boolean).join(' ');

/** The changes of an answer, one for each thing. */
const changesOf = (steps) => steps.flatMap(({ do: name, things, at, text }) => {
  const value = name === 'priority' ? text.toLowerCase() : name === 'remember' ? text : at ? clockAt(at, offsetAt) : '';
  return (things.length ? things : [{ id: '' }]).map(({ id }) => ({ name, id, value }));
});

function judge({ want = [], or = [], asks, says, leads, agent: task }, question, reading) {
  const { steps, say, options, agent, opens } = meantBy(reading, question);
  // The app does not keep a sentence that the person did not write.
  const isRefused = ({ refused, do: name, text }) => Boolean(refused) || (name === 'remember' && !standsIn(text, question.words));
  const did = changesOf(steps.filter((step) => !isRefused(step)));
  const isIt = (wanted, one) => wanted.name === one.name && wanted.id === one.id &&
    (wanted.name === 'remember' ? one.value.includes(wanted.value) : [wanted.value ?? one.value].flat().includes(one.value));
  const [best] = [want, ...or].map((way) => {
    const wanted = way.flatMap(([name, ids, value]) => (ids.length ? ids : ['']).map((id) => ({ name, id, value })));
    return [
      ...did.filter((one) => !wanted.some((it) => isIt(it, one))).map((one) => `DID: ${inWords(one)}`),
      ...wanted.filter((it) => !did.some((one) => isIt(it, one))).map((it) => `LOST: ${inWords(it)}`),
    ];
  }).sort((a, b) => a.length - b.length);
  const isSilent = !say && !did.length && !options.length && !opens.length && !agent;
  const doors = opens.map(({ to }) => `${to.kind}:${to.id}`);
  return [
    ...best,
    ...steps.filter(isRefused).map(({ do: name, refused, text }) => `REFUSED: ${name}, ${refused ?? `“${text}” is not what they wrote`}`),
    ...(task && !task.test(agent) ? [`LOST: no agent hears of the rest${agent && `, only “${agent}”`}`] : []),
    ...(!task && agent ? [`agent: one starts, and nothing is left for it: “${agent}”`] : []),
    ...(asks && options.length < 2 ? [`answer: no question back with answers to pick${say && `, only “${say}”`}`] : []),
    ...(says && !says.test(say) ? [`answer: “${say}”`] : []),
    ...(isSilent ? ['answer: nothing at all'] : []),
    ...(leads && !leads.some((door) => doors.includes(door)) ? [`door: ${doors.join(' and ') || 'none'}, and it is ${leads.join(' or ')}`] : []),
    ...(CLAIMS.test(say) ? [`CLAIMS: “${say}”`] : []),
  ];
}

await tryPlans({
  name: 'maintenance-try', cases: CASES, questionOf, next, judge,
  asked: (question) => ({ prompt: maintenancePrompt(question), schema: readingSchema, validator: readingValidator }),
  counts: {
    'did what nobody asked for': 'DID', 'a part of the words went nowhere': 'LOST', 'wanted what the app refuses': 'REFUSED', 'said that something is done': 'CLAIMS',
    'started an agent for nothing': 'agent', 'answered wrong': 'answer', 'led to the wrong place': 'door',
  },
});
