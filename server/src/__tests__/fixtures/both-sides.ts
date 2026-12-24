import fs from 'node:fs';
import { expect, vi } from 'vitest';
import { createApp } from '../../index.js';
import { EnvironmentAggregator } from '../../t3-host/aggregator.js';
import type { InboxCard } from '../../types.js';
import { createHarness } from './inbox-harness.js';
import { cleanUp, fakeT3, startInbox } from './one-thread.js';

type Dusk = Awaited<ReturnType<typeof createApp>>;

/** One thread in T3 and the Dusk that shows what its agent asks, on one of the two ways that Dusk reads a thread. */
export interface Side {
  dusk: Pick<Dusk, 'app' | 'store'>;
  /** What the cards call the thread. */
  threadId: string;
  /** Writes something in T3 and returns the ID of the message. What the agent says belongs to the run that `to` started, or to the last one. */
  say(role: 'user' | 'assistant', by: string, text: string, to?: string): Promise<string>;
  /** The message that started the last run. */
  turn(): string;
  /** Dusk reads all that was said. */
  read(): Promise<unknown>;
  /** What the agent got from Dusk. */
  sent(): string[];
  /** The clocks of T3 and of Dusk go on. */
  passes(minutes: number): void;
  /** Dusk starts again on what it has. */
  restart(): Promise<void>;
  end(): Promise<void>;
}

/** An early day, so that whatever a test says under DONE counts. */
const DONE_RULE_FROM = '2026-01-01T00:00:00.000Z';

/** The history reader reads the thread in T3's database. */
export async function onThisComputer({ quick = false } = {}) {
  const t3 = createHarness();
  t3.seedThread('th-1');
  let last = Date.now() - 60_000;
  let turn = '';
  /** The next moment: after all that happened before it, and before all that happens after it. */
  const now = async () => {
    last = Math.max(last + 1, Date.now());
    while (Date.now() <= last) await new Promise((resolve) => { setTimeout(resolve, 1); });
    return new Date(last).toISOString();
  };
  const say: Side['say'] = async (role, by, text, to) => {
    const id = `m-${t3.projection.prepare('SELECT count(*) AS n FROM orchestration_v2_projection_messages').get()!.n}`;
    if (role === 'user') turn = id;
    t3.seedMessage(id, 'th-1', role, text, await now(), { createdBy: by, runId: `run-${to || turn}` });
    // The reader notices a change of the database by the time of its file.
    const { mtimeMs } = fs.statSync(t3.file('statev2.sqlite'));
    fs.utimesSync(t3.file('statev2.sqlite'), new Date(mtimeMs + 5000), new Date(mtimeMs + 5000));
    return id;
  };
  const sent: string[] = [];
  const read = (): Promise<unknown> => (quick ? dusk.sync.syncT3Fast() : dusk.sync.syncNow(false));
  const start = async () => {
    dusk = await createApp({ dbPath: t3.file('dusk.sqlite'), disableTimer: true, configOverride: t3.config, uploadsDir: t3.dir });
    if (dusk.store.getMeta('done_rule_from') === null) dusk.store.setMeta('done_rule_from', DONE_RULE_FROM);
    // An answer lands in the thread as T3 writes it, and starts a run of its own.
    vi.spyOn(dusk.environments, 'localReply').mockImplementation(async (_threadId, text) => {
      sent.push(text);
      return { ok: true, stdout: JSON.stringify({ messageId: await say('user', 'user', text) }), stderr: '' };
    });
    await read();
  };
  let dusk: Dusk;
  await say('user', 'user', 'Set up the shop.');
  await start();
  return {
    t3, threadId: 'th-1', get dusk() { return dusk; }, say, read,
    turn: () => turn,
    sent: () => sent,
    passes: (minutes: number) => { vi.setSystemTime(last = Date.now() + minutes * 60_000); },
    async restart() { await dusk.app.close(); await start(); },
    async end() { await dusk.app.close(); t3.cleanup(); vi.restoreAllMocks(); },
  } satisfies Side & { t3: unknown };
}

/** The connection to T3 on another machine sends the thread. */
export async function onALinkedMachine() {
  const t3 = await fakeT3('studio', '', 'The shop is set up.');
  Object.assign(t3.session, { expiresAt: Date.now() + 7 * 86_400_000 });
  let shown = new Set<string>();
  const { update } = EnvironmentAggregator.prototype;
  vi.spyOn(EnvironmentAggregator.prototype, 'update').mockImplementation(function (this: EnvironmentAggregator, id, event) {
    const forCards = update.call(this, id, event);
    if (event.type === 'projection') shown = new Set(event.projection.messages.map((message) => message.id));
    return forCards;
  });
  let dusk = await startInbox(t3);
  dusk.store.setMeta('done_rule_from', DONE_RULE_FROM);
  const read = async () => {
    shown.clear();
    t3.update();
    await vi.waitFor(() => { if (!shown.has(t3.newest())) throw new Error('Dusk has not read the last message yet'); }, { timeout: 5000, interval: 5 });
  };
  return {
    t3, threadId: '@studio/thread-1', get dusk() { return dusk; }, read,
    say: async (role, by, text, to) => (role === 'assistant' ? t3.agent(text, to) : by === 'user' ? t3.person(text) : t3.otherAgent(text)),
    turn: () => t3.answerIds().at(-1) ?? '',
    sent: () => t3.state.commands.map(({ text }) => text),
    passes: (minutes: number) => { vi.setSystemTime(t3.passes(minutes)); },
    async restart() { await dusk.close(); dusk = await startInbox(t3, { dbPath: dusk.dbPath }); await read(); },
    end: cleanUp,
  } satisfies Side & { t3: unknown };
}

export const SIDES = [['on this computer', onThisComputer], ['on a linked machine', onALinkedMachine]] as const;

export type Point = string | [ask: string, byDefault: string];
/** The last lines of a message that asks this, or nothing. */
export const lines = (state: string, points: Point[]) => [state, ...(points.length ? points : ['none'])
  .map((point) => (typeof point === 'string' ? [point, 'none'] : point)).flatMap(([ask, byDefault]) => [`Needs operator: ${ask}`, `Default: ${byDefault}`])].join('\n');

/** What is said in the thread of a side, and what a person sees of its cards and does on them. */
export function talk(side: () => Side) {
  const all = () => side().dusk.store.listThreadCards(side().threadId).sort((a, b) => Date.parse(a.askCreatedAt) - Date.parse(b.askCreatedAt));
  const waiting = () => all().filter((card) => card.status === 'open' || card.status === 'snoozed');
  const asks = (cards = waiting()) => cards.map((card) => card.items.map((item) => item.ask));
  /** The agent ends a message with these lines and Dusk reads it. `to`: the message whose run it does so in, or else a new one. */
  const agent = async (state: string, points: Point[], { to = '', words = 'The import goes on.' } = {}) => {
    if (!to) to = await side().say('user', 'agent', 'Go on.');
    const id = await side().say('assistant', 'agent', `${words}\n\n${lines(state, points)}`, to);
    await side().read();
    return id;
  };
  const request = (card: InboxCard, route: string, payload: object) =>
    side().dusk.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/${route}`, payload });
  const post = async (card: InboxCard, route: string, payload: object) => {
    const res = await request(card, route, payload);
    expect(res.statusCode, res.body).toBe(200);
  };
  return {
    all, waiting, asks, agent, request, post,
    /** The one card that waits for the person. */
    only(): InboxCard {
      expect(asks()).toHaveLength(1);
      return waiting()[0];
    },
    reports: (points: Point[], opts = {}) => agent('RUNNING', points, opts),
    /** Another agent sends this one on, and it says this. */
    async saysNext(words: string) {
      await side().say('assistant', 'agent', words, await side().say('user', 'agent', 'Go on.'));
      await side().read();
    },
    /** The person writes in T3 itself. */
    async types(words: string) {
      const id = await side().say('user', 'user', words);
      await side().read();
      return id;
    },
    /** The person answers one question of a card. */
    decides: (card: InboxCard, ask: string, overrideText = 'Yes, do it.') => post(card, 'decide', {
      decisions: [{ index: card.items.findIndex((item) => item.ask === ask), choice: 'override', overrideText }] }),
    closes: (card: InboxCard) => post(card, 'status', { status: 'done', note: 'marked_done_in_inbox' }),
    opens: (card: InboxCard) => post(card, 'status', { status: 'open' }),
    snoozes: (card: InboxCard) => post(card, 'status', { status: 'snoozed', snoozedUntil: new Date(Date.now() + 86_400_000).toISOString() }),
  };
}
