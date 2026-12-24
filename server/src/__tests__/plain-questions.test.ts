import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboxCard } from '../types.js';
import {
  anotherMachine, at, cleanUp, database, DONE, dusk, later, listed, NEEDS, pair, said, type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

const QUESTION = 'The new start page is ready and the tests pass.\n\nShould I publish it now, or wait until Monday?';
const OFFER = 'The total now includes the shipping cost, and all tests pass.\n\nWant me to add a note to the changelog as well?';

/** A thread whose agent stopped at this message. */
const stopped = (id: string, title: string, text = QUESTION, extra: Record<string, unknown> = {}): [Listed, Said[]] =>
  [listed(id, title, extra), [said(`${id}-start`, 'user', 'Please begin.', 0), said(`${id}-ask`, 'assistant', text, 1)]];
/** The same thread some minutes later, with more messages. */
const wentOn = ([row, messages]: [Listed, Said[]], minute: number, more: Said[], extra: Record<string, unknown> = {}): [Listed, Said[]] => {
  const byPerson = more.filter((m) => m.role === 'user').at(-1);
  return [{ ...row, updatedAt: at(minute), ...(byPerson && { latestUserMessageAt: byPerson.createdAt, latestUserAuthoredMessageAt: byPerson.createdAt }), ...extra },
    [...messages, ...more]];
};
/** Its next run, which works or is over. */
const run = (id: string, n: number, from: number, to: number | null = null) => ({
  latestRunId: `run:${id}:${n}`, latestRunStartedAt: at(from), latestRunCompletedAt: to && at(to), activeRunId: to ? null : `run:${id}:${n}`,
  status: to ? 'completed' : 'running',
});
/** Tells Dusk what T3 holds now, as a new connection does. */
const tell = (t3: Machine, ...[row, messages]: [Listed, Said[]]) => { t3.hold(row, messages); t3.drop(); };
/** Waits until the threads with an open card are these. */
const open = (d: Dusk, ...threads: string[]) => vi.waitFor(async () => expect(await d.cards()).toEqual(threads.sort()), { timeout: 5000 });
const byThread = async (d: Dusk, title: string) => (await d.board())[title];

describe('A question an agent asks in plain words', () => {
  it('is a card with the question on top, alerts once, and is answered in its thread like any other', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('page', 'New start page'));
    const d = await dusk(t3);
    await open(d, 'page');
    const card = await byThread(d, 'New start page');
    expect(card).toMatchObject({
      status: 'open', kind: 'decision', priority: 'normal', askMessageId: 'page-ask', askCreatedAt: at(1), body: QUESTION,
      title: 'New start page: Should I publish it now, or wait until Monday?', summary: 'Should I publish it now, or wait until Monday?',
      recommendedDefault: null, reversibleDefault: false, environmentName: 'Studio', threadId: '@studio/page',
    });
    expect(card.items).toHaveLength(1);
    await vi.waitFor(() => expect(d.alerts).toEqual([card.id]));
    expect((await d.call('GET', '/snapshot')).body.counts.needsYou).toBe(1);
    expect(d.environments.liveThreads(() => true)).toMatchObject([{ title: 'New start page', status: 'needs_you' }]);

    expect(await d.answer('page', 'Publish it now.')).toEqual([200, undefined]);
    expect(t3.state.answers).toEqual(['page: Publish it now.']);
    expect(await d.cards()).toEqual([]);
    expect(await byThread(d, 'New start page')).toMatchObject({ id: card.id, status: 'done', resolutionNote: 'Publish it now.' });
  });

  it('is quiet and never alerts when the agent is done and only offers more', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('total', 'Shipping cost', OFFER));
    t3.hold(...stopped('photos', 'Sort the photos', 'All 40 photos are sorted by date. Let me know if you want them by place too.'));
    const d = await dusk(t3);
    await open(d, 'total');
    expect(await byThread(d, 'Shipping cost')).toMatchObject({ priority: 'low', summary: 'Want me to add a note to the changelog as well?' });
    await later();
    expect(d.alerts).toEqual([]);
  });

  it('closes when the person answers in T3 and when the agent writes something newer', async () => {
    const t3 = await anotherMachine();
    const [here, on] = [stopped('here', 'Answered in T3'), stopped('on', 'Went on')];
    t3.hold(...here);
    t3.hold(...on);
    const d = await dusk(t3);
    await open(d, 'here', 'on');
    t3.hold(...wentOn(here, 2, [said('here-yes', 'user', 'Publish it now.', 2)], run('here', 2, 2)));
    tell(t3, ...wentOn(on, 3, [said('on-more', 'assistant', 'I checked the links in the meantime. They all work.', 3)], run('on', 2, 2, 3)));
    await open(d);
    expect(await d.board()).toMatchObject({
      'Answered in T3': { status: 'done', resolutionNote: 'answered_in_t3' }, 'Went on': { status: 'done', resolutionNote: 'superseded_in_t3' },
    });
  });

  it('gives way to a newer question of its thread, which alerts anew', async () => {
    const t3 = await anotherMachine();
    const thread = stopped('page', 'New start page');
    t3.hold(...thread);
    const d = await dusk(t3);
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const next = 'It is online.\n\nI could not reach the old address. Should I remove the redirect?';
    tell(t3, ...wentOn(thread, 4, [said('page-yes', 'user', 'Publish it now.', 2), said('page-next', 'assistant', next, 4)], run('page', 2, 2, 4)));
    await vi.waitFor(async () => expect(await byThread(d, 'New start page')).toMatchObject({ status: 'open', askMessageId: 'page-next' }), { timeout: 5000 });
    expect(await d.cards()).toEqual(['page']);
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });

  it('leaves the list while the agent is at work, and is back without a second alert when it stops there again', async () => {
    const t3 = await anotherMachine();
    const thread = stopped('page', 'New start page');
    t3.hold(...thread);
    const d = await dusk(t3);
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const { id } = await byThread(d, 'New start page');
    // Nothing says yet what the new run is for: the agent may have been woken, or another one wrote to it.
    t3.send(t3.updated({ ...thread[0], ...run('page', 2, 2), updatedAt: at(2) }));
    await open(d);
    expect(await byThread(d, 'New start page')).toMatchObject({ status: 'done', resolutionNote: 'working_in_t3' });
    t3.send(t3.updated({ ...thread[0], ...run('page', 2, 2, 3), updatedAt: at(3) }));
    await open(d, 'page');
    expect(await byThread(d, 'New start page')).toMatchObject({ id, status: 'open' });
    await later();
    expect(d.alerts).toHaveLength(1);
  });

  it('is never a second card next to what T3 itself asks, or next to closing lines', async () => {
    const t3 = await anotherMachine();
    const thread = stopped('page', 'New start page');
    const pending = { id: 'request-1', kind: 'user_input', status: 'pending', createdAt: at(2) };
    t3.hold({ ...thread[0], pendingRuntimeRequest: pending }, thread[1], [pending]);
    // The agent asked with its closing lines, and then wrote on in plain words. That ask stands.
    t3.hold(...wentOn(stopped('logo', 'Logo', NEEDS('Choose the logo')), 3, [said('logo-more', 'assistant', 'The two logos are in the folder. Which one do you like?', 3)]));
    const d = await dusk(t3);
    await open(d, 'logo', 'page');
    const cards = d.store.listCards().filter((card) => card.threadId);
    expect(cards.map((card) => card.threadTitle).sort()).toEqual(['Logo', 'New start page']);
    expect(d.asks()).toEqual({ 'logo/logo-ask': 'open', 'page/request-1': 'open' });
    // T3 got its answer, and the agent has not gone on yet: the thread still stops at the question.
    tell(t3, ...thread);
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'page/request-1': 't3_request_completed', 'page/page-ask': 'open' }), { timeout: 5000 });
    expect(await d.cards()).toEqual(['logo', 'page']);
  });

  it('leaves it to the closing lines where a message has them, whatever else it asks', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('done', 'Done', `Should the page have a footer? I added one.\n\n${DONE}`));
    t3.hold(...stopped('needs', 'Needs', `Which header do you like?\n\n${NEEDS('Choose the header')}`));
    const d = await dusk(t3);
    await open(d, 'needs');
    expect(await byThread(d, 'Needs')).toMatchObject({ summary: 'Choose the header' });
    expect(d.asks()).toEqual({ 'needs/needs-ask': 'open' });
  });

  it.each(['failed', 'interrupted', 'cancelled'])('is no question when its run was %s before the agent was through', async (status) => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('page', 'New start page', QUESTION, { status }));
    t3.hold(...stopped('other', 'Other'));
    const d = await dusk(t3);
    // A run that failed has a card of its own, which says that and nothing else.
    await open(d, 'other', ...(status === 'failed' ? ['page'] : []));
    expect(Object.keys(d.asks()).filter((ask) => ask.startsWith('page/'))).toEqual(status === 'failed' ? ['page/failed:run:page:1'] : []);
  });

  it('stays the same card over a restart, and one the person put away stays away', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('page', 'New start page'));
    t3.hold(...stopped('done', 'Dealt with'));
    const d = await dusk(t3);
    await open(d, 'done', 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
    const { id } = await byThread(d, 'New start page');
    await d.call('POST', `/cards/${encodeURIComponent((await byThread(d, 'Dealt with')).id)}/status`, { status: 'done' });
    await d.close();
    const next = await dusk(t3, d.dbPath);
    await next.shows('New start page');
    await open(next, 'page');
    await later();
    expect(await next.board()).toMatchObject({ 'New start page': { id, status: 'open' }, 'Dealt with': { status: 'done' } });
    expect(next.alerts).toEqual([]);
  });

  it('counts for its machine in setup, and says how many threads have yet to be read', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('page', 'New start page'));
    t3.hold(...stopped('total', 'Shipping cost', OFFER));
    t3.hold(...stopped('photos', 'Sort the photos', 'All 40 photos are sorted by date.'));
    const d = await dusk(t3);
    await open(d, 'page', 'total');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ environmentId: 'studio', waiting: 2, unread: 0 }]));
  });
});

const DAY = 86_400_000;
/** A thread that ended so many days ago. */
const ended = (n: number, daysAgo: number, text: string): [Listed, Said[]] => {
  const [begun, over] = [daysAgo * DAY + 60_000, daysAgo * DAY].map((ago) => new Date(Date.now() - ago).toISOString());
  const id = `old-${n}`;
  return [
    listed(id, `Old thread ${n}`, { createdAt: begun, latestRunStartedAt: begun, latestRunCompletedAt: over, latestUserMessageAt: begun,
      latestUserAuthoredMessageAt: begun, updatedAt: over }),
    [{ ...said(`${id}-start`, 'user', 'Please begin.', 0), createdAt: begun, updatedAt: begun },
      { ...said(`${id}-end`, 'assistant', text, 0), createdAt: over, updatedAt: over }],
  ];
};

describe('A T3 with 300 finished threads', () => {
  const ENDS = [QUESTION, OFFER, 'All 40 photos are sorted by date.'];
  /** Three threads a day over the last hundred days: a question, an offer and a report. */
  const full = async () => {
    const t3 = await anotherMachine();
    for (let n = 0; n < 300; n++) t3.hold(...ended(n, Math.floor(n / 3) + 0.5, ENDS[n % 3]));
    return t3;
  };

  it('brings the questions of the last three days into a new Inbox, and rings for none of them', async () => {
    const t3 = await full();
    const dbPath = database();
    pair(dbPath, { local: t3 }, new Date().toISOString());
    const d = await dusk(null, dbPath);
    const recent = ['old-0', 'old-1', 'old-3', 'old-4', 'old-6', 'old-7'];
    await open(d, ...recent);
    await vi.waitFor(() => expect(t3.state.reads.length + t3.state.subscribed.length).toBeGreaterThanOrEqual(300), { timeout: 5000 });
    await later();
    expect(await d.cards()).toEqual(recent);
    expect((await d.call('GET', '/snapshot')).body.counts.needsYou).toBe(6);
    expect(d.alerts).toEqual([]);
    // What is asked from now on rings.
    const now = new Date(Date.now() + 1_000).toISOString();
    const [row, [start, ask]] = stopped('new', 'New start page');
    t3.hold({ ...row, updatedAt: now, latestRunCompletedAt: now }, [start, { ...ask, createdAt: now, updatedAt: now }]);
    t3.drop();
    await open(d, ...recent, 'new');
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.stringContaining('new')]));
  });

  it('brings in as many when a Dusk that did not know such questions is updated, and rings for none of them', async () => {
    const t3 = await full();
    const dbPath = database();
    const before = await dusk(t3, dbPath);
    await before.close();
    // As that version left it: no card for them, and no note since when Dusk knows them.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec("DELETE FROM environment_asks; DELETE FROM cards; DELETE FROM kv_meta WHERE key = 'plain_questions_quiet_before'");
    db.close();
    const d = await dusk(null, dbPath);
    await open(d, 'old-0', 'old-1', 'old-3', 'old-4', 'old-6', 'old-7');
    await later();
    expect(d.alerts).toEqual([]);
  });
});

describe('Where the session kit is installed', () => {
  it('nothing changes: only closing lines make a card, as before', async () => {
    const dbPath = database();
    const kit = path.join(path.dirname(dbPath), 'kit');
    mkdirSync(kit);
    const t3 = await anotherMachine();
    const page = stopped('page', 'New start page');
    for (const thread of [page, stopped('total', 'Shipping cost', OFFER), stopped('logo', 'Logo', NEEDS('Choose the logo'))]) t3.hold(...thread);
    const d = await dusk(t3, dbPath, { wattsonDir: kit });
    await open(d, 'logo');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ waiting: 1, unread: 0 }]));
    expect(d.asks()).toEqual({ 'logo/logo-ask': 'open' });
    expect(d.store.listCards().map((card: InboxCard) => card.threadTitle)).toEqual(['Logo']);
    const threads = () => Object.fromEntries(d.environments.liveThreads(() => true).map((t) => [t.title, t]));
    expect(Object.values(threads()).filter((t) => t.status === 'needs_you').map((t) => t.title)).toEqual(['Logo']);
    // Nor does one of them open when the thread goes on and stops at a question again.
    const next = said('page-next', 'assistant', 'It is online. Should I remove the old address?', 4);
    tell(t3, ...wentOn(page, 4, [said('page-yes', 'user', 'Publish it now.', 2), next], run('page', 2, 2, 4)));
    await vi.waitFor(() => expect(threads()['New start page'].lastActivityAt).toBe(at(4)));
    await later();
    expect(d.asks()).toEqual({ 'logo/logo-ask': 'open' });
    expect(d.alerts).toHaveLength(1);
  });
});
