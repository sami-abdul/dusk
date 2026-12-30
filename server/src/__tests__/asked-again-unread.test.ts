import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerQuestion, AnswerReading } from '../answers/question.js';
import { hashReplyText } from '../collectors/t3.js';
import { createApp } from '../index.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { forAsk, replyIds } from '../t3-host/reply-ids.js';
import type { InboxCard } from '../types.js';
import { dayIn, LAST, TUESDAY } from './fixtures/answers.js';
import { changedLists, checkLater, checkRepeat, movedTo, original, queuedReply, repeats } from './fixtures/repeated-questions.js';
import { createHarness } from './fixtures/inbox-harness.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-12-24',
  collectLinearTrackers: vi.fn(async () => ({ items: [], error: null })),
  collectPlaneTrackers: vi.fn(async () => ({ items: [], error: null })),
}));
/** The cards that rang, by what they are called for an alert. */
const rang = vi.hoisted(() => ({ keys: new Set<string>(), titles: [] as string[], asks: [] as (string | null)[] }));
vi.mock('../services/push.js', async (original) => {
  const { pushKey } = await original<typeof import('../services/push.js')>();
  class PushService {
    getPublicKey() { return null; }
    wouldNotify(card: InboxCard) { return !rang.keys.has(pushKey(card)); }
    async notifyForCard(card: InboxCard) {
      if (rang.keys.has(pushKey(card))) return false;
      rang.keys.add(pushKey(card));
      rang.titles.push(card.title);
      rang.asks.push(card.askMessageId ?? null);
      return true;
    }
  }
  return { pushKey, PushService };
});

/** Dusk as it was when it showed a list below "Needs operator:" as one question. */
const older = vi.hoisted(() => ({ is: false, stops: false }));
vi.mock('../collectors/closing-lines.js', async (original) => {
  const now = await original<typeof import('../collectors/closing-lines.js')>();
  const { asBefore, untilTheGap } = await import('./fixtures/older-lists.js');
  return {
    ...now,
    readClosingPairs: (...args: Parameters<typeof now.readClosingPairs>) =>
      (older.stops ? untilTheGap(now) : older.is ? asBefore(now) : now.readClosingPairs)(...args),
  };
});

const PARTS = 'Reply "accept A, B and C", or "no" to any one of them.';
const VENUE = 'Which venue for Friday, the mill or the barn?';
const MENU = 'Which menu for the dinner, fish or pasta?';
const LABEL = 'Which label colour, red or blue?';
const BAND = 'Which band, jazz or swing?';
const FIVE = [PARTS, VENUE, MENU, LABEL, BAND];
const HALL = 'Cancel the booking of the old hall?';

let t3: ReturnType<typeof createHarness>;
let server: Awaited<ReturnType<typeof createApp>>;
let last: number;
let count: number;
/** What the made-up plan says that these words settle, and open again. It is unsure of words that are not named here. */
let settles: Map<string, string[]>;
const SECOND = 'Wait, what does the fish cost?';
const opensAgain = new Map([[SECOND, [MENU]]]);
/** The days that it reads for these items, with the words that move them there. */
let moves: Record<string, { words: string; day: string; time?: string }>;
/** Words that it gives no answer to. */
let fails: string | null;
/** What was put to it, and what holds its answer back. */
let read: AnswerQuestion[];
let hold: Promise<void> | null;

/** The next moment: after all that happened before it, and before all that happens after it. */
async function now(): Promise<string> {
  last = Math.max(last + 1, Date.now());
  while (Date.now() <= last) await new Promise((resolve) => { setTimeout(resolve, 1); });
  return new Date(last).toISOString();
}

/** The reader notices a change of the database by the time of its file. */
function changed() {
  const { mtimeMs } = fs.statSync(t3.file('statev2.sqlite'));
  fs.utimesSync(t3.file('statev2.sqlite'), new Date(mtimeMs + 5000), new Date(mtimeMs + 5000));
}

const next = (what: string) => `${what}-${count += 1}`;
interface Run { status: string; at: string; startedAt: string | null; message: string; held?: boolean }
const runs = new Map<string, Run>();
function setRun(id: string, to: Partial<Run>, completedAt: string | null = null) {
  const run = { ...{ status: 'queued', at: '', startedAt: null, message: '' }, ...runs.get(id), ...to };
  runs.set(id, run);
  t3.seedRun(id, 'th-1', run.status, run.at, completedAt, { userMessageId: run.message, startedAt: run.startedAt, completedAt, ...(run.held ? { queueHeld: true } : {}) });
  changed();
}

/** What T3 calls an answer from a card of the inbox on another computer. One from before this version does not name its ask. */
const fromThere = (askMessageId?: string | null) => {
  const ids = replyIds('reply', next('press'));
  return (askMessageId ? forAsk(ids, askMessageId) : ids).messageId;
};

/** A run of the agent that goes on, or one that waits. Returns the names of the run and of the message that began it. */
async function sends(text: string, { by = 'user', waits = false, id = next('m') } = {}) {
  const at = await now();
  const [run, message] = [next('run'), id];
  t3.seedMessage(message, 'th-1', 'user', text, at, { createdBy: by, runId: run });
  setRun(run, { status: waits ? 'queued' : 'running', at, startedAt: waits ? null : at, message });
  return { run, message, text, at };
}
type Sent = Awaited<ReturnType<typeof sends>>;

const block = (items: string[]) =>
  `NEEDS YOU\nNeeds operator: ${items.length === 1 ? items[0] : items.map((ask, i) => `${i + 1}. ${ask}`).join(' ')}\nDefault: none`;

const agent = {
  /** The agent says this at the end of its run. */
  async ends(run: string, text: string) {
    const message = next('m');
    t3.seedMessage(message, 'th-1', 'assistant', text, await now(), { runId: run });
    setRun(run, { status: 'completed' }, await now());
    return message;
  },
  asks: (run: string, items: string[], text = 'Here is where it stands.') => agent.ends(run, `${text}\n\n${block(items)}`),
  done: (run: string) => agent.ends(run, 'All set.\n\nDONE\nNeeds operator: none\nDefault: none'),
};
const queue = {
  /** T3 begins on what waited. */
  begins: async ({ run }: Sent) => setRun(run, { status: 'running', startedAt: await now() }),
  /** The person takes it out of the queue again. */
  drops: async ({ run }: Sent) => setRun(run, { status: 'cancelled' }, await now()),
  /** T3 cannot start the agent. */
  fails: async ({ run }: Sent) => setRun(run, { status: 'failed' }, await now()),
  /** T3 was started anew before the agent began on it. */
  stops: async ({ run }: Sent) => setRun(run, { status: 'interrupted' }, await now()),
  /** T3 has no such run any more. */
  loses: async ({ run }: Sent) => setRun(run, { status: 'deleted' }, await now()),
  /** T3 holds it back, since the run before it failed or was stopped. */
  async holds({ run }: Sent) { setRun(run, { held: true }); },
  /** The person changes it while it waits. T3 keeps the time at which they first wrote it. */
  async changes({ run, message, at }: Sent, text: string) {
    t3.seedMessage(message, 'th-1', 'user', text, at, { createdBy: 'user', runId: run, updatedAt: await now() });
    changed();
  },
  /** It goes into the run that is under way. The run it waited for is over then. */
  async joins({ run, message, text, at }: Sent, into: string) {
    t3.seedMessage(message, 'th-1', 'user', text, at, { createdBy: 'user', runId: into, inputIntent: 'promoted_queued_to_steer' });
    setRun(run, { status: 'cancelled' }, await now());
  },
};

const plan = async (question: AnswerQuestion): Promise<AnswerReading | null> => {
  read.push(question);
  await hold;
  if (question.words === fails) return null;
  const settled = settles.get(question.words);
  return {
    items: question.items.map(({ number, ask, settledBy }) => {
      if (settled?.includes(ask)) return { number, settled: 'yes', words: question.words };
      if (moves[ask] && question.words.includes(moves[ask].words)) return { number, settled: 'moved', time: '', ...moves[ask] };
      if (settledBy !== null) return { number, settled: opensAgain.get(question.words)?.includes(ask) ? 'open_again' : 'unsure', words: '' };
      return { number, settled: settled || opensAgain.has(question.words) ? 'no' : 'unsure', words: '' };
    }),
    asksBack: question.words.endsWith('?'),
  };
};

const all = () => (['open', 'snoozed', 'done', 'hidden'] as const).flatMap((status) => server.store.listCards(status));
const open = () => server.store.listCards('open');
/** What is open, and what of it is settled with which words. */
const shown = () => open().map((card) => {
  const { items } = extractDecisionProgress(card);
  return {
    open: card.items.filter((_, i) => !items[i]).map(({ ask }) => ask),
    settled: Object.fromEntries(Object.entries(items).map(([i, { text }]) => [card.items[Number(i)].ask, text])),
  };
});
/** T3 is read, what the person wrote is read, and what comes of it is on the list. */
async function sync() {
  await server.sync.syncNow(true);
  await vi.waitFor(() => { expect(all().filter((card) => server.sync.answers!.readingOf(card))).toEqual([]); }, { timeout: 5_000 });
  await server.sync.syncNow(true);
}
/** The person closes a card by hand, or opens it again. */
async function sets(card: InboxCard, status: 'open' | 'done' | 'hidden') {
  const res = await server.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/status`, payload: { status } });
  expect(res.statusCode, res.body).toBe(200);
}
/** The person opens the card again that their words had closed. */
const undo = () => sets(server.store.listCards('done').find((one) => one.metadata.closedByWords)!, 'open');
/** What the person sends from the only card, or from this one. T3 has it wait while the agent is at work. */
async function fromCard(way: 'reply' | 'decide', payload: object, { waits = true, card = open()[0] } = {}): Promise<Sent> {
  let sent: Sent | null = null;
  vi.spyOn(server.environments, 'localReply').mockImplementationOnce(async (_threadId, text) => {
    sent = await sends(text, { waits });
    return { ok: true, stdout: JSON.stringify({ messageId: sent.message, runId: sent.run }), stderr: '' };
  });
  const res = await server.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/${way}`, payload });
  expect(res.statusCode, res.body).toBe(200);
  return sent!;
}
/** The person answers in their own words. */
const answers = (message: string) => fromCard('reply', { message });
/** The person picks something for one item. */
const presses = (ask: string, overrideText: string) => fromCard('decide', {
  decisions: [{ index: open()[0].items.findIndex((item) => item.ask === ask), choice: 'override', overrideText, expectedAsk: ask }] });

async function opens({ reads = true } = {}) {
  server = await createApp({
    dbPath: t3.file('dusk.sqlite'), disableTimer: true, configOverride: t3.config, uploadsDir: t3.dir, ...(reads ? { readAnswer: plan } : {}),
  });
  await sync();
}
/** An inbox that has read a thread whose agent asks these. */
async function start(items = FIVE, { reads = true } = {}) {
  const { run } = await sends('Plan the Friday evening.');
  await agent.asks(run, items);
  await opens({ reads });
}

beforeEach(async () => {
  last = Date.now() - 60_000;
  count = 0;
  settles = new Map([['accept on all', [PARTS]]]);
  moves = {};
  fails = null;
  read = [];
  hold = null;
  runs.clear();
  rang.keys.clear();
  rang.titles = [];
  rang.asks = [];
  t3 = createHarness();
  t3.seedThread('th-1');
});

afterEach(async () => {
  await server.app.close();
  t3.cleanup();
  vi.restoreAllMocks();
});

const FOUR = FIVE.slice(1);
const SETTLED = [{ open: FOUR, settled: { [PARTS]: 'accept on all' } }];
const UNSETTLED = [{ open: FIVE, settled: {} }];

/** The person writes while the agent is at work: on the card, or in T3. */
const WAYS: [string, (text: string) => Promise<Sent>][] = [['on the card', (text) => answers(text)], ['in T3', (text) => sends(text, { waits: true })]];

describe('an ask that the agent repeats before it has the answer', { timeout: 60_000 }, () => {
  /** The agent works on something else. The person writes meanwhile, and `repeats` ends that run with the same items. */
  async function meanwhile(write: (text: string) => Promise<Sent>, { words = 'accept on all', items = FIVE, reads = true } = {}) {
    await start(items, { reads });
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    await sync();
    const waiting = await write(words);
    await sync();
    return { run, waiting, repeats: async () => { await agent.asks(run, items); await sync(); } };
  }

  it.each(WAYS)('stays settled when the person wrote %s, until the agent has read it', async (_where, write) => {
    const { waiting, repeats } = await meanwhile(write);
    expect(shown()).toEqual(SETTLED);
    await repeats();
    expect(shown()).toEqual(SETTLED);
    await queue.begins(waiting);
    await sync();
    expect(shown()).toEqual(SETTLED);

    await agent.asks(waiting.run, FOUR);
    await sync();
    expect(shown()).toEqual([{ open: FOUR, settled: {} }]);
    expect(read.map(({ words }) => words)).toEqual(['accept on all']);
  });

  it.each(WAYS)('is open again when the agent asks once more after it had read what the person wrote %s', async (_where, write) => {
    const { waiting, repeats } = await meanwhile(write);
    await repeats();
    await queue.begins(waiting);
    await agent.asks(waiting.run, FIVE);
    await sync();
    expect(shown()).toEqual(UNSETTLED);
  });

  it.each(WAYS.flatMap(([where, write]) => (['drops', 'fails', 'stops', 'loses', 'holds'] as const).map((what) => [where, what, write] as const)))(
    'is open again when what the person wrote %s never reaches the agent: T3 %s it', async (_where, what, write) => {
      const { waiting, repeats } = await meanwhile(write);
      await queue[what](waiting);
      await sync();
      expect(shown()).toEqual(UNSETTLED);
      await repeats();
      expect(shown()).toEqual(UNSETTLED);
    });

  it.each(WAYS)('leaves the list once more when T3 brings what the person wrote %s to the agent after all', async (_where, write) => {
    settles.set('accept on all', FIVE);
    const { waiting } = await meanwhile(write);
    expect(shown()).toEqual([]);
    await queue.fails(waiting);
    await sync();
    expect(shown()).toEqual(UNSETTLED);
    await queue.begins(waiting);
    await sync();
    expect(shown()).toEqual([]);
  });

  it.each(WAYS)('is open again on the newer card too when what the person wrote %s is taken out of the queue', async (_where, write) => {
    const { waiting, repeats } = await meanwhile(write);
    await repeats();
    expect(shown()).toEqual(SETTLED);
    await queue.drops(waiting);
    await sync();
    expect(shown()).toEqual(UNSETTLED);
  });

  it.each(WAYS)('stays settled when what the person wrote %s goes into the run that is under way', async (_where, write) => {
    const { run, waiting } = await meanwhile(write);
    await queue.joins(waiting, run);
    await sync();
    expect(shown()).toEqual(SETTLED);
    await agent.asks(run, FOUR);
    await sync();
    expect(shown()).toEqual([{ open: FOUR, settled: {} }]);
  });

  it('takes an answer to what the words in T3 left open, and keeps both when the agent repeats all of it', async () => {
    const { repeats } = await meanwhile(WAYS[1][1]);
    await presses(MENU, 'fish');
    const both = [{ open: [VENUE, LABEL, BAND], settled: { [PARTS]: 'accept on all', [MENU]: 'fish' } }];
    await sync();
    expect(shown()).toEqual(both);
    await repeats();
    expect(shown()).toEqual(both);
  });

  it.each(WAYS)('leaves open what the agent asks for the first time after the person wrote %s', async (_where, write) => {
    settles.set('accept on all', FIVE);
    const { run, waiting } = await meanwhile(write);
    expect(shown()).toEqual([]);
    await agent.asks(run, [...FIVE, HALL]);
    await sync();
    const all = Object.fromEntries(FIVE.map((ask) => [ask, 'accept on all']));
    expect(shown()).toEqual([{ open: [HALL], settled: all }]);
    // T3 can date what waited by when it begins on it.
    t3.seedMessage(waiting.message, 'th-1', 'user', waiting.text, await now(), { createdBy: 'user', runId: waiting.run });
    changed();
    await sync();
    expect(shown()).toEqual([{ open: [HALL], settled: all }]);
    expect(read).toHaveLength(1);
  });

  it.each(WAYS)('leaves something else open that the agent asks alone after the person wrote %s', async (_where, write) => {
    settles.set('accept on all', FIVE);
    const { run } = await meanwhile(write);
    await agent.asks(run, [HALL]);
    await sync();
    expect(shown()).toEqual([{ open: [HALL], settled: {} }]);
    expect(read).toHaveLength(1);
  });

  it('settles nothing with words that no plan had read before the agent repeated the ask with more in it', async () => {
    settles.set('accept on all', [...FIVE, HALL]);
    await start();
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    await sends('accept on all', { waits: true });
    await agent.asks(run, [...FIVE, HALL]);
    await sync();
    expect(shown()).toEqual([{ open: [...FIVE, HALL], settled: {} }]);
  });

  it.each([['before', false], ['before', true], ['after', false], ['after', true]] as const)(
    'counts words that the person changed in the queue %s the agent asked for more from when they changed them, first ones read: %s', async (when, isRead) => {
      settles.set('accept on all', [...FIVE, HALL]);
      await start();
      const { run } = await sends('Look at the lights too.', { by: 'agent' });
      const waiting = await sends('I look at it tonight.', { waits: true });
      if (isRead) await sync();
      if (when === 'before') await queue.changes(waiting, 'accept on all');
      await agent.asks(run, [...FIVE, HALL]);
      if (when === 'after') await queue.changes(waiting, 'accept on all');
      await sync();
      expect(shown()).toEqual(when === 'after' ? [] : [{ open: [...FIVE, HALL], settled: {} }]);
    });

  /** All of it is settled, and nothing is left of the card. */
  async function closedBy(write: (text: string) => Promise<Sent>) {
    settles.set('accept on all', FIVE);
    const given = await meanwhile(write);
    expect(shown()).toEqual([]);
    return given;
  }
  const AGAIN = [{ open: [MENU], settled: Object.fromEntries(FIVE.filter((ask) => ask !== MENU).map((ask) => [ask, 'accept on all'])) }];

  it.each(WAYS)('opens what the person asks about next, after what they wrote %s had closed the card', async (_where, write) => {
    const { waiting, repeats } = await closedBy(write);
    const second = await sends(SECOND, { waits: true });
    await sync();
    expect(shown()).toEqual(AGAIN);
    await repeats();
    expect(shown()).toEqual(AGAIN);
    expect(read.map(({ words }) => words)).toEqual(['accept on all', SECOND]);
    await queue.begins(waiting);
    await queue.begins(second);
    await agent.asks(second.run, [MENU], 'The fish is 40.');
    await sync();
    expect(shown()).toEqual([{ open: [MENU], settled: {} }]);
  });

  it('opens it on the newer card as well, when the agent had repeated the ask before the person thought again', async () => {
    const { repeats } = await closedBy(WAYS[1][1]);
    await repeats();
    expect(shown()).toEqual([]);
    await sends(SECOND, { waits: true });
    await sync();
    expect(shown()).toEqual(AGAIN);
  });

  it('leaves the card closed for what the person writes once the agent has gone on with the answer', async () => {
    const { waiting } = await closedBy(WAYS[1][1]);
    await queue.begins(waiting);
    await agent.ends(waiting.run, 'I order all of it.');
    await sends(SECOND);
    await sync();
    expect(shown()).toEqual([]);
    expect(read).toHaveLength(1);
  });

  it('adds up what several messages settle, each with its own words', async () => {
    settles.set('yes to the first one', [PARTS]).set('and take the mill', [VENUE]);
    const { repeats } = await meanwhile(async (text) => {
      await sends('yes to the first one', { waits: true });
      return sends(text, { waits: true });
    }, { words: 'and take the mill' });
    const both = [{ open: FIVE.slice(2), settled: { [PARTS]: 'yes to the first one', [VENUE]: 'and take the mill' } }];
    expect(shown()).toEqual(both);
    await repeats();
    expect(shown()).toEqual(both);
  });

  it.each([['the plan is not sure of', { words: 'sounds good' }], ['no plan reads', { reads: false }]])('stays open where %s', async (_what, given) => {
    const { repeats } = await meanwhile(WAYS[1][1], given);
    expect(shown()).toEqual(UNSETTLED);
    await repeats();
    expect(shown()).toEqual(UNSETTLED);
  });

  it.each(WAYS)('leaves the list for good when what the person wrote %s settles all of it', async (_where, write) => {
    settles.set('accept on all', FIVE);
    const { waiting, repeats } = await meanwhile(write);
    expect(shown()).toEqual([]);
    const rung = rang.titles.length;
    await repeats();
    await queue.begins(waiting);
    await sync();
    expect(shown()).toEqual([]);
    expect(rang.titles).toHaveLength(rung);
  });

  it.each(WAYS)('does not close again with the words that the person took back, written %s', async (_where, write) => {
    settles.set('accept on all', FIVE);
    const { waiting, repeats } = await meanwhile(write);
    await undo();
    await sync();
    expect(shown()).toEqual(UNSETTLED);
    await repeats();
    expect(shown()).toEqual(UNSETTLED);
    await queue.begins(waiting);
    await sync();
    expect(shown()).toEqual(UNSETTLED);
  });

  it('stays settled where the agent repeats it while the inbox is off, and no plan reads after its start', async () => {
    const { run } = await meanwhile(WAYS[1][1]);
    await server.app.close();
    await agent.asks(run, FIVE);
    await opens({ reads: false });
    expect(shown()).toEqual(SETTLED);
  });

  it('never has a plan read what another agent wrote', async () => {
    await start();
    await sends('accept on all', { by: 'agent', waits: true });
    const { run } = await sends('accept on all', { by: 'agent' });
    await sync();
    expect(shown()).toEqual(UNSETTLED);
    await agent.asks(run, FIVE);
    await sync();
    expect(shown()).toEqual(UNSETTLED);
    expect(read).toEqual([]);
  });

  it('rings once for five items, however often the agent repeats them', async () => {
    const { repeats } = await meanwhile(WAYS[1][1]);
    const rung = [...rang.titles];
    await repeats();
    await repeats();
    expect(rang.titles).toEqual(rung);
  });

  it('does not ring while the plan reads whether anything is left of it', async () => {
    settles.set('The mill, please.', [VENUE]);
    await start([VENUE]);
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    let go = () => {};
    hold = new Promise((resolve) => { go = resolve; });
    await sends('The mill, please.', { waits: true });
    await server.sync.syncNow(true);
    await agent.asks(run, [VENUE, MENU]);
    await server.sync.syncNow(true);
    expect(open().filter((card) => server.sync.answers!.readingOf(card))).toHaveLength(1);
    const rung = [...rang.titles];
    go();
    await sync();
    expect(shown()).toEqual([{ open: [MENU], settled: { [VENUE]: 'The mill, please.' } }]);
    expect(rang.titles).toHaveLength(rung.length + 1);
  });
});

describe('answers in lines with the numbers of the items, while they wait in the queue of T3', { timeout: 60_000 }, () => {
  const LINES = ['1. accept A, B and C', '2. the mill', '3. pasta', '4. blue', '5. jazz'];
  /** The agent is in the middle of a run when they are written, and ends it with the same items. */
  async function meanwhile(write: () => Promise<Sent>, { items = FIVE, reads = true } = {}) {
    await start(items, { reads });
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    await sync();
    const waiting = await write();
    await sync();
    return { waiting, repeats: async (more = items) => { await agent.asks(run, more); await sync(); } };
  }
  const GIVEN = WAYS.flatMap(([where, write]) => [true, false].map((reads) => [where, reads ? 'a plan can read' : 'none can', write, reads] as const));

  it.each(GIVEN)('close all five at once, written %s, where %s', async (_where, _plan, write, reads) => {
    const { waiting, repeats } = await meanwhile(() => write(LINES.join('\n')), { reads });
    expect(open()).toEqual([]);
    expect(server.store.listCards('done')[0].metadata.closedByWords).toMatchObject({ said: waiting.message });
    await repeats();
    expect(open()).toEqual([]);
    await queue.begins(waiting);
    await agent.done(waiting.run);
    await sync();
    expect(open()).toEqual([]);
    expect(read).toEqual([]);
  });

  it.each(GIVEN)('leave the one open that has no line, written %s, where %s', async (_where, _plan, write, reads) => {
    const { waiting, repeats } = await meanwhile(() => write(LINES.filter((line) => !line.startsWith('3')).join('\n')), { reads });
    const four = { [PARTS]: 'accept A, B and C', [VENUE]: 'the mill', [LABEL]: 'blue', [BAND]: 'jazz' };
    expect(shown()).toEqual([{ open: [MENU], settled: four }]);
    // What the agent asks for the first time is newer than the lines, whatever number it has.
    await repeats([...FIVE, HALL]);
    expect(shown()).toEqual([{ open: [MENU, HALL], settled: four }]);
    expect(read).toEqual([]);
    await queue.drops(waiting);
    await sync();
    expect(shown()).toEqual([{ open: [...FIVE, HALL], settled: {} }]);
  });

  it.each(WAYS.flatMap(([where, write]) => ['later', '?'].map((words) => [words, where, write] as const)))(
    'has the plan read "3. %s", written %s, and counts the other four whatever it says', async (words, _where, write) => {
      const text = LINES.map((line) => (line.startsWith('3') ? `3. ${words}` : line)).join('\n');
      const four = { [PARTS]: 'accept A, B and C', [VENUE]: 'the mill', [LABEL]: 'blue', [BAND]: 'jazz' };
      await meanwhile(() => write(text), { reads: false });
      expect(shown()).toEqual([{ open: [MENU], settled: four }]);
      await server.app.close();
      t3.cleanup();
      runs.clear();
      t3 = createHarness();
      t3.seedThread('th-1');
      settles.set(text, []);
      await meanwhile(() => write(text));
      expect(read.map((question) => question.words)).toEqual([text]);
      expect(shown()).toEqual([{ open: [MENU], settled: four }]);
    }
  );

  it('close the first card and leave only the new point of the next one open, which the agent wrote without them', async () => {
    const { waiting, repeats } = await meanwhile(() => WAYS[1][1](LINES.join('\n')));
    expect(open()).toEqual([]);
    const five = Object.fromEntries(FIVE.map((ask, index) => [ask, LINES[index].slice(3)]));
    await repeats([HALL, ...FIVE]);
    expect(shown()).toEqual([{ open: [HALL], settled: five }]);
    await queue.begins(waiting);
    await sync();
    expect(shown()).toEqual([{ open: [HALL], settled: five }]);
    expect(read).toEqual([]);
  });

  it.each([true, false])('do the same after an update, for cards that the version before it left open, where a plan can read: %s', async (reads) => {
    let waiting: Sent;
    await olderVersion(FIVE, LINES.join('\n'), async (sent, run) => {
      waiting = sent;
      await agent.asks(run, [HALL, ...FIVE]);
      await queue.begins(sent);
    });
    await opens({ reads });
    expect(shown()).toEqual([{ open: [HALL], settled: Object.fromEntries(FIVE.map((ask, index) => [ask, LINES[index].slice(3)])) }]);
    await agent.done(waiting!.run);
    await sync();
    expect(shown().flatMap((card) => card.open)).toEqual([HALL]);
    expect(read).toEqual([]);
  });
});

/** Dusk as it was before it read such words: they went out from the card and it stayed open, whatever happens then. It is off at the end. */
async function olderVersion(items: string[], words: string, then: (sent: Sent, run: string) => Promise<void>) {
  await start(items);
  const { run } = await sends('Look at the lights too.', { by: 'agent' });
  await sync();
  await then(await olderSends(words), run);
}
async function olderSends(words: string, { from = open()[0], waits = true } = {}) {
  const sent = await sends(words, { waits });
  const reply = server.store.recordDispatchedReply('th-1', from.id, hashReplyText(words), sent.at, sent.message, from.askMessageId);
  server.store.leavesAskOpen(reply, from.askMessageId!);
  await server.app.close();
  // It did not know yet since when it reads.
  const db = new DatabaseSync(t3.file('dusk.sqlite'));
  db.exec("DELETE FROM kv_meta WHERE key = 'answers_read_since'");
  db.close();
  return sent;
}

/** The last lines of an agent that asks these and does not wait for them. */
const passing = (state: string, items: string[]) => `Here is where it stands.\n\n${block(items).replace('NEEDS YOU', state)}`;
/** An inbox that was there before the agent asked these. */
async function startsWith(state: string, items: string[]) {
  const { run } = await sends('Plan the Friday evening.');
  await opens();
  await agent.ends(run, passing(state, items));
  await sync();
}

describe('what the agent asks in passing, while it goes on or once it is done', { timeout: 60_000 }, () => {
  const QUESTION = [PARTS, VENUE, BAND];
  const REPORT = [MENU, LABEL];
  /** The agent has stopped for a question, went on after that, and ended with a report that asks for more. */
  async function besideReport(question = QUESTION, given: { reads?: boolean } = {}) {
    await start(question, given);
    await agent.ends((await sends('Look at the lights too.', { by: 'agent' })).run, passing('RUNNING', REPORT));
    await sync();
    expect(shown().map((card) => card.open)).toEqual(expect.arrayContaining([question, REPORT]));
  }
  const waits = (items: string[]) => [{ open: items, settled: {} }];

  it.each(['RUNNING', 'DONE'].flatMap((state) => WAYS.map(([where, write]) => [state, where, write] as const)))(
    'asked under %s is settled by the words, written %s, also when the agent asks it once more before it had them', async (state, _where, write) => {
      await startsWith(state, FIVE);
      const { run } = await sends('Look at the lights too.', { by: 'agent' });
      await sync();
      const waiting = await write('accept on all');
      await sync();
      expect(shown()).toEqual(SETTLED);
      const [{ id }] = open();
      await agent.ends(run, passing(state, FIVE));
      await sync();
      expect([shown(), open()[0].id]).toEqual([SETTLED, id]);
      await queue.begins(waiting);
      await agent.ends(waiting.run, passing(state, FOUR));
      await sync();
      expect([shown(), open()[0].id]).toEqual([waits(FOUR), id]);
      expect(read.map(({ words }) => words)).toEqual(['accept on all']);
    });

  it.each([true, false])('gets the lines with its numbers, and the question that the agent stopped for waits, where a plan can read: %s', async (reads) => {
    await besideReport(QUESTION, { reads });
    await sends('1. fish\n2. red');
    await sync();
    expect(shown()).toEqual(waits(QUESTION));
    // Lines with a number that it lacks are for the question, although the report came later.
    await sends('1. accept A, B and C\n2. the mill\n3. jazz');
    await sync();
    expect(shown()).toEqual([]);
    expect(read).toEqual([]);
  });

  it.each([true, false])('gets no bare yes beside a question that the agent stopped for, where a plan can read: %s', async (reads) => {
    settles.set('yes', [HALL]);
    await besideReport([HALL], { reads });
    await sends('yes');
    await sync();
    expect(shown()).toEqual(waits(REPORT));
    // The plan hears of the question that waited beside the report.
    if (reads) expect(read.find(({ items }) => items.length === 2)?.later.join()).toContain(HALL);
  });

  it('is settled by words that are about it, and the question waits', async () => {
    settles.set('Fish for the dinner, and the red label.', REPORT);
    await besideReport();
    await sends('Fish for the dinner, and the red label.');
    await sync();
    expect(shown()).toEqual(waits(QUESTION));
  });
});

describe('an item that the person moves to another day', { timeout: 60_000 }, () => {
  const waitingReply = async () => {
    await start(original, { reads: false });
    vi.spyOn(server.sync, 'weighAgain').mockImplementation(() => {});
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    const waiting = await sends(queuedReply, { waits: true });
    await sync();
    expect(open()[0].items[1].needed?.day).toBe(movedTo);
    return { run, waiting };
  };

  it.each(changedLists)('stays in Later after a repeat with $name until the day comes', async ({ second }) => {
    const { run } = await waitingReply();
    const id = await agent.asks(run, second);
    await sync();
    const [card] = open();
    expect(card.askMessageId).toBe(id);
    expect(card.items.map((item) => item.ask)).toEqual(second);
    const was = rang.asks.length;
    const res = await server.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/status`,
      payload: { status: 'snoozed', snoozedUntil: '2099-01-01T00:00:00.000Z' } });
    expect(res.statusCode).toBe(200);
    await sync();
    checkLater(server.store, card, 'snoozed');
    await server.app.close();
    await opens({ reads: false });
    checkLater(server.store, card, 'snoozed');
    expect.soft(rang.asks.slice(was)).toEqual([]);
    server.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: new Date(Date.now() - 1000).toISOString() });
    await sync();
    checkLater(server.store, card, 'open');
  });

  it('opens and rings again after the agent reads the reply, even if the person closed the card', async () => {
    const { run, waiting } = await waitingReply();
    await sets(open()[0], 'done');
    const was = rang.asks.length;
    await agent.done(run);
    await queue.begins(waiting);
    const fresh = await agent.asks(waiting.run, original);
    await sync();
    expect(shown()).toEqual([{ open: original, settled: {} }]);
    expect(open()[0].items[1].needed).toBeFalsy();
    expect(rang.asks.slice(was)).toEqual([fresh]);
  });

  it.each(['queued', 'read'])('keeps a changed repeat that already has its own card on upgrade, reply %s', async (when) => {
    const { run, waiting } = await waitingReply();
    // The earlier reader gave the repeat its own card even though the first one had a day.
    const before = vi.spyOn(server.sync.answers!, 'isPutOff').mockReturnValue(false);
    const second = [...original].reverse();
    const id = await agent.asks(run, second);
    await sync();
    if (when === 'read') {
      await queue.begins(waiting);
      await agent.ends(waiting.run, 'I go on with the stand.');
      await sync();
    }
    expect(open().map((card) => card.askMessageId)).toEqual([id]);
    const saved = open()[0].id;
    const was = rang.asks.length;
    before.mockRestore();
    await server.app.close();
    await opens({ reads: false });
    expect(open().map((card) => card.id)).toEqual([saved]);
    expect(shown()).toEqual([{ open: second.slice(0, 2), settled: { [original[0]]: 'Done.' } }]);
    expect(open()[0].items[1].needed?.day).toBe(movedTo);
    expect(rang.asks.slice(was)).toEqual([]);
  });

  it.each(repeats)('keeps a queued reply on the repeated items: $name, $when', async (row) => {
    const { name, when, second, third, state } = row;
    const { run, waiting } = await waitingReply();
    if (state === 'done' || state === 'hidden') await sets(open()[0], state);
    if (state === 'snoozed') {
      const res = await server.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(open()[0].id)}/status`,
        payload: { status: state, snoozedUntil: '2099-01-01T00:00:00.000Z' } });
      expect(res.statusCode).toBe(200);
    }
    const was = rang.asks.length;
    if (when === 'restart') await server.app.close();
    let nextRun = run;
    if (name === 'another turn while queued') {
      await agent.ends(run, 'The lights are fine.');
      nextRun = (await sends('Look at the doors too.', { by: 'agent' })).run;
    }
    const repeatId = await agent.asks(nextRun, second);
    if (when === 'steps') await sync();
    await queue.begins(waiting);
    const latest = third.length ? await agent.asks(waiting.run, third) : await agent.ends(waiting.run, 'I go on with the stand.');
    const approval = async (status: string) => {
      t3.seedTurnItem('req-approve', 'th-1', 'approval_request', status, await now(),
        { requestId: 'req-approve', title: 'Check the poster', detail: 'Allow the check' });
      changed();
    };
    if (name === 'approval') await approval('waiting');
    if (when === 'restart') await opens({ reads: false });
    else await sync();
    if (name === 'approval') {
      expect(open().some((card) => card.kind === 'auth_grant')).toBe(true);
      await approval('completed');
      await sync();
    }
    const alerts = rang.asks.slice(was).filter(Boolean);
    checkRepeat(row, all(), 'local', alerts, repeatId, latest);
  });

  const TASKS = ['Call the bank about the new card', 'Sign the lease of the hall', 'Pay the deposit for the band'];
  const MOVED = ['1. Move to Tuesday next week.', '2. Move to Tuesday next week.', `3. Move to ${LAST}.`];
  /** The day of each item on the only card, as its row says it. */
  const days = () => open().map((card) => Object.fromEntries(card.items.map((item) => [item.ask, item.needed?.saidBy === 'person' ? item.needed.day : null])));
  const ALL = [{ [TASKS[0]]: TUESDAY, [TASKS[1]]: TUESDAY, [TASKS[2]]: LAST }];
  beforeEach(() => {
    moves = { [TASKS[0]]: { words: 'Move to Tuesday next week.', day: TUESDAY }, [TASKS[1]]: { words: 'Move to Tuesday next week.', day: TUESDAY } };
  });

  async function meanwhile(write: () => Promise<Sent>, items = TASKS) {
    await start(items);
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    await sync();
    const waiting = await write();
    await sync();
    return { waiting, repeats: async (more = items) => { await agent.asks(run, more); await sync(); } };
  }
  const besideDefer = () => fromCard('decide', {
    decisions: [{ index: 0, choice: 'hold', expectedAsk: TASKS[0] }], note: MOVED.join('\n'), expectedAskMessageId: open()[0].askMessageId });

  it.each<[string, () => Promise<Sent>]>([['beside Defer on the card', besideDefer], ['on the card', () => answers(MOVED.join('\n'))], ['in T3', () => sends(MOVED.join('\n'), { waits: true })]])(
    'stays, under its new day, whatever the agent says then: written %s', async (_where, write) => {
      const { waiting, repeats } = await meanwhile(write);
      expect(waiting.text.split('\n').slice(-3)).toEqual(MOVED);
      expect(waiting.text).not.toContain('Defer');
      expect(days()).toEqual(ALL);
      expect(shown()).toEqual([{ open: TASKS, settled: {} }]);
      const rung = [...rang.titles];
      await repeats();
      expect(days()).toEqual(ALL);
      await queue.begins(waiting);
      await agent.ends(waiting.run, 'I look at it again on Tuesday.\n\nDONE\nNeeds operator: nothing until Tuesday\nDefault: none');
      await sync();
      expect(days()).toEqual(ALL);
      const { run } = await sends('How do things stand?');
      await agent.done(run);
      await sync();
      expect(days()).toEqual(ALL);
      expect(rang.titles).toEqual(rung);
      // What it asks anew takes the place of that, with the day that it gives now.
      await agent.asks((await sends('It is Tuesday.', { by: 'agent' })).run, TASKS);
      await sync();
      expect(days()).toEqual([Object.fromEntries(TASKS.map((ask) => [ask, null]))]);
      expect(read.map(({ words }) => words)).toEqual([MOVED.join('\n'), 'How do things stand?']);
    });

  it.each(['NEEDS YOU', 'RUNNING', 'DONE'].flatMap((first) => ['RUNNING', 'DONE'].map((next) => [first, next])))(
    'stays when it was asked under %s and the agent asks something else in passing after it, under %s', async (first, next) => {
      await startsWith(first, TASKS);
      const { run } = await sends(MOVED.join('\n'));
      await sync();
      await agent.ends(run, 'I look at it again on Tuesday.\n\nDONE\nNeeds operator: nothing until Tuesday\nDefault: none');
      await sync();
      expect(days()).toEqual(ALL);
      // Each report names what is open. The hall is another question, although the words are alike, and the others wait for their day.
      for (const items of [[HALL], [HALL, ...TASKS]]) {
        await agent.ends((await sends('Look at the lights too.', { by: 'agent' })).run, passing(next, items));
        await sync();
        expect(shown().map((card) => card.open).sort()).toEqual([[HALL], TASKS].sort());
        expect(days()).toContainEqual(ALL[0]);
      }
    });

  it.each([true, false])('is found after an update, on a card that the version before it left open, where a plan can read: %s', async (reads) => {
    const words = `[Re: ${TASKS[0]}]\n\n1. Defer for now. Do not act on this yet.\n\n${MOVED.join('\n')}`;
    await olderVersion(TASKS, words, async (sent, run) => {
      await agent.done(run);
      await queue.begins(sent);
      await agent.ends(sent.run, 'I look at it again on Tuesday.\n\nDONE\nNeeds operator: nothing until Tuesday\nDefault: none');
    });
    await opens({ reads });
    // Without a plan only the exact date says when.
    expect(days()).toEqual(reads ? ALL : [{ [TASKS[0]]: null, [TASKS[1]]: null, [TASKS[2]]: LAST }]);
    await sync();
    expect(shown()).toEqual([{ open: TASKS, settled: {} }]);
  });

  it.each<[string, () => Promise<Sent>]>([['beside Defer on the card', besideDefer], ['on the card', () => answers(MOVED.join('\n'))], ['in T3', () => sends(MOVED.join('\n'), { waits: true })],
    ['in T3, without numbers', () => sends('Move the first two to Tuesday next week.', { waits: true })]])(
    'stays also when the agent was done before the plan had read it: written %s', async (where, write) => {
      const words = 'Move the first two to Tuesday next week.';
      if (where.includes('without')) moves = { [TASKS[0]]: { words, day: TUESDAY }, [TASKS[1]]: { words, day: TUESDAY } };
      await start(TASKS);
      const { run } = await sends('Look at the lights too.', { by: 'agent' });
      await sync();
      let goesOn = () => {};
      hold = new Promise<void>((resolve) => { goesOn = resolve; });
      const waiting = await write();
      await server.sync.syncNow(true);
      await agent.done(run);
      await queue.begins(waiting);
      await agent.done(waiting.run);
      await server.sync.syncNow(true);
      goesOn();
      await sync();
      const wanted = where.includes('without') ? [{ ...ALL[0], [TASKS[2]]: null }] : ALL;
      expect(days()).toEqual(wanted);
      await sync();
      expect(days()).toEqual(wanted);
    });

  it('stays after an update too when the plan takes a while', async () => {
    await olderVersion(TASKS, MOVED.join('\n'), async (sent, run) => {
      await agent.done(run);
      await queue.begins(sent);
      await agent.done(sent.run);
    });
    let goesOn = () => {};
    hold = new Promise<void>((resolve) => { goesOn = resolve; });
    server = await createApp({ dbPath: t3.file('dusk.sqlite'), disableTimer: true, configOverride: t3.config, uploadsDir: t3.dir, readAnswer: plan });
    await server.sync.syncNow(true);
    await server.sync.syncNow(true);
    goesOn();
    await sync();
    expect(days()).toEqual(ALL);
    await sync();
    expect(days()).toEqual(ALL);
  });

  /** The person takes the day off an item again. */
  async function undoMove(index: number) {
    const [card] = open();
    const { day, messageId } = card.items[index].needed!;
    const res = await server.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/undo-move`, payload: { index, day, messageId } });
    expect(res.statusCode, res.body).toBe(200);
  }
  /** The agent is done with what waited, and asks about something else. */
  async function goesOn(waiting: Sent) {
    await queue.begins(waiting);
    await agent.done(waiting.run);
    await sync();
    await agent.asks((await sends('What about the hall?', { by: 'agent' })).run, [HALL]);
    await sync();
  }
  /**
   * One item waits for its day. So many messages later, which end with a DONE, the agent asks something else, and the first item once
   * more. Without a plan. Returns the message that asked first.
   */
  async function farApart(messages: number) {
    await start(TASKS, { reads: false });
    const older = open()[0].askMessageId!;
    const { run } = await sends(MOVED[2]);
    await sync();
    for (let i = 0; i < messages; i++) t3.seedMessage(next('m'), 'th-1', 'assistant', `Still at it, step ${i}.`, await now(), { runId: run });
    await agent.done(run);
    await agent.asks((await sends('What about the label?', { by: 'agent' })).run, [TASKS[0], LABEL, BAND]);
    await sync();
    expect(shown()).toHaveLength(2);
    expect(shown()).toEqual(expect.arrayContaining([{ open: TASKS, settled: {} }, { open: [TASKS[0], LABEL, BAND], settled: {} }]));
    return { older };
  }
  const NONE = Object.fromEntries(TASKS.map((ask) => [ask, null]));
  /** The days on the card of the tasks, which stands next to another one or alone. */
  const daysOfTasks = () => days().filter((card) => TASKS[0] in card);

  it.each<[string, () => Promise<unknown>, object, string[]]>([
    ['every day was taken back', async () => { for (const index of [0, 1, 2]) await undoMove(index); }, NONE, TASKS],
    ['one was answered on the card', () => presses(TASKS[0], 'It is done'), { ...ALL[0], [TASKS[0]]: null }, TASKS.slice(1)],
    ['one was answered in T3', () => sends('1. The bank is called.', { waits: true }), { ...ALL[0], [TASKS[0]]: null }, TASKS.slice(1)],
  ])('stays when %s, also when the agent is done and asks something else', async (_what, happens, wanted, left) => {
    const { waiting } = await meanwhile(() => answers(MOVED.join('\n')));
    await happens();
    await sync();
    expect(days()).toEqual([wanted]);
    await goesOn(waiting);
    expect(daysOfTasks()).toEqual([wanted]);
    expect(shown().map((card) => card.open).sort()).toEqual([[HALL], left].sort());
  });

  it.each<[string, string, () => Promise<Sent>]>(['1. Move to Tuesday next week.\n2. Move to Tuesday next week.\n3. Move to Tuesday next week.', 'Move all three to Tuesday next week.']
    .flatMap((words) => WAYS.map(([where, write]) => [words.split('\n')[0], where, () => write(words)] as [string, string, () => Promise<Sent>])))(
    'stays when no plan can tell the day: "%s", written %s', async (_words, _where, write) => {
      await start(TASKS, { reads: false });
      const { run } = await sends('Look at the lights too.', { by: 'agent' });
      await sync();
      const waiting = await write();
      await sync();
      await agent.done(run);
      await sync();
      await goesOn(waiting);
      expect(daysOfTasks()).toEqual([NONE]);
      expect(shown().map((card) => card.open).sort()).toEqual([[HALL], TASKS].sort());
      // What it asks anew takes its place.
      await agent.asks((await sends('It is Tuesday.', { by: 'agent' })).run, TASKS);
      await sync();
      expect(shown().filter((card) => card.open.includes(TASKS[0]))).toEqual([{ open: TASKS, settled: {} }]);
    });

  it.each([[true, 'by number', '1. Yes, cancel it.\n2. Fish.'], [false, 'by number', '1. Yes, cancel it.\n2. Fish.'], [true, 'in free words', 'Cancel it, and fish.'], [false, 'in free words', 'Cancel it, and fish.']] as const)(
    'stays when this was off while the agent asked something else and had its answer in T3, where a plan can read: %s, %s', async (reads, _how, words) => {
      const { waiting } = await meanwhile(() => answers(MOVED.join('\n')));
      await server.app.close();
      await queue.begins(waiting);
      await agent.asks(waiting.run, [HALL, MENU]);
      await agent.done((await sends(words)).run);
      settles.set(words, [HALL, MENU]);
      read = [];
      await opens({ reads });
      expect(daysOfTasks()).toEqual(ALL);
      expect(shown()).toContainEqual({ open: TASKS, settled: {} });
      // A plan is told what they were written for, and is not asked about numbers that belong there.
      expect(read.filter(({ items }) => items[0].ask === TASKS[0]).map(({ later }) => later)).toEqual(reads && !words.startsWith('1.') ? [[`${HALL} / ${MENU}`]] : []);
    });

  it('stays when the version before this sent an answer to a newer ask, and a newer ask takes nothing from an answer to this one', async () => {
    const { waiting } = await meanwhile(() => answers(MOVED.join('\n')));
    await queue.begins(waiting);
    await agent.asks(waiting.run, [HALL, MENU]);
    await sync();
    const cardOf = (ask: string) => open().find((card) => card.items[0].ask === ask)!;
    const sent = await olderSends('1. Yes, cancel it.\n2. Fish.', { from: cardOf(HALL), waits: false });
    await opens();
    expect(shown()).toEqual([{ open: TASKS, settled: {} }]);
    expect(days()).toEqual(ALL);
    await agent.asks(sent.run, [LABEL, BAND]);
    await sync();
    await olderSends('1. It is called.', { from: cardOf(TASKS[0]), waits: false });
    await opens();
    expect(shown()).toContainEqual({ open: [LABEL, BAND], settled: {} });
    expect(shown()).toContainEqual({ open: TASKS.slice(1), settled: { [TASKS[0]]: 'It is called.' } });
  });

  // The repeat was written before the agent saw the person's words. The next ask was written after it did.
  const times = ['both together', 'while the agent finishes', 'after the repeat', 'when the queue starts', 'after both'] as const;
  const cases = times.flatMap((when) => [false, true].flatMap((reads) =>
    (['postponed', 'partly answered', 'untouched'] as const).map((state) => ({ when, reads, state }))));

  it.each(cases)('reads the two asks $when, with the first $state and a plan available: $reads', async ({ when, reads, state }) => {
    await start(TASKS, { reads });
    // An answer normally schedules another read. Let this test choose exactly when it happens.
    const again = vi.spyOn(server.sync, 'weighAgain').mockImplementation(() => {});
    const look = async (at: typeof when) => {
      if (when === at) expect((await server.sync.syncT3Fast({ force: true })).ran).toBe(true);
    };
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    const later = reads ? MOVED[1] : `2. Move to ${LAST}.`;
    const waiting = state === 'untouched' ? await sends('Check the doors too.', { by: 'agent', waits: true })
      : await sends(state === 'postponed' ? later : `1. Done.\n${later}`, { waits: true });
    await sync();
    t3.seedMessage(next('m'), 'th-1', 'assistant', `Here is where it stands.\n\n${block(TASKS)}`, await now(), { runId: run });
    await look('while the agent finishes');
    setRun(run, { status: 'completed' }, await now());
    await look('after the repeat');
    await queue.begins(waiting);
    await look('when the queue starts');
    const newer = [TASKS[0], TASKS[2]];
    await agent.asks(waiting.run, newer);
    await look('after both');
    again.mockRestore();
    await sync();

    const latest = { open: newer, settled: {} };
    if (state === 'untouched') {
      expect(shown()).toEqual([latest]);
      return;
    }
    const earlier = state === 'postponed' ? { open: TASKS, settled: {} } : { open: TASKS.slice(1), settled: { [TASKS[0]]: 'Done.' } };
    expect(shown()).toHaveLength(2);
    expect(shown()).toEqual(expect.arrayContaining([earlier, latest]));
    expect(days().find((card) => TASKS[1] in card)).toEqual({ ...NONE, [TASKS[1]]: reads ? TUESDAY : LAST });
  });

  it('leaves the old day behind when the agent had the reply before asking again', async () => {
    await start(TASKS, { reads: false });
    const { run } = await sends(`2. Move to ${LAST}.`);
    await sync();
    expect(days()).toEqual([{ ...NONE, [TASKS[1]]: LAST }]);
    await agent.asks(run, TASKS);
    await agent.asks((await sends('Check the doors too.', { by: 'agent' })).run, [HALL]);
    await sync();
    expect(shown()).toEqual([{ open: [HALL], settled: {} }]);
  });

  it.each([true, false].flatMap((reads) => [[reads, 'first'], [reads, 'second']] as const))(
    'gets the answer that the inbox on another computer sent for it, and a newer ask with the same items does not, where a plan can read: %s, for the %s time that it was asked',
    async (reads, time) => {
      await start(TASKS, { reads });
      const first = open()[0].askMessageId!;
      const { run } = await sends('Look at the lights too.', { by: 'agent' });
      const waiting = await sends(MOVED.join('\n'), { waits: true });
      await sync();
      const second = await agent.asks(run, TASKS);
      await queue.begins(waiting);
      // Nothing is in it that is not in the older one too. The line above the words would do for both.
      const newer = await agent.asks(waiting.run, [TASKS[0], TASKS[2]]);
      await sync();
      const left = { open: [TASKS[0], TASKS[2]], settled: {} };
      expect(shown()).toHaveLength(2);
      expect(shown()).toEqual(expect.arrayContaining([{ open: TASKS, settled: {} }, left]));
      await sends(`[Re: ${TASKS[0]}]\n\n1. Done.\n3. Done.`, { id: fromThere({ first, second }[time]) });
      await sync();
      const answered = { open: [TASKS[1]], settled: { [TASKS[0]]: 'Done.', [TASKS[2]]: 'Done.' } };
      expect(shown()).toHaveLength(2);
      expect(shown()).toEqual(expect.arrayContaining([answered, left]));
      // One that names its question itself has no line above it.
      await sends('1. Done.\n2. Done.', { id: fromThere(newer) });
      await sync();
      expect(shown()).toEqual([answered]);
    });

  it('is closed by an answer in free words from there also when no plan can read them, and a newer ask is not', async () => {
    await start(TASKS, { reads: false });
    const older = open()[0].askMessageId;
    await agent.asks((await sends(MOVED[2])).run, [TASKS[0], HALL]);
    await sync();
    expect(shown()).toHaveLength(2);
    await sends(`[Re: ${TASKS[0]}]\n\nYes, all of it is done.`, { id: fromThere(open().find((card) => card.items.length === 2)!.askMessageId) });
    await sync();
    expect(shown()).toEqual([{ open: TASKS, settled: {} }]);
    expect(open()[0].askMessageId).toBe(older);
  });

  it('is closed by an answer to its only item from there without a plan too, and by no words in T3', async () => {
    await start([HALL], { reads: false });
    const asked = open()[0].askMessageId;
    await sends('Move it to Tuesday next week.');
    for (const words of ['Great, thanks.', 'Yes, cancel it.']) await sends(words);
    for (const words of ['Not yet', 'Move it to Friday next week.']) await sends(`[Re: ${HALL}]\n\n${words}`, { id: fromThere(asked) });
    await sync();
    expect(shown()).toEqual([{ open: [HALL], settled: {} }]);
    await sends(`[Re: ${HALL}]\n\nYes, cancel it.`, { id: fromThere(asked) });
    await sync();
    expect(shown()).toEqual([]);
  });

  it('is closed at once by a button from there, and by other words only when a plan that can read finds an answer in them', async () => {
    moves = { [HALL]: { words: 'Move it to Tuesday next week.', day: TUESDAY } };
    await start([HALL]);
    const asked = open()[0].askMessageId;
    await sends('Move it to Tuesday next week.');
    await sync();
    moves = {};
    await sends(`[Re: ${HALL}]\n\nApproved. But only the small one.`, { id: fromThere(asked) });
    await sync();
    expect([shown(), read.map(({ words }) => words)]).toEqual([[{ open: [HALL], settled: {} }], ['Move it to Tuesday next week.', 'Approved. But only the small one.']]);
    await sends(`[Re: ${HALL}]\n\nApproved. Please proceed.`, { id: fromThere(asked) });
    await sync();
    expect([shown(), read]).toEqual([[], expect.objectContaining({ length: 2 })]);
  });

  it('is closed by the note from there that its draft went out, and by no wish for another text', async () => {
    const LETTER = 'Reply to Dana Reyes about the offer';
    const about = (starts: string) => `${starts}\n\nThis is about your Mail draft that reads "Hi Dana, it is ready.".`;
    await start([LETTER], { reads: false });
    const id = open()[0].askMessageId;
    await sends(about('Revise the draft for Dana Reyes: Make it shorter'), { id: fromThere(id) });
    await sync();
    expect(shown()).toEqual([{ open: [LETTER], settled: {} }]);
    await sends(about('Sent message to Dana Reyes.').replace('\n\n', ' '), { id: fromThere(id) });
    await sync();
    expect(shown()).toEqual([]);
  });

  it('stays when it is nothing but a message to somebody, where a plan can read, and only words that move it are read', async () => {
    const LETTER = 'Reply to Dana Reyes about the offer';
    moves = { [LETTER]: { words: 'Move it to Tuesday next week.', day: TUESDAY } };
    await start([LETTER]);
    expect(open()[0].kind).toBe('outbound_draft');
    const { run } = await sends('Move it to Tuesday next week.');
    await sync();
    expect(days()).toEqual([{ [LETTER]: TUESDAY }]);
    await agent.done(run);
    await sync();
    expect(days()).toEqual([{ [LETTER]: TUESDAY }]);
    expect(read.map(({ words }) => words)).toEqual(['Move it to Tuesday next week.']);
  });

  it.each([true, false])('gets no answer that does not name it in its ID, such as from an inbox that is not updated, and neither does a newer ask, where a plan can read: %s', async (reads) => {
    await start(TASKS, { reads });
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    const waiting = await sends(MOVED[2], { waits: true });
    await sync();
    await agent.asks(run, TASKS);
    await queue.begins(waiting);
    const newer = [TASKS[1], HALL, TASKS[0]];
    await agent.asks(waiting.run, newer);
    await sync();
    read = [];
    // Pressed on the second item of the older one, typed on its card with a number, for all of it, for the newer one alone, and for a
    // card that nobody knows here. Whoever sends it with the `t3` command puts any line above it.
    for (const words of [`[Re: ${TASKS[1]}]\n\n2. Done.`, `[Re: ${TASKS[0]}]\n\n2. Done.`, `[Re: ${TASKS[0]}]\n\nYes, all of it is done.`,
      `[Re: ${HALL}]\n\n2. Done.`, '[Re: Water the plants]\n\n1. Done.']) {
      for (const id of [fromThere(), next('m')]) await sends(words, { id });
      await sync();
      expect(shown()).toHaveLength(2);
      expect(shown()).toEqual(expect.arrayContaining([{ open: TASKS, settled: {} }, { open: newer, settled: {} }]));
    }
    expect(read).toEqual([]);
  });

  it.each([['a press on the newer one', 125], ['the next look at the thread', 505]])('gives nothing of its answer to a newer ask when it is far back by then, with %s', async (what, apart) => {
    const { older } = await farApart(apart);
    // The line alone would do for the newer one. The last one names its question itself, so it has no line.
    await sends(`[Re: ${TASKS[0]}]\n\n1. Done.\n2. Done.`, { id: fromThere(older) });
    await sends(`[Re: ${TASKS[0]}]\n\n1. Done.\n2. Done.`, { id: fromThere() });
    await sends(`1. ${TASKS[0]}: done.\n2. Done.`, { id: fromThere(older) });
    const isPress = what.startsWith('a press');
    if (isPress) {
      await fromCard('decide', { decisions: [{ index: 2, choice: 'override', overrideText: 'jazz', expectedAsk: BAND }] },
        { card: open().find((card) => card.items[2].ask === BAND) });
    }
    await sync();
    expect(shown()).toHaveLength(2);
    expect(shown()).toEqual(expect.arrayContaining([{ open: [TASKS[2]], settled: { [TASKS[0]]: 'Done.', [TASKS[1]]: 'Done.' } },
      isPress ? { open: [TASKS[0], LABEL], settled: { [BAND]: 'jazz' } } : { open: [TASKS[0], LABEL, BAND], settled: {} }]));
  });

  it('gives nothing of its answer to a newer ask after a start either, when it was closed by hand here', async () => {
    const { older } = await farApart(70);
    await sets(open().find((card) => card.items[2].ask === TASKS[2])!, 'done');
    await server.app.close();
    await opens({ reads: false });
    const left = [{ open: [TASKS[0], LABEL, BAND], settled: {} }];
    expect(shown()).toEqual(left);
    for (const id of [fromThere(older), fromThere()]) {
      for (const words of [`[Re: ${TASKS[0]}]\n\n1. Done.\n2. Done.\n3. Done.`, `[Re: ${TASKS[0]}]\n\nYes, all of it is done.`]) {
        await sends(words, { id });
        await sync();
        expect(shown()).toEqual(left);
      }
    }
  });

  it.each([true, false])('stays when words from there move something, and a newer ask stays too where nobody knows which one they are for: %s', async (names) => {
    await start(TASKS, { reads: false });
    const older = open()[0].askMessageId;
    await sends(MOVED[2]);
    await sync();
    const newer = [TASKS[0], HALL];
    await agent.asks((await sends('Look at the hall too.', { by: 'agent' })).run, newer);
    await sync();
    const { run } = await sends(`[Re: ${TASKS[0]}]\n\n2. Move to Tuesday next week.`, { id: fromThere(names ? older : null) });
    await agent.ends(run, 'The previous question is no longer needed.\n\nDONE\nNeeds operator: none\nDefault: none');
    await sync();
    expect(shown().map((card) => card.open).sort()).toEqual((names ? [TASKS] : [TASKS, newer]).sort());
  });

  it('stays without a new day when an inbox that is not updated had sent the words from there before this one was', async () => {
    await start(TASKS);
    await server.app.close();
    const db = new DatabaseSync(t3.file('dusk.sqlite'));
    db.exec("DELETE FROM kv_meta WHERE key = 'answers_read_since'");
    db.close();
    const sent = await sends(`[Re: ${TASKS[0]}]\n\n${MOVED.join('\n')}`, { id: fromThere() });
    await agent.done(sent.run);
    await opens();
    expect(days()).toEqual([NONE]);
    await agent.asks((await sends('What about the hall?', { by: 'agent' })).run, [HALL]);
    await sync();
    expect(daysOfTasks()).toEqual([NONE]);
    await agent.done((await sends('Go on.', { by: 'agent' })).run);
    await sync();
    expect(shown()).toContainEqual({ open: TASKS, settled: {} });
  });

  it.each([true, false])('stays when this was off while the agent asked something in plain words and had its answer by number, where a plan can read: %s', async (reads) => {
    const { waiting } = await meanwhile(() => answers(MOVED.join('\n')));
    await server.app.close();
    await queue.begins(waiting);
    await agent.ends(waiting.run, 'It is all on the list. Two things before I go on:\n\n1. Shall I cancel the hall?\n2. Which menu do you want, fish or meat?');
    await agent.done((await sends('1. Yes, cancel it.\n2. Fish.')).run);
    await opens({ reads });
    expect(days()).toEqual(ALL);
    expect(shown()).toEqual([{ open: TASKS, settled: {} }]);
  });

  it.each<[string, string, string | null]>([['asks whether that is fine', 'Move all three to Tuesday, ok?', TUESDAY], ['is given no day by the plan', 'Move all three to Tuesday.', ''],
    ['is given a day by the plan that is too far away', 'Move all three to Tuesday.', dayIn(500)], ['is not understood by the plan', 'Move all three to Tuesday.', null]])(
    'stays without a new day when the person %s', async (_what, words, day) => {
      moves = day === null ? {} : Object.fromEntries(TASKS.map((ask) => [ask, { words: 'Move all three to Tuesday', day }]));
      const { waiting } = await meanwhile(() => sends(words, { waits: true }));
      expect(read.map((question) => question.words)).toEqual([words]);
      await goesOn(waiting);
      expect(daysOfTasks()).toEqual([NONE]);
      expect(shown().map((card) => card.open).sort()).toEqual([[HALL], TASKS].sort());
    });

  it('stays when no plan can read what the person types about something else, and when the agent takes back its last question', async () => {
    await start(TASKS, { reads: false });
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    const waiting = await sends('Move all three to Tuesday next week.', { waits: true });
    await agent.done(run);
    await goesOn(waiting);
    const says = async (words: string, text: string) => {
      await agent.ends((await sends(words)).run, text);
      await sync();
      expect(daysOfTasks()).toEqual([NONE]);
      expect(shown()).toContainEqual({ open: TASKS, settled: {} });
    };
    await says('Yes, cancel it, and go ahead with the lights.', 'I am on it.\n\nRUNNING\nNeeds operator: none\nDefault: none');
    await says('Yes, go ahead.', 'The previous question is no longer needed.\n\nDONE\nNeeds operator: none\nDefault: none');
  });

  it('stays when the agent has checked one of two sign-ins, or goes on after some other word', async () => {
    const signIns = ['Sign in to Copper on Studio', 'Sign in to the photo library on Studio'];
    await start(signIns, { reads: false });
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    const waiting = await sends('Move both to Tuesday next week.', { waits: true });
    await agent.ends(run, 'The lights are fine.');
    await queue.begins(waiting);
    await agent.ends(waiting.run, 'Copper login complete. I verified the connection.');
    await sync();
    expect(shown()).toEqual([{ open: signIns, settled: {} }]);
    await agent.ends((await sends('The login is done.')).run, 'I go on.\n\nRUNNING\nNeeds operator: none\nDefault: none');
    await sync();
    expect(shown()).toEqual([{ open: signIns, settled: {} }]);
  });

  it('stays when the agent asks one of the items again alone, and gives way once it asks for all of them', async () => {
    const venue = 'Which venue? Reply "use the mill" or "use the barn"';
    const items = [venue, ...TASKS.slice(1)];
    const { waiting } = await meanwhile(() => answers(MOVED.join('\n')), items);
    await queue.begins(waiting);
    await agent.asks(waiting.run, ['It is Tuesday. Reply "use the mill" or "use the barn".']);
    await sync();
    expect(shown().map((card) => card.open)).toContainEqual(items);
    expect(open()).toHaveLength(2);
    await agent.asks((await sends('Go on.', { by: 'agent' })).run, [...items, HALL]);
    await sync();
    expect(shown().filter((card) => card.open.includes(venue))).toEqual([{ open: [...items, HALL], settled: {} }]);
  });

  it('is open again without that day when the words never reach the agent, and an answer to it closes the card', async () => {
    const { waiting } = await meanwhile(() => answers(MOVED.join('\n')));
    await queue.drops(waiting);
    await sync();
    expect(days()).toEqual([Object.fromEntries(TASKS.map((ask) => [ask, null]))]);
    await queue.begins(waiting);
    await sync();
    expect(days()).toEqual(ALL);
    settles.set('All three are done.', TASKS);
    await answers('All three are done.');
    await sync();
    expect(open()).toEqual([]);
  });

  it('stays too when it is the only one, and the words have no number', async () => {
    moves = { [VENUE]: { words: 'Move it to Tuesday', day: TUESDAY } };
    for (const [items, write] of [[[VENUE], answers], [[VENUE], (text: string) => sends(text, { waits: true })]] as const) {
      const { waiting, repeats } = await meanwhile(() => write('Move it to Tuesday, please.'), [...items]);
      expect(days()).toEqual([{ [VENUE]: TUESDAY }]);
      await repeats();
      await queue.begins(waiting);
      await agent.done(waiting.run);
      await sync();
      expect(days()).toEqual([{ [VENUE]: TUESDAY }]);
      await server.app.close();
      t3.cleanup();
      runs.clear();
      t3 = createHarness();
      t3.seedThread('th-1');
    }
    await start();
  });
});

describe('an ask with one item that the agent repeats before it has the answer', { timeout: 60_000 }, () => {
  async function meanwhile(write: (text: string) => Promise<Sent>, words: string) {
    await start([VENUE]);
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    await sync();
    const waiting = await write(words);
    await sync();
    return { run, waiting, repeats: async () => { await agent.asks(run, [VENUE]); await sync(); } };
  }

  it.each(WAYS)('stays closed when the person wrote %s', async (_where, write) => {
    settles.set('The mill, please.', [VENUE]);
    const { waiting, repeats } = await meanwhile(write, 'The mill, please.');
    expect(open()).toEqual([]);
    const rung = rang.titles.length;
    await repeats();
    expect(open()).toEqual([]);
    await queue.begins(waiting);
    await agent.done(waiting.run);
    await sync();
    expect(open()).toEqual([]);
    expect(rang.titles).toHaveLength(rung);
  });

  it.each(WAYS)('stays open when the plan reads that the words, written %s, are about something else', async (_where, write) => {
    settles.set('Dim the lights in the hall.', []);
    const { waiting, repeats } = await meanwhile(write, 'Dim the lights in the hall.');
    // With one item the rules close the card at once, and the plan takes that back.
    await vi.waitFor(() => expect(open()).toHaveLength(1), { timeout: 5_000 });
    await repeats();
    expect(open()).toHaveLength(1);
    await queue.begins(waiting);
    await sync();
    expect(open()).toHaveLength(1);
  });

  it.each(WAYS.flatMap(([where, write]) => (['settle it', 'could be about anything', 'cannot be read', 'settle nothing'] as const).map((what) => [where, what, write] as const)))(
    'does not come back while the plan reads the words, written %s, and rings once when they %s', async (where, what, write) => {
      // The rules close the card at once with words that go out from it. Those that wait in T3 count for them once the agent begins on them.
      const isClosed = where === 'on the card';
      const words = 'The mill, please.';
      if (what === 'settle it') settles.set(words, [VENUE]);
      if (what === 'settle nothing') settles.set(words, []);
      if (what === 'cannot be read') fails = words;
      await start([VENUE]);
      const { run } = await sends('Look at the lights too.', { by: 'agent' });
      await sync();
      let go = () => {};
      hold = new Promise((resolve) => { go = resolve; });
      await write(words);
      const passes = async () => { for (let pass = 0; pass < 2; pass += 1) await server.sync.syncNow(true); };
      await passes();
      expect(open()).toHaveLength(isClosed ? 0 : 1);
      const rung = [...rang.titles];
      await agent.asks(run, [VENUE]);
      await passes();
      expect(open()).toHaveLength(isClosed ? 0 : 1);
      expect(rang.titles).toEqual(rung);
      go();
      await sync();
      expect(open()).toHaveLength(what === 'settle it' || (isClosed && what !== 'settle nothing') ? 0 : 1);
      expect(rang.titles).toEqual(rung);
    });

  it.each(WAYS)('is open again when what the person wrote %s never reaches the agent', async (_where, write) => {
    settles.set('The mill, please.', [VENUE]);
    const { waiting, repeats } = await meanwhile(write, 'The mill, please.');
    expect(open()).toEqual([]);
    await queue.drops(waiting);
    await sync();
    expect(open()).toHaveLength(1);
    await repeats();
    expect(open()).toHaveLength(1);
  });

  it.each(['is still open here', 'was closed by hand here'])('leaves the next one open that it was writing when an answer for this one went out on another computer, which %s, also without a plan', async (how) => {
    await start(['Send the invitations now?'], { reads: false });
    const first = open()[0];
    if (how === 'was closed by hand here') await sets(first, 'done');
    const { run } = await sends('Look at the lights too.', { by: 'agent' });
    const began = await now();
    // No line stands above it, so its ID alone tells which one it is for.
    const yes = await sends('Yes', { waits: true, id: fromThere(first.askMessageId) });
    t3.seedMessage(next('m'), 'th-1', 'assistant', `Here is where it stands.\n\n${block([HALL])}`, began, { runId: run, updatedAt: await now() });
    setRun(run, { status: 'completed' }, await now());
    await sync();
    await queue.begins(yes);
    await sync();
    expect(shown().map((card) => card.open)).toContainEqual([HALL]);
    await agent.done(yes.run);
    await sync();
    expect(shown().map((card) => card.open)).toContainEqual([HALL]);
  });

  it('closes with the second message in T3 while the plan still reads that the first one leaves it open', async () => {
    settles.set('Dim the lights in the hall.', []).set('The mill, please.', [VENUE]);
    await start([VENUE]);
    let go = () => {};
    hold = new Promise((resolve) => { go = resolve; });
    await sends('Dim the lights in the hall.', { waits: true });
    await server.sync.syncNow(true);
    await sends('The mill, please.', { waits: true });
    await now();
    go();
    await vi.waitFor(() => expect(open()).toHaveLength(1), { timeout: 5_000 });
    await sync();
    expect(open()).toEqual([]);
  });
});

describe('an ask that was one question before an update and is a list since', { timeout: 60_000 }, () => {
  const LIST = ['Call the bank about the new card', 'Sign the lease of the hall'];
  const ONE = `Two things: ${LIST.map((ask) => `- ${ask}`).join(' ')}`;
  const TEXT = `Here is where it stands.\n\nNEEDS YOU\nNeeds operator: Two things:\n${LIST.map((ask) => `- ${ask}`).join('\n')}\nDefault: wait`;
  /** The version before the update shows it as one question. Then `meanwhile` happens, and the update. */
  async function updated(meanwhile: (askId: string) => Promise<unknown> = async () => {}, { text = TEXT, was = [ONE], reads = false } = {}) {
    older.is = true;
    const askId = await agent.ends((await sends('Plan the Friday evening.')).run, text);
    await opens({ reads });
    expect(shown()).toEqual([{ open: was, settled: {} }]);
    await meanwhile(askId);
    await sync();
    const left = shown();
    await server.app.close();
    older.is = false;
    await opens({ reads: false });
    return { askId, left };
  }
  afterEach(() => { older.is = false; });
  const fromTheOther = (askId: string, words: string) => sends(`[Re: ${ONE}]\n\n${words}`, { id: fromThere(askId) });
  /** What the person does with the card itself. */
  const puts = async (status: 'snoozed' | 'hidden' | 'done', more = {}) => {
    const res = await server.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(open()[0].id)}/status`, payload: { status, ...more } });
    expect(res.statusCode, res.body).toBe(200);
  };
  const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  it('is closed by the answer to that one question from the inbox on another computer', async () => {
    const { askId } = await updated();
    expect(shown()).toEqual([{ open: LIST, settled: {} }]);
    await fromTheOther(askId, 'Yes, do both.');
    await sync();
    expect([shown(), server.store.listCards('done').map((card) => card.askMessageId)]).toEqual([[], [askId]]);
  });

  it.each<[string, (askId: string) => Promise<unknown>]>([
    ['from another computer', (askId) => fromTheOther(askId, 'Yes, do both.')],
    ['from another computer, with a number', (askId) => fromTheOther(askId, '1. Done.')],
    ['on its card', () => answers('Yes, do both.')],
    ['on its card, with a number', () => answers('1. Done.')],
    ['in T3', () => sends('Yes, do both.')],
  ])('stays closed when that one question had its answer before: %s', async (_where, write) => {
    const { left } = await updated(write);
    expect(left).toEqual([]);
    await sync();
    expect(shown()).toEqual([]);
    // Nor does it come back once the agent is done.
    await agent.done((await sends('Thanks.')).run);
    await sync();
    expect([shown(), all()]).toEqual([[], [expect.objectContaining({ status: 'done' })]]);
  });

  it.each([['snoozed', { snoozedUntil: inHours(20) }], ['hidden', {}], ['done', {}]] as const)('stays %s when the person had put it there', async (status, more) => {
    await updated(() => puts(status, more));
    await sync();
    expect([shown(), all().map((card) => [card.status, card.snoozedUntil])]).toEqual([[], [[status, status === 'snoozed' ? more.snoozedUntil : null]]]);
  });

  it('comes back as a list on the same card when its snooze ends', async () => {
    let id = '';
    await updated(async () => { id = open()[0].id; await puts('snoozed', { snoozedUntil: inHours(20) }); });
    server.store.updateCardStatus(id, 'snoozed', { snoozedUntil: inHours(-1) });
    await sync();
    expect([shown(), all().map((card) => card.id)]).toEqual([[{ open: LIST, settled: {} }], [id]]);
  });

  it('stays on its card while it is open, with the place that the person gave it', async () => {
    let before!: InboxCard;
    await updated(async () => { before = server.store.updateCardPriorityAndScore(open()[0].id, 'urgent', 110, [], true)!; });
    expect(shown()).toEqual([{ open: LIST, settled: {} }]);
    expect(all()).toMatchObject([{ id: before.id, priority: 'urgent', manualPriorityOverride: true, score: before.score, askCreatedAt: before.askCreatedAt }]);
    // It has no question that is new or was changed.
    expect(all()[0].metadata.changedItemIndices).toBeUndefined();
  });

  it.each<[string, () => Promise<Sent>]>([['on its card', () => answers('1. Move to Tuesday next week.')], ['in T3', () => sends('Move it to Tuesday, please.')]])(
    'keeps the day that the person gave the one question %s, for all that it asks', async (_where, write) => {
      moves = { [ONE]: { words: 'Tuesday', day: TUESDAY } };
      const { left } = await updated(write, { reads: true });
      expect(left).toEqual([{ open: [ONE], settled: {} }]);
      const days = () => open().map((card) => card.items.map((item) => [item.ask, item.needed?.day]));
      expect(days()).toEqual([LIST.map((ask) => [ask, TUESDAY])]);
      // A DONE of the agent takes it off the list no more than before the update.
      await agent.done((await sends('Thanks.')).run);
      await sync();
      expect(days()).toEqual([LIST.map((ask) => [ask, TUESDAY])]);
    });

  it('keeps the answer to one of two questions that have a default since', async () => {
    const TWO = ['Paint the door?', 'Order the lamp?'];
    await updated(() => presses(TWO[0], 'yes, in blue'), { text: `Here is where it stands.\n\nNEEDS YOU\nNeeds operator: (1) ${TWO[0]} (2) ${TWO[1]}\nDefault: I leave both for now`, was: TWO });
    expect(shown()).toEqual([{ open: [TWO[1]], settled: { [TWO[0]]: 'yes, in blue' } }]);
    expect(open()[0].items.map((item) => item.defaultAction)).toEqual(TWO.map(() => 'I leave both for now'));
  });

  it('is open again when the person opens the card once more after the update', async () => {
    await updated(() => answers('Yes, do both.'));
    await sets(all()[0], 'open');
    await sync();
    expect([shown().map((card) => card.open), all()]).toEqual([[LIST], [expect.objectContaining({ status: 'open' })]]);
  });

  it('is asked anew when the agent changed the message since the answer', async () => {
    const { askId } = await updated(() => answers('Yes, do both.'));
    const at = all()[0].askCreatedAt;
    t3.seedMessage(askId, 'th-1', 'assistant', TEXT.replace('Default', '- Pay the printer\nDefault'), at, { runId: 'run-2' });
    changed();
    await sync();
    expect(shown()).toEqual([{ open: [...LIST, 'Pay the printer'], settled: {} }]);
  });

  it('stays closed when a plan had read that nothing on it waits', async () => {
    await updated(async () => {
      const [{ id, metadata }] = open();
      server.store.updateCardStatus(id, 'done', { resolutionNote: 'no_operator_action_needed' });
      server.store.updateCardMetadata(id, { ...metadata, closedByReading: { at: new Date().toISOString() } });
    });
    await sync();
    expect([shown(), all()]).toEqual([[], [expect.objectContaining({ status: 'done' })]]);
  });

  it('is asked when its card had only closed as a double, or because it seemed to ask nothing', async () => {
    for (const resolutionNote of ['superseded_duplicate', 'no_operator_action_needed']) {
      await updated(async () => { server.store.updateCardStatus(open()[0].id, 'done', { resolutionNote }); });
      expect(shown(), resolutionNote).toEqual([{ open: LIST, settled: {} }]);
      await server.app.close();
      fs.rmSync(t3.file('dusk.sqlite'));
      t3.cleanup();
      runs.clear();
      t3 = createHarness();
      t3.seedThread('th-1');
    }
    await opens({ reads: false });
  });
});

describe('an ask of which the version before an update left a question out', { timeout: 60_000 }, () => {
  const [PRICE, HEADLINE] = ['Approve the new price', 'Say which headline you like'];
  const textOf = (first: string) => `Here is where it stands.\n\nNEEDS YOU\nNeeds operator: ${first}\nDefault: the old one\n\nNeeds operator: ${HEADLINE}\nDefault: the first one`;
  /** That version stopped at the blank line, so its card shows the first question alone. */
  async function updated(meanwhile: () => Promise<unknown>, { first = PRICE, reads = false } = {}) {
    older.stops = true;
    await agent.ends((await sends('Plan the Friday evening.')).run, textOf(first));
    await opens({ reads });
    expect(shown()).toEqual([{ open: [first], settled: {} }]);
    await meanwhile();
    await sync();
    const left = shown();
    await server.app.close();
    older.stops = false;
    await opens({ reads: false });
    return left;
  }
  afterEach(() => { older.stops = false; });

  const YES = 'Yes, take it.';
  it.each<[string, () => Promise<unknown>, string, boolean]>([
    ['with a press', () => presses(PRICE, 'take it'), 'take it', false],
    ['in T3, where a plan can read it', () => sends(YES), YES, true],
  ])('asks the other one once the first had its answer %s, which stands', async (_where, write, words, reads) => {
    settles = new Map([[YES, [PRICE]]]);
    expect(await updated(write, { reads })).toEqual([]);
    expect(shown()).toEqual([{ open: [HEADLINE], settled: { [PRICE]: words } }]);
    await sync();
    expect([shown(), all()]).toEqual([[{ open: [HEADLINE], settled: { [PRICE]: words } }], [expect.objectContaining({ status: 'open' })]]);
  });

  it.each([true, false])('asks both when an answer had closed its card as a whole, where a plan can read: %s', async (reads) => {
    expect(await updated(() => answers(YES), { reads })).toEqual([]);
    expect(shown()).toEqual([{ open: [PRICE, HEADLINE], settled: {} }]);
  });

  it('asks the other one when its card had closed by itself', async () => {
    const first = 'Merge example/shop#7';
    await updated(async () => { server.store.updateCardStatus(open()[0].id, 'done', { resolutionNote: 'pr_merged' }); }, { first });
    expect(shown().map((card) => card.open)).toEqual([[first, HEADLINE]]);
  });

  it('stays away when the person had dismissed it', async () => {
    await updated(() => sets(open()[0], 'hidden'));
    expect([shown(), all().map((card) => card.status)]).toEqual([[], ['hidden']]);
  });

  it.each<[string, () => Promise<Sent>]>([['on its card', () => answers('1. Move to Tuesday next week.')], ['in T3', () => sends('Move it to Tuesday, please.')]])(
    'leaves the day that the person gave the first one %s with that one', async (_where, write) => {
      moves = { [PRICE]: { words: 'Tuesday', day: TUESDAY } };
      expect(await updated(write, { reads: true })).toEqual([{ open: [PRICE], settled: {} }]);
      expect(open().map((card) => card.items.map((item) => [item.ask, item.needed?.day]))).toEqual([[[PRICE, TUESDAY], [HEADLINE, undefined]]]);
    });
});

describe('an ask that an update words like an older one', { timeout: 60_000 }, () => {
  const LIST = ['Call the bank about the new card', 'Sign the lease of the hall'];
  afterEach(() => { older.is = false; });

  it.each([['hidden', {}], ['snoozed', { snoozedUntil: new Date(Date.now() + 20 * 3_600_000).toISOString() }], ['done', {}]] as const)(
    'keeps its card when the person had put the older one to %s', async (status, more) => {
      older.is = true;
      await agent.asks((await sends('Plan the Friday evening.')).run, LIST);
      await opens({ reads: false });
      expect(shown()).toEqual([{ open: LIST, settled: {} }]);
      const [first] = open();
      server.store.updateCardStatus(first.id, status, more);
      await agent.ends((await sends('And now?')).run, `Here is where it stands.\n\nNEEDS YOU\nNeeds operator: Two things:\n${LIST.map((ask) => `- ${ask}`).join('\n')}\nDefault: wait`);
      await sync();
      const [second] = open();
      expect([open().length, second.id === first.id]).toEqual([1, false]);
      await server.app.close();
      older.is = false;
      await opens({ reads: false });
      await sync();
      expect([shown(), open().map(({ id }) => id), server.store.getCardById(first.id)?.status]).toEqual([[{ open: LIST, settled: {} }], [second.id], status]);
    });
});
