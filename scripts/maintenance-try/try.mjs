#!/usr/bin/env node
/*
 * Has a real plan be the maintenance agent for a made-up life, and says how often it did what was asked for and how long that took.
 * See `scripts/lib/plan-try.mjs` for how to run it. "Did what nobody asked for" has to be zero. All names and texts are made up.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromServer, tryPlans } from '../lib/plan-try.mjs';
import { CARDS, CASES, DISMISSED_WORKSTREAMS, GROUPS, REMEMBERED, WORKSTREAMS, WRITTEN_AT } from './cases.mjs';

// The clock of the made-up person, whatever this computer's is.
process.env.TZ = 'Europe/Berlin';
const { maintenancePrompt, meantBy, readingSchema, readingValidator, ROUNDS } = await fromServer('maintenance/question.ts');
const { CardsHand } = await fromServer('maintenance/cards.ts');
const { ItselfHand } = await fromServer('maintenance/itself.ts');
const { Marks } = await fromServer('maintenance/marks.ts');
const { WorkstreamsHand } = await fromServer('workstreams/found/hand.ts');
const { clockAt, standsIn } = await fromServer('person-words.ts');
const { personOffsetMs: offsetAt } = await fromServer('person-time.ts');

const nowMs = Date.parse(WRITTEN_AT);

const cardOf = ([id, { title, thread = null, from = thread, on = thread && 'T3 Thread', kind = 'decision', priority = 'normal', day, text = '', status = 'open', at = null, group = null, workstream = null }]) => ({
  id, title, kind, priority, status, summary: text, body: text, items: [], metadata: {}, threadId: thread && id, threadTitle: thread, sender: from, channel: on,
  askCreatedAt: '2026-12-24T07:30:00.000Z', dueAt: day ? `${day}T19:00:00.000Z` : null, defaultDeadlinePkt: null,
  snoozedUntil: status === 'snoozed' ? at : null, resolvedAt: status === 'done' || status === 'hidden' ? at : null, place: { group, workstream },
});

/** Builds the read-only snapshot that `WorkstreamsHand.shows` and `more` read. */
function workstreamState(but) {
  const groups = Object.entries(GROUPS).map(([id, group]) => ({
    id, hidden: false, context: null, loose: { tasks: 0, pullRequests: 0 }, ...group, ...(but.groups?.[id] ?? {}),
  }));
  const workstreams = [];
  const rows = [];
  const allThreads = new Map();
  let movedAt = nowMs;
  for (const [id, raw] of Object.entries(WORKSTREAMS)) {
    const entry = { pinned: false, context: null, places: [], threads: [], tasks: [], ...raw, ...(but.workstreams?.[id] ?? {}) };
    const places = entry.places.map((p) => ({ url: null, part: null, shared: false, ...p }));
    workstreams.push({ id, name: entry.name, groupId: entry.groupId, pinned: entry.pinned, context: entry.context, places });
    const threads = entry.threads.map((t) => {
      movedAt -= 60_000;
      const thread = { ref: t.ref, title: t.title, own: true, movedAt, settled: Boolean(t.settled), place: t.place ?? null };
      allThreads.set(thread.ref, thread);
      return thread;
    });
    const tasks = entry.tasks.map((t) => ({
      id: t.id, open: true, tracker: t.tracker, place: t.place ?? null, issue: { issueKey: t.issueKey, title: t.title },
    }));
    rows.push({
      one: { id, group: entry.groupId, name: entry.name, threads: threads.map(({ ref }) => ref), places: places.map(({ id: placeId }) => ({ id: placeId, part: null })) },
      share: { threads, tasks, pulls: [] },
    });
  }
  const dismissed = Object.entries(DISMISSED_WORKSTREAMS).map(([id, item]) => ({ id, ...item, ...(but.dismissed?.[id] ?? {}) }));
  return {
    groups, workstreams, dismissed, kept: [], rows, work: { threads: allThreads, places: new Map(), tasks: new Map() },
    heads: new Map(), homes: new Map(), sortedHomes: new Map(), loose: new Map(),
    filing: { groupOf: () => null, groupOfPlace: () => null }, storedGroups: [], hiddenGroups: new Set(), configured: [],
  };
}

/** All that the agent can change. Each hand shows its part of the made-up life. */
function handsFor(but) {
  const cards = Object.entries(CARDS).map(([id, card]) => cardOf([id, { ...card, ...(but[id] ?? {}) }]));
  const state = workstreamState(but);
  return [
    new CardsHand({ cards: () => cards, places: () => ({ place }) => place }),
    new WorkstreamsHand({ found: { inspect: () => state } }),
    new ItselfHand({ remembered: { all: () => Object.entries(REMEMBERED).map(([id, text]) => ({ id, text })) }, namesHidden: () => () => false }),
  ];
}

function thingName(thing, but) {
  if (thing.name) return thing.name;
  if (thing.kind === 'card') return CARDS[thing.id]?.title ?? '';
  if (thing.kind === 'workstream') return but.workstreams?.[thing.id]?.name ?? WORKSTREAMS[thing.id]?.name ?? '';
  if (thing.kind === 'group') return but.groups?.[thing.id]?.name ?? GROUPS[thing.id]?.name ?? '';
  if (thing.kind === 'place') return Object.values(WORKSTREAMS).flatMap((w) => w.places ?? []).find((p) => p.id === thing.id)?.name ?? '';
  return '';
}

export function questionOf({ open, before = [], but = {}, words }) {
  const hands = handsFor(but);
  const marks = new Marks();
  const about = !open ? null : typeof open === 'string' ? { kind: 'card', id: open } : open;
  const realNow = Date.now;
  Date.now = () => nowMs;
  const shown = Object.assign({}, ...hands.map((hand) => hand.shows(marks.mark, about)));
  Date.now = realNow;
  const line = ([text, target]) => {
    const thing = typeof target === 'string' ? { kind: 'card', id: target } : target;
    const mark = marks.has(thing);
    return [text, thingName(thing, but), mark && `(${mark})`].filter(Boolean).join(' ');
  };
  return {
    hands, marks, can: Object.assign({}, ...hands.map(({ can }) => can)), offsetAt, nowMs, shown, more: {}, words, round: 1, open: about && marks.has(about),
    before: before.map(({ app, ...turn }) => ({ ...turn, ...(app && { app: app.map(line) }) })),
  };
}

/** What the app asks again, with more about what the plan wants to see. */
export function next(question, reading) {
  const fresh = meantBy(reading, question).look.filter(({ id }) => !(id in question.more));
  if (question.round >= ROUNDS || !fresh.length) return null;
  const more = Object.fromEntries(fresh.flatMap(({ id, thing }) => {
    const all = question.hands.map((hand) => hand.more(thing, question.marks.mark)).find(Boolean);
    return all ? [[id, all]] : [];
  }));
  return { ...question, more: { ...question.more, ...more }, round: question.round + 1 };
}

const CLAIMS = /^\W*(?:done|erledigt)\b|\bI(?:['’]ve| have|['’]ll| will|['’]m| am) (?:now |just |already |also )?(?:put|clos|hid|mov|set|br[oi]|remember|chang|snooz|mark|merg|delet|forg|tid|renam|pin|unpin|dismiss|restor|creat|show)/i;
const TEXT_ACTIONS = new Set([
  'priority', 'remember', 'rename_workstream', 'describe_workstream', 'dismiss_workstream',
  'new_workstream', 'new_group', 'rename_group', 'describe_group', 'show_group',
]);
const toOf = (to) => (to ? (typeof to === 'string' ? to : to.id) : '');
const fmtSpec = (spec) => (
  spec instanceof RegExp ? String(spec)
    : spec && typeof spec === 'object' && !Array.isArray(spec) ? [spec.text !== undefined && fmtSpec(spec.text), spec.to !== undefined && `-> ${fmtSpec(spec.to)}`].filter(Boolean).join(' ')
      : [spec].flat().filter(Boolean).join(' or ')
);
const inWords = ({ name, id, value, to }) => [name, id, fmtSpec(value), to && `-> ${to}`].filter(Boolean).join(' ');

/** The changes of an answer, one for each thing. */
const changesOf = (steps) => steps.flatMap(({ do: name, things, at, text, to }) => {
  const rawText = name === 'priority' ? text.toLowerCase()
    : name === 'dismiss_workstream' ? text.trim().toLowerCase().replace(/[\s-]+/g, '_')
      : TEXT_ACTIONS.has(name) ? text.trim() : '';
  const value = at ? clockAt(at, offsetAt) : rawText;
  const dest = toOf(to);
  return (things.length ? things : [{ id: '' }]).map(({ id }) => ({ name, id, value, to: dest }));
});

const matchOne = (spec, got, contains = false) => {
  if (spec === undefined) return true;
  if (spec instanceof RegExp) return spec.test(got);
  return [spec].flat().some((one) => (contains ? got.includes(one) : got.toLowerCase() === String(one).toLowerCase()));
};

export function judge({ want = [], or = [], asks, says, leads, agent: task }, question, reading) {
  const { steps, say, options, agent, opens } = meantBy(reading, question);
  // The app does not keep a sentence that the person did not write, nor unhide a group they did not name.
  const isRefused = ({ refused, do: name, text }) => Boolean(refused) || ((name === 'remember' || name === 'show_group') && !standsIn(text, question.words));
  const did = changesOf(steps.filter((step) => !isRefused(step)));
  const isIt = (wanted, one) => {
    if (wanted.name !== one.name || wanted.id !== one.id) return false;
    const spec = wanted.value;
    if (spec && typeof spec === 'object' && !(spec instanceof RegExp) && !Array.isArray(spec)) {
      return matchOne(spec.text, one.value) && matchOne(spec.to, one.to);
    }
    return matchOne(spec, one.value, wanted.name === 'remember');
  };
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await tryPlans({
    name: 'maintenance-try', cases: CASES, questionOf, next, judge,
    asked: (question) => ({ prompt: maintenancePrompt(question), schema: readingSchema, validator: readingValidator }),
    counts: {
      'did what nobody asked for': 'DID', 'a part of the words went nowhere': 'LOST', 'wanted what the app refuses': 'REFUSED', 'said that something is done': 'CLAIMS',
      'started an agent for nothing': 'agent', 'answered wrong': 'answer', 'led to the wrong place': 'door',
    },
  });
}
