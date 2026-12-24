import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import type { InboxCard } from '../types.js';
import { createHarness } from './fixtures/inbox-harness.js';

vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
vi.mock('../collectors/trackers.js', async () => (await import('./fixtures/quiet-sources.js')).quietTrackers('2026-12-24'));
vi.mock('../services/push.js', async () => (await import('./fixtures/quiet-sources.js')).quietPush());

type Point = string | [ask: string, byDefault: string];
const lines = (state: string, points: Point[]) => [state, ...(points.length ? points : ['none'])
  .map((point) => (typeof point === 'string' ? [point, 'none'] : point)).flatMap(([ask, byDefault]) => [`Needs operator: ${ask}`, `Default: ${byDefault}`])].join('\n');

const DAY = 'Pick the day for the Northwind workshop, Tuesday or Thursday.';
const DAY_AGAIN = 'Which day for the Northwind workshop: Tuesday or Thursday?';
const LIST = 'Approve the new price list before it goes to print.';
const LIST_AGAIN = 'The new price list still waits for your approval, so that we can print it.';
const LOGO = 'Say which logo the summer page gets.';
const TONE = 'Pick the tone of the April newsletter.';

let t3: ReturnType<typeof createHarness>;
let server: Awaited<ReturnType<typeof createApp>>;
let last: number;
/** The message that started the run that the agent is on. */
let turn: string;

/** The next moment: after all that happened before it, and before all that happens after it. */
async function now(): Promise<string> {
  last = Math.max(last + 1, Date.now());
  while (Date.now() <= last) await new Promise((resolve) => { setTimeout(resolve, 1); });
  return new Date(last).toISOString();
}

/** Writes something in T3. A message to the agent starts a run, and what the agent says belongs to one. */
async function say(role: 'user' | 'assistant', text: string, { by = role === 'user' ? 'user' : 'agent', to = turn } = {}) {
  const id = `m-${t3.projection.prepare('SELECT count(*) AS n FROM orchestration_v2_projection_messages').get()!.n}`;
  if (role === 'user') to = turn = id;
  t3.seedMessage(id, 'th-1', role, text, await now(), { createdBy: by, runId: `run-${to}` });
  // The reader notices a change of the database by the time of its file.
  const { mtimeMs } = fs.statSync(t3.file('statev2.sqlite'));
  fs.utimesSync(t3.file('statev2.sqlite'), new Date(mtimeMs + 5000), new Date(mtimeMs + 5000));
  return id;
}

let read: () => Promise<unknown>;
const all = () => server.store.listThreadCards('th-1').sort((a, b) => Date.parse(a.askCreatedAt) - Date.parse(b.askCreatedAt));
const waiting = () => all().filter((card) => card.status === 'open' || card.status === 'snoozed');
const asks = (cards = waiting()) => cards.map((card) => card.items.map((item) => item.ask));
/** The one card that waits for the person. */
function only(): InboxCard {
  expect(asks()).toHaveLength(1);
  return waiting()[0];
}

/** The agent ends a message with these lines and Dusk reads it. `to`: the message whose run it does so in, or else a new one. */
async function agent(state: string, points: Point[], { to = '', words = 'The import goes on.' } = {}) {
  if (!to) to = await say('user', 'Go on.', { by: 'agent' });
  const id = await say('assistant', `${words}\n\n${lines(state, points)}`, { to });
  await read();
  return id;
}
const reports = (points: Point[], opts = {}) => agent('RUNNING', points, opts);

async function post(card: InboxCard, route: string, payload: object) {
  const res = await server.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/${route}`, payload });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
/** What the agent got from Dusk. */
const sent = () => vi.mocked(server.environments.localReply).mock.calls.map(([, text]) => text);
/** The person answers one question of a card. */
const decides = (card: InboxCard, ask: string, overrideText = 'Yes, do it.') => post(card, 'decide', {
  decisions: [{ index: card.items.findIndex((item) => item.ask === ask), choice: 'override', overrideText }] });
const closes = (card: InboxCard) => post(card, 'status', { status: 'done', note: 'marked_done_in_inbox' });
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();
const snoozes = (card: InboxCard) => post(card, 'status', { status: 'snoozed', snoozedUntil: tomorrow() });

async function start() {
  server = await createApp({ dbPath: t3.file('dusk.sqlite'), disableTimer: true, configOverride: t3.config, uploadsDir: t3.dir });
  if (!server.store.getMeta('done_rule_from')) server.store.setMeta('done_rule_from', '2026-01-01T00:00:00.000Z');
  // An answer lands in the thread as T3 writes it, and starts a run of its own.
  vi.spyOn(server.environments, 'localReply').mockImplementation(async (_threadId, text) => ({
    ok: true, stdout: JSON.stringify({ messageId: await say('user', text) }), stderr: '',
  }));
  await read();
}

beforeEach(async () => {
  last = Date.now() - 60_000;
  read = () => server.sync.syncNow(false);
  t3 = createHarness();
  t3.seedThread('th-1');
  await say('user', 'Set up the shop.');
  await start();
});

afterEach(async () => {
  await server.app.close();
  t3.cleanup();
  vi.restoreAllMocks();
});

describe('the card of what an agent asks while it goes on', { timeout: 60_000 }, () => {
  it.each([['whole', () => server.sync.syncNow(false)], ['quick', () => server.sync.syncT3Fast()]])(
  'stays the same from report to report, whatever the words, in a %s reading', async (_which, reading) => {
    read = reading;
    await reports([DAY, LIST]);
    const first = only();
    expect(first).toMatchObject({ status: 'open', priority: 'normal', kind: 'decision', items: [{ ask: DAY }, { ask: LIST }] });
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(only()).toMatchObject({ id: first.id, askCreatedAt: first.askCreatedAt, items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
    expect(all()).toHaveLength(1);
  });

  it('changes nothing when it is read again, also after a restart', async () => {
    await reports([DAY, LIST]);
    await reports([DAY_AGAIN, LIST_AGAIN]);
    const before = all();
    await read();
    await server.app.close();
    await start();
    expect(all()).toEqual(before);
  });

  it('loses what is no longer asked, closes with nothing left, and opens again when it is asked again', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await reports([LIST_AGAIN]);
    expect(only()).toMatchObject({ id, items: [{ ask: LIST_AGAIN }] });
    await reports([]);
    expect(all()).toMatchObject([{ id, status: 'done', resolutionNote: 'superseded_in_t3' }]);
    const again = await reports([LIST]);
    expect(only()).toMatchObject({ id, status: 'open', askMessageId: again, items: [{ ask: LIST }] });
  });

  it('stays snoozed with the same questions, and comes back with a new one', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await snoozes(only());
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(only()).toMatchObject({ id, status: 'snoozed', items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
    await reports([LIST, LOGO]);
    expect(only()).toMatchObject({ id, status: 'open', items: [{ ask: LIST }, { ask: LOGO }] });
  });

  it('leaves out what was answered on it until the agent has read that and asks again', async () => {
    await reports([DAY, LIST]);
    const card = only();
    const run = turn;
    await decides(card, DAY, 'Tuesday.');
    const answered = turn;
    // The agent was in the middle of a run, and T3 gives it the answer after that.
    await reports([DAY_AGAIN, LIST_AGAIN], { to: run });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST_AGAIN }] });
    // What is left takes its answer, which says what it is for, because the message asks two things.
    await post(only(), 'reply', { message: 'Not yet, two prices are wrong.', markDone: false });
    expect(sent().at(-1)).toBe(`[Re: ${LIST_AGAIN}]\n\nNot yet, two prices are wrong.`);
    await reports([DAY, LIST], { to: run });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST }] });
    await reports([DAY_AGAIN, LIST_AGAIN], { to: answered });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
  });

  it.each<[string, (card: InboxCard) => Promise<unknown>]>([
    ['one by one', async (card) => { await decides(card, LIST); await decides(card, DAY, 'Tuesday.'); }],
    ['in one go', (card) => post(card, 'reply', { message: 'Tuesday, and print the list.' })],
    ['with its defaults', (card) => post(card, 'take-default', {})],
  ])('stays closed with what was answered %s, until the agent has read that', async (_how, answers) => {
    const points: Point[] = [[DAY, 'Tuesday.'], [LIST, 'Print it on Friday.']];
    await reports(points);
    const run = turn;
    const { id } = only();
    await answers(only());
    expect(all()).toMatchObject([{ id, status: 'done' }]);
    expect(sent().every((text) => text.startsWith('[Re: '))).toBe(true);
    const answered = turn;
    await reports([[DAY_AGAIN, 'Tuesday.'], [LIST_AGAIN, 'Print it on Friday.']], { to: run });
    expect(asks()).toEqual([]);
    await reports(points, { to: answered });
    expect(asks()).toEqual([[DAY, LIST]]);
  });

  it('takes no answer to words that the agent changed meanwhile, and none is lost', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await say('user', 'Go on.', { by: 'agent' });
    await say('assistant', `Page 4 is in.\n\n${lines('RUNNING', [DAY_AGAIN, LIST])}`);
    const payload = { decisions: [{ index: 0, choice: 'override', overrideText: 'Tuesday.' }] };
    const url = `/api/cards/${encodeURIComponent(card.id)}/decide`;
    const refused = await server.app.inject({ method: 'POST', url, payload });
    expect([refused.statusCode, refused.json().dispatchFailedBeforeDelivery]).toEqual([409, true]);
    expect(sent()).toEqual([]);
    // What it asks in the same words still takes one.
    await decides(card, LIST);
    await read();
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: DAY_AGAIN }] });
  });

  it('stays closed as the person closed it, and only what is new makes another', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await closes(card);
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(asks()).toEqual([]);
    await reports([DAY, LIST, LOGO]);
    expect(only()).toMatchObject({ items: [{ ask: LOGO }] });
    expect(only().id).not.toBe(card.id);
    expect(server.store.getCardById(card.id)).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox', items: [{ ask: DAY }, { ask: LIST }] });
    // The new one goes on like the first.
    const { id } = only();
    await reports([DAY_AGAIN, LIST_AGAIN, LOGO]);
    expect(only()).toMatchObject({ id, items: [{ ask: LOGO }] });
  });

  it('stays open beside the reports when its closing was undone, as one card', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await closes(card);
    await post(all()[0], 'status', { status: 'open' });
    await read();
    expect(only()).toMatchObject({ id: card.id, status: 'open' });
    await reports([DAY_AGAIN, LIST_AGAIN]);
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: DAY_AGAIN }, { ask: LIST_AGAIN }] });
  });

  it('closes with words typed in T3, and opens again when the agent asks once more after them', async () => {
    await reports([LIST]);
    const card = only();
    const run = turn;
    const typed = await say('user', 'The price list is fine, print it.');
    await read();
    expect(all()).toMatchObject([{ id: card.id, status: 'done', resolutionNote: 'answered_in_t3' }]);
    await reports([LIST_AGAIN], { to: run });
    expect(asks()).toEqual([]);
    await reports([LIST], { to: typed });
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST }] });
  });

  it('closes with a merged pull request, also when the next report has not heard of that', async () => {
    const MERGE = 'Please review and merge northwind/shop#12.';
    const tracks = (state: string) => t3.seedThread('th-1', 0, 'Alpha th-1', {
      extraPayload: { pullRequests: [{ repository: 'northwind/shop', number: 12, snapshot: { state } }] } });
    tracks('OPEN');
    await reports([MERGE]);
    const { id } = only();
    tracks('MERGED');
    await reports([MERGE]);
    await reports(['Merge northwind/shop#12.']);
    expect(all()).toMatchObject([{ id, status: 'done', resolutionNote: 'pr_merged' }]);
    // What is asked besides that shows.
    await reports([MERGE, LIST]);
    expect(only()).toMatchObject({ items: [{ ask: MERGE }, { ask: LIST }] });
  });

  it('is there however much the agent says after it', async () => {
    await reports([DAY, LIST]);
    const card = only();
    for (let i = 0; i < 90; i += 1) await say('assistant', `Page ${i} is in.`);
    await read();
    expect(only()).toMatchObject({ id: card.id, status: 'open' });
    await decides(only(), LIST);
    expect(server.store.getCardById(card.id)?.status).toBe('open');
  });
});

describe('a question that the agent stops for', { timeout: 60_000 }, () => {
  it('takes over the card of the report, also a snoozed one, and is no quiet one', async () => {
    await reports([DAY, LIST]);
    const card = only();
    await snoozes(card);
    await agent('NEEDS YOU', [DAY_AGAIN]);
    expect(only()).toMatchObject({ id: card.id, status: 'open', items: [{ ask: DAY_AGAIN }] });
    expect(only().metadata.closingState).not.toBe('RUNNING');
    expect(all()).toHaveLength(1);
  });

  it('is not asked a second time by the reports after it', async () => {
    await agent('NEEDS YOU', [DAY]);
    const card = only();
    const run = turn;
    await reports([DAY_AGAIN]);
    await reports([DAY, LOGO]);
    expect(asks()).toEqual([[DAY], [LOGO]]);
    expect(waiting()[0].id).toBe(card.id);
    await decides(card, DAY, 'Tuesday.');
    const answered = turn;
    await reports([DAY_AGAIN, LOGO], { to: run });
    expect(asks()).toEqual([[LOGO]]);
    await reports([DAY_AGAIN, LOGO], { to: answered });
    expect(asks()).toEqual([[DAY_AGAIN, LOGO]]);
  });

  it('leaves the card of a report alone when it names nothing of it, and closes it as the agent went on', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await agent('NEEDS YOU', [LOGO]);
    expect(asks()).toEqual([[LOGO]]);
    expect(only().id).not.toBe(id);
    expect(server.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
  });

  it('comes on a card of its own when a run failed, and the report stays', async () => {
    await reports([DAY, LIST]);
    const { id } = only();
    await say('user', 'Go on.', { by: 'agent' });
    await say('assistant', 'The import stopped.\n\nFAILED');
    await read();
    expect(waiting().map((card) => [card.id === id, card.kind])).toEqual([[true, 'decision'], [false, 'failed_run']]);
  });
});

describe('what an agent asks when it is done', { timeout: 60_000 }, () => {
  it('waits quietly, goes on in other words, and does not leave with a report', async () => {
    await agent('DONE', [LIST]);
    const card = only();
    expect(card).toMatchObject({ status: 'open', priority: 'low' });
    await agent('DONE', [LIST_AGAIN, DAY]);
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST_AGAIN }, { ask: DAY }] });
    await reports([LIST, LOGO]);
    expect(asks()).toEqual([[LIST_AGAIN, DAY], [LOGO]]);
    await reports([]);
    expect(only().id).toBe(card.id);
    await agent('NEEDS YOU', [LIST, DAY_AGAIN]);
    expect(only()).toMatchObject({ id: card.id, items: [{ ask: LIST }, { ask: DAY_AGAIN }] });
    expect(only().priority).not.toBe('low');
  });
});

describe('beside other cards of the thread', { timeout: 60_000 }, () => {
  it('counts among the ten that a thread shows', async () => {
    const other = (i: number) => `Pick colour ${i} for room ${i}.`;
    for (let i = 0; i < 10; i += 1) await agent('NEEDS YOU', [other(i)]);
    await reports([DAY]);
    await reports([DAY_AGAIN]);
    expect(waiting()).toHaveLength(10);
    while (!asks().flat().includes(DAY_AGAIN)) await decides(waiting().at(-1)!, waiting().at(-1)!.items[0].ask).then(read);
    expect(waiting().length).toBeGreaterThan(0);
  });
});

describe('a card from an earlier version, which read less in the same message', { timeout: 60_000 }, () => {
  const LISTED = ['NEEDS YOU', 'Needs operator:', `1. ${DAY}`, `2. ${LIST}`, 'Default: 1. Tuesday. 2. Print it on Friday.'].join('\n');
  const asEarlier = (card: InboxCard, status: string, note: string | null) => server.store.db.prepare(
    `UPDATE cards SET fingerprint = 'an earlier one', items_json = '[]', title = 'x', summary = 'x', status = ?, resolution_note = ?,
       resolved_at = ? WHERE id = ?`).run(status, note, note && new Date().toISOString(), card.id);

  it.each([['open', null, 1], ['done', 'Tuesday, and print it.', 0]])('stays one card when it is %s', async (status, note, left) => {
    await say('assistant', `Two things are open.\n\n${LISTED}`);
    await read();
    const { id } = only();
    asEarlier(only(), status, note);
    await server.app.close();
    await start();
    expect(all()).toMatchObject([{ id, status, items: [{ ask: DAY, defaultAction: 'Tuesday.' }, { ask: LIST, defaultAction: 'Print it on Friday.' }] }]);
    expect(waiting()).toHaveLength(left);
  });
});
