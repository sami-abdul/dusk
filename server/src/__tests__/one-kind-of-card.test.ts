import { existsSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { setPersonTimeZone } from '../person-time.js';
import { linkedSource } from '../t3-host/linked-source.js';
import type { DashboardSnapshot, InboxCard } from '../types.js';
import {
  anotherMachine, at, cleanup, cleanUp, database, DONE, dusk, FAILED, later, listed, NEEDS, ownHistory, pair, said,
  type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

/** A thread that waits on a person, as T3 holds it: what it is called and what its agent says last. */
const waiting = (id: string, title: string, text = NEEDS('Choose the header')): [Listed, Said[]] =>
  [listed(id, title), [said(`${id}-start`, 'user', 'Please begin.', 0), said(`${id}-ask`, 'assistant', text, 1)]];
/** The same thread once a person wrote in it, in T3. */
const answered = ([row, messages]: [Listed, Said[]]): [Listed, Said[]] => [
  { ...row, latestUserMessageAt: at(2), latestUserAuthoredMessageAt: at(2), updatedAt: at(2) },
  [...messages, said(`${row.id}-answer`, 'user', 'Take the photo.', 2)],
];
/** What a person sees of a card and may press, without what tells one machine from another. */
const shown = (card: InboxCard) => {
  const { kind, title, summary, body, priority, status, items, recommendedDefault, defaultDeadlinePkt, reversibleDefault,
    askCreatedAt, buriedTurns, workspace, source, sender, channel, askMessageId, threadTitle } = card;
  return { kind, title, summary, body, priority, status, items, recommendedDefault, defaultDeadlinePkt, reversibleDefault,
    askCreatedAt, buriedTurns, workspace, source, sender, channel, askMessageId, threadTitle };
};
const press = (d: Dusk, card: InboxCard, status: InboxCard['status'], extra: object = {}) =>
  d.call('POST', `/cards/${encodeURIComponent(card.id)}/status`, { status, ...extra });
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();
/** Waits until each of these threads has a card that shows its ask, which takes a read of the thread after T3's list. */
const have = (d: Dusk, ...titles: string[]) => vi.waitFor(async () => {
  const cards = await d.board();
  expect(titles.filter((title) => cards[title]?.status !== 'open' || !cards[title].askMessageId)).toEqual([]);
}, { timeout: 5000 });
/** The cards of threads in the store, whatever became of them. */
const stored = (d: Dusk) => d.store.listCards().filter((card) => card.threadId);
/** Has Dusk read the history now, when it can, and then check its reader, which it does again once a read failed. */
const check = async (d: Dusk) => {
  await d.sync.syncNow();
  await d.environments.checkLocal();
};
/** The alerts sent for threads. A history reader that stops raises one of its own. */
const alerts = (d: Dusk) => d.alerts.filter((id) => !id.startsWith('auto-health:'));
const contexts = (pattern: string) => ({ workspaces: [
  { id: 'northwind', label: 'Northwind', threadTitlePatterns: [pattern], commsFilePatterns: [], trackerSources: [] },
  { id: 'other', label: 'Other', threadTitlePatterns: ['.*'], commsFilePatterns: [], trackerSources: [] },
] });

describe('A card of a paired machine', () => {
  it.each([
    ['behind the words', [
      'Needs operator: 1. Choose the header: the photo or the plain one 2. Approve the text of the footer',
      'Default: 1. the plain one at 18:00 PKT 2. leave the text as it is',
    ]],
    ['in lists below them', [
      '**Needs operator:**', '1. Choose the header: the photo or the plain one', '2. Approve the text of the footer',
      '**Default:**', '1. the plain one at 18:00 PKT', '2. leave the text as it is',
    ]],
  ])('says what the history reader\'s card for the same message says, with the same choices, default and deadline: %s', async (_where, lines) => {
    const text = ['Both headers are in the folder.', '', 'NEEDS YOU', ...lines].join('\n');
    const start = waiting('header', 'Website header', text);
    const history = ownHistory();
    history.hold(...start);
    const own = await dusk(null, database(), { ...history.config, ...contexts('Website') });
    await own.sync.syncNow();

    const studio = await anotherMachine();
    studio.hold(...start);
    const linked = await dusk(studio, database(), contexts('Website'));
    await have(linked, 'Website header');

    const [here, there] = [(await own.board())['Website header'], (await linked.board())['Website header']];
    expect(here.items).toHaveLength(2);
    expect(here.recommendedDefault).toBeTruthy();
    expect(here.defaultDeadlinePkt).toBeTruthy();
    expect(shown(there)).toEqual(shown(here));
    expect(there).toMatchObject({ environmentName: 'Studio', threadId: '@studio/header' });
    // Closed and the counts read the same store.
    expect(linked.store.getCardById(there.id)).toMatchObject({ status: 'open', threadId: '@studio/header' });
    expect((await linked.call('GET', '/snapshot')).body.counts.needsYou).toBe(1);
  });

  it('keeps Done, Snooze, Hide and a priority when the machine sends the same ask again and after a restart', async () => {
    const t3 = await anotherMachine();
    const asks = ['Done', 'Snoozed', 'Hidden', 'Raised'].map((title) => waiting(title.toLowerCase(), title));
    for (const ask of asks) t3.hold(...ask);
    const d = await dusk(t3);
    await have(d, 'Done', 'Snoozed', 'Hidden', 'Raised');
    const before = await d.board();
    // What a machine brings as it connects makes one alert.
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const until = tomorrow();
    expect((await press(d, before.Done, 'done')).status).toBe(200);
    expect((await press(d, before.Snoozed, 'snoozed', { snoozedUntil: until })).status).toBe(200);
    expect((await press(d, before.Hidden, 'hidden')).status).toBe(200);
    expect((await d.call('POST', `/cards/${encodeURIComponent(before.Raised.id)}/priority`, { priority: 'urgent' })).status).toBe(200);
    const kept = async (now: Dusk) => {
      const cards = await now.board();
      expect(cards.Done).toMatchObject({ id: before.Done.id, status: 'done' });
      expect(cards.Snoozed).toMatchObject({ id: before.Snoozed.id, status: 'snoozed', snoozedUntil: until });
      expect(cards.Hidden).toMatchObject({ id: before.Hidden.id, status: 'hidden' });
      expect(cards.Raised).toMatchObject({ id: before.Raised.id, status: 'open', priority: 'urgent' });
      const { counts, workstreams } = (await now.call('GET', '/snapshot')).body;
      expect(counts).toMatchObject({ needsYou: 1, urgent: 1 });
      expect(await now.cards()).toEqual(['raised']);
      // The list of threads and a person's page in Comms name only that one as waiting, too.
      const waits = (threads: { status: string; title: string }[]) => threads.filter((t) => t.status === 'needs_you').map((t) => t.title);
      expect([waits(workstreams), waits(now.environments.liveThreads(() => true))]).toEqual([['Raised'], ['Raised']]);
    };
    await kept(d);
    // The agent goes on without closing lines, so the ask stands and only its card's count changes.
    for (const [row, messages] of asks) {
      t3.hold({ ...row, updatedAt: at(3) }, [...messages, said(`${row.id}-more`, 'assistant', 'I tidied the folder meanwhile.', 3)]);
    }
    t3.drop();
    await vi.waitFor(async () => expect((await d.board()).Raised.buriedTurns).toBe(1), { timeout: 5000 });
    await kept(d);
    await d.close();
    const next = await dusk(t3, d.dbPath);
    await next.shows('Raised');
    await kept(next);
    expect(next.alerts).toEqual([]);
  });

  it('is closed by Select and comes back with Undo, as it was', async () => {
    const t3 = await anotherMachine();
    for (const title of ['One', 'Two']) {
      const [row, [start, ask]] = waiting(title.toLowerCase(), title);
      // T3 names a message by its provider, agent, session and turn.
      const id = `message:provider:acpRegistry:native-item:${'provider-instance%3Aclaude%3Asession%3A'.repeat(6)}${row.id}`;
      t3.hold(row, [start, { ...ask, id }]);
    }
    const d = await dusk(t3);
    await have(d, 'One', 'Two');
    const until = tomorrow();
    await press(d, (await d.board()).Two, 'snoozed', { snoozedUntil: until });
    const cards = await d.board();
    const both = [cards.One, cards.Two];
    const done = await d.call('POST', '/cards/batch-status', {
      ids: both.map((c) => c.id), status: 'done',
      expectedCardStates: Object.fromEntries(both.map((c) => [c.id, { status: c.status, updatedAt: c.updatedAt, askMessageId: c.askMessageId }])),
    });
    expect(done.body).toMatchObject({ updatedCount: 2 });
    expect(await d.cards()).toEqual([]);
    const entries = done.body.previousStates.map((s: object) => ({ ...s, expectedStatus: 'done' }));
    expect((await d.call('POST', '/cards/batch-restore', { entries })).body).toMatchObject({ restoredCount: 2 });
    expect(await d.board()).toMatchObject({ One: { status: 'open' }, Two: { status: 'snoozed', snoozedUntil: until } });
    expect(await d.cards()).toEqual(['one']);
  });

  it('is in Closed with how it was dealt with once a person answers, here or in T3, or the agent goes on', async () => {
    const t3 = await anotherMachine();
    const inT3 = waiting('there', 'Answered there');
    const [replaced, messages] = waiting('replaced', 'Went on');
    t3.hold(...waiting('here', 'Answered here'));
    t3.hold(...inT3);
    t3.hold(replaced, messages);
    const d = await dusk(t3);
    await have(d, 'Answered here', 'Answered there', 'Went on');
    expect(await d.answer('here', 'Take the photo.')).toEqual([200, undefined]);
    t3.hold(...answered(inT3));
    t3.hold({ ...replaced, updatedAt: at(3) }, [...messages, said('replaced-done', 'assistant', DONE, 3)]);
    t3.drop();
    await vi.waitFor(async () => expect(await d.cards()).toEqual([]), { timeout: 5000 });
    expect(await d.board()).toMatchObject({
      'Answered here': { status: 'done', resolutionNote: 'Take the photo.', environmentName: 'Studio' },
      'Answered there': { status: 'done', resolutionNote: 'answered_in_t3', environmentName: 'Studio' },
      'Went on': { status: 'done', resolutionNote: 'superseded_in_t3', environmentName: 'Studio' },
    });
  });

  it('shows a new question after Done, alerts for it once, and keeps a snoozed card for a repeated one', async () => {
    const t3 = await anotherMachine();
    const asks = { finished: waiting('finished', 'Finished'), later: waiting('later', 'Later') };
    t3.hold(...asks.finished);
    t3.hold(...asks.later);
    const d = await dusk(t3);
    await have(d, 'Finished', 'Later');
    const before = await d.board();
    const until = tomorrow();
    await press(d, before.Finished, 'done');
    await press(d, before.Later, 'snoozed', { snoozedUntil: until });
    const again = ([row, messages]: [Listed, Said[]], text: string) => t3.hold({ ...row, updatedAt: at(5) }, [
      ...messages, said(`${row.id}-go`, 'user', 'Go on.', 4), said(`${row.id}-again`, 'assistant', text, 5)]);
    again(asks.finished, NEEDS('Choose the footer'));
    again(asks.later, NEEDS('Choose the header'));
    t3.drop();
    await vi.waitFor(async () => expect(await d.cards()).toEqual(['finished']), { timeout: 5000 });
    const cards = await d.board();
    expect(cards.Finished).toMatchObject({ status: 'open', summary: expect.stringContaining('Choose the footer') });
    expect(cards.Later).toMatchObject({ id: before.Later.id, status: 'snoozed', snoozedUntil: until, askMessageId: 'later-again' });
    expect(d.store.listCards().filter((c) => c.threadTitle === 'Later')).toHaveLength(1);
    // One for both as the machine connected, and one for the new question.
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.any(String), cards.Finished.id]));
  });

  it('comes back with Undo as the question that is open now, when the hidden one was asked again word for word', async () => {
    const t3 = await anotherMachine();
    const [row, messages] = waiting('header', 'Header');
    t3.hold(row, messages);
    const d = await dusk(t3);
    await have(d, 'Header');
    const { id } = (await d.board()).Header;
    await press(d, { id } as InboxCard, 'hidden', { note: 'hidden_by_operator' });
    // What the page sends with Undo: how its own press left the card, and no ask.
    const undo = { expectedStatus: 'hidden', expectedResolutionNote: 'hidden_by_operator' };
    t3.hold({ ...row, updatedAt: at(5) }, [
      ...messages, said('header-go', 'user', 'Go on.', 4), said('header-again', 'assistant', NEEDS('Choose the header'), 5)]);
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'header/header-again': 'open' }), { timeout: 5000 });
    expect((await d.board()).Header).toMatchObject({ id, status: 'hidden' });
    expect((await press(d, { id } as InboxCard, 'open', undo)).status).toBe(200);
    await d.environments.checkLocal();
    expect((await d.board()).Header).toMatchObject({ id, status: 'open', askMessageId: 'header-again' });
    // A second press, or an Undo of a card that came back by itself, finds it open.
    expect((await press(d, { id } as InboxCard, 'open', undo)).status).toBe(200);
    expect(await d.answer('header', 'Take the photo.')).toEqual([200, undefined]);
    expect(stored(d)).toHaveLength(1);
    expect(d.alerts).toEqual([id]);
  });

  it('stays in Closed with every later question, without an alert, once a person always hides its thread', async () => {
    const t3 = await anotherMachine();
    const [row, messages] = waiting('digest', 'Nightly digest');
    t3.hold(row, messages);
    t3.hold(...waiting('header', 'Header'));
    const d = await dusk(t3);
    await have(d, 'Nightly digest', 'Header');
    // What a machine brings at once makes one alert.
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const card = (await d.board())['Nightly digest'];
    await press(d, card, 'hidden', { note: 'hidden_by_operator' });
    const thread = { matchField: 'thread_id', matchValue: card.threadId, matchName: card.threadTitle };
    const { rule } = (await d.call('POST', '/rules', { ruleType: 'suppress', ...thread })).body;
    expect(rule).toMatchObject({ matchValue: '@studio/digest', matchName: 'Nightly digest', active: true });
    t3.hold({ ...row, updatedAt: at(5) }, [
      ...messages, said('digest-go', 'user', 'Go on.', 4), said('digest-again', 'assistant', NEEDS('Choose the footer'), 5)]);
    t3.drop();
    const statuses = () => Object.fromEntries(stored(d).map((one) => [one.askMessageId, one.status]));
    await vi.waitFor(() => expect(statuses()).toEqual({ 'header-ask': 'open', 'digest-ask': 'hidden', 'digest-again': 'hidden' }), { timeout: 5000 });
    // The question that nobody has seen comes back when the rule goes, and the one hidden by hand stays.
    await d.call('DELETE', `/rules/${rule.id}`);
    expect(statuses()).toEqual({ 'header-ask': 'open', 'digest-ask': 'hidden', 'digest-again': 'open' });
    expect(d.alerts).toHaveLength(1);
  });

  it('is looked at with the same few reads, however many cards there are', async () => {
    const t3 = await anotherMachine();
    t3.hold(...waiting('first', 'first'));
    const d = await dusk(t3);
    await have(d, 'first');
    /** How often one look at the cards asks the database for asks. */
    const reads = async () => {
      const prepare = vi.spyOn(d.store.db, 'prepare');
      await d.environments.checkLocal();
      const count = prepare.mock.calls.filter(([sql]) => sql.includes('environment_asks')).length;
      prepare.mockRestore();
      return count;
    };
    await reads();
    const few = await reads();
    const more = Array.from({ length: 20 }, (_, n) => `more-${n}`);
    for (const id of more) t3.hold(...waiting(id, id));
    t3.drop();
    await have(d, ...more);
    expect(await reads()).toBe(few);
  });

  it('is not made for closing lines that say nothing is needed', async () => {
    const t3 = await anotherMachine();
    t3.hold(...waiting('nothing', 'Nothing needed', 'Tidied.\n\nNEEDS YOU\nNeeds operator: none\nDefault: none'));
    t3.hold(...waiting('something', 'Something needed'));
    const d = await dusk(t3);
    await have(d, 'Something needed');
    await vi.waitFor(() => expect(t3.state.reads.concat(t3.state.subscribed)).toContain('nothing'));
    await d.shows('Nothing needed');
    expect(Object.keys(await d.board())).toEqual(['Something needed']);
  });

  it('stays while the history reader of this computer reads its own threads, even one with the same ID', async () => {
    const t3 = await anotherMachine('laptop', 'Laptop');
    t3.hold(...waiting('same', 'On the laptop'));
    const request = { id: 'request-1', kind: 'command_approval', status: 'pending', createdAt: at(1) };
    t3.hold(listed('asks', 'Asks there', { status: 'waiting', pendingRuntimeRequest: request }), [said('asks-start', 'user', 'Begin.', 0)], [request]);
    const history = ownHistory();
    history.hold(...waiting('same', 'On this computer'));
    const dbPath = database();
    pair(dbPath, { lan: t3 });
    const d = await dusk(null, dbPath, history.config);
    await have(d, 'On the laptop');
    for (let pass = 0; pass < 3; pass++) await check(d);
    const { cards, workstreams, counts } = (await d.call('GET', '/snapshot')).body;
    expect(cards.map((c: InboxCard) => [c.threadId, c.status]).sort()).toEqual([['@laptop/asks', 'open'], ['@laptop/same', 'open'], ['same', 'open']]);
    expect(workstreams.map((w: { threadId: string }) => w.threadId).sort()).toEqual(['@laptop/asks', '@laptop/same', 'same']);
    expect(counts.needsYou).toBe(3);
    // One for the laptop, which brought both of its cards at once, and one for this computer.
    await vi.waitFor(() => expect(d.alerts.map((id) => id.split('/')[0]).sort()).toEqual(['@laptop', expect.not.stringContaining('@')]));
  });

  it('moves to the context its thread\'s name belongs to when the contexts change', async () => {
    const t3 = await anotherMachine();
    t3.hold(...waiting('header', 'Northwind header'));
    const d = await dusk(t3, database(), contexts('Southwind'));
    await have(d, 'Northwind header');
    const before = (await d.board())['Northwind header'];
    expect(before.workspace).toBe('other');
    await d.close();
    const next = await dusk(t3, d.dbPath, contexts('Northwind'));
    expect((await next.board())['Northwind header']).toMatchObject({ id: before.id, workspace: 'northwind', status: 'open' });
  });

  it('is due by the clock where the person lives and follows them, as the card of an ask on this computer does', async () => {
    const text = 'NEEDS YOU\nNeeds operator: Choose the header\nDefault: the plain one on 2027-06-01 at 18:00';
    const history = ownHistory();
    history.hold(...waiting('here', 'Here', text));
    history.hold(...waiting('now', 'Now'));
    const t3 = await anotherMachine('laptop', 'Laptop');
    t3.hold(...waiting('there', 'There', text));
    const dbPath = database();
    pair(dbPath, { lan: t3 });
    const d = await dusk(null, dbPath, history.config);
    cleanup.push(() => setPersonTimeZone(null));
    await d.sync.syncNow();
    await have(d, 'Here', 'There', 'Now');
    // Both are for the first of June and alert on that day, wherever the person is. The one that asks now shows that alerts come.
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    for (const [zone, due] of [['Europe/Berlin', '2027-06-01T16:00:00.000Z'], ['America/New_York', '2027-06-01T22:00:00.000Z']]) {
      setPersonTimeZone(zone);
      await check(d);
      const { Here, There } = await d.board();
      expect([Here.dueAt, There.dueAt], zone).toEqual([due, due]);
      expect([Here.items[0].deadlineAt, There.items[0].deadlineAt], zone).toEqual([due, due]);
    }
    expect(d.alerts).toEqual([(await d.board()).Now.id]);
  });
});

describe('A thread that was renamed while the inbox was closed', () => {
  it('moves its card to the context of the new name before its messages are read', async () => {
    const t3 = await anotherMachine();
    const [row, messages] = waiting('header', 'Website header');
    t3.hold(row, messages);
    const d = await dusk(t3, database(), contexts('Northwind'));
    await have(d, 'Website header');
    const before = (await d.board())['Website header'];
    expect(before.workspace).toBe('other');
    await d.close();
    t3.hold({ ...row, title: 'Northwind header' }, messages);
    t3.state.failReads = 100;
    const next = await dusk(t3, d.dbPath, contexts('Northwind'));
    await next.shows('Northwind header');
    expect(await next.board()).toMatchObject({ 'Northwind header': { id: before.id, status: 'open', workspace: 'northwind' } });
    expect(stored(next)).toHaveLength(1);
    expect(next.alerts).toEqual([]);
  });
});

describe('One turn is one card', () => {
  const failed = (row: Listed): Listed => ({ ...row, status: 'failed' });

  it('for a run that failed and whose report comes later, with one alert', async () => {
    const t3 = await anotherMachine();
    const row = failed(listed('build', 'Nightly build'));
    t3.hold(row, [said('build-start', 'user', 'Please begin.', 0)]);
    const d = await dusk(t3);
    await d.shows('Nightly build');
    const before = (await d.board())['Nightly build'];
    expect(before).toMatchObject({ kind: 'failed_run', status: 'open' });
    t3.hold(row, [said('build-start', 'user', 'Please begin.', 0), said('build-report', 'assistant', FAILED('Free some space on the disk'), 1)]);
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())['Nightly build'].askMessageId).toBe('build-report'), { timeout: 5000 });
    expect((await d.board())['Nightly build']).toMatchObject({ id: before.id, status: 'open', summary: expect.stringContaining('Free some space') });
    expect(stored(d)).toHaveLength(1);
    await vi.waitFor(() => expect(d.alerts).toEqual([before.id]));
  });

  it('for a run that failed and ends with a question, also after a restart that lists no messages', async () => {
    const t3 = await anotherMachine();
    const [row, messages] = waiting('colour', 'Pick a colour', NEEDS('Choose yellow or blue'));
    t3.hold(failed(row), messages);
    const d = await dusk(t3);
    await have(d, 'Pick a colour');
    const only = (now: Dusk) => expect(stored(now).map((c) => [c.kind, c.status, c.askMessageId, c.metadata.runFailed]))
      .toEqual([['decision', 'open', 'colour-ask', true]]);
    only(d);
    await d.close();
    // T3 answers the list and no read of a thread, so the question is known from the store alone.
    t3.state.failReads = 100;
    const next = await dusk(t3, d.dbPath);
    await next.shows('Pick a colour');
    only(next);
    t3.state.failReads = 0;
    expect(await next.answer('colour', 'Yellow.')).toEqual([200, undefined]);
    expect([...d.alerts, ...next.alerts]).toHaveLength(1);
  });

  it('unless the person finished it before its words came: a question then gets a card of its own, a report does not', async () => {
    const t3 = await anotherMachine();
    const asks = { question: waiting('question', 'Nightly build', NEEDS('Choose yellow or blue')),
      report: waiting('report', 'Weekly build', FAILED('Free some space on the disk')) };
    for (const [row, [start]] of Object.values(asks)) t3.hold(failed(row), [start]);
    const d = await dusk(t3);
    await d.shows('Nightly build');
    await d.shows('Weekly build');
    const bare = await d.board();
    for (const title of ['Nightly build', 'Weekly build']) await press(d, bare[title], 'done');
    for (const [row, messages] of Object.values(asks)) t3.hold(failed(row), messages);
    t3.drop();
    await have(d, 'Nightly build');
    const are = async (now: Dusk) => {
      expect(await now.board()).toMatchObject({ 'Nightly build': { status: 'open', askMessageId: 'question-ask' }, 'Weekly build': { id: bare['Weekly build'].id, status: 'done' } });
      expect(now.store.getCardById(bare['Nightly build'].id)).toMatchObject({ status: 'done' });
      expect(stored(now)).toHaveLength(3);
    };
    await vi.waitFor(() => expect(t3.state.reads.concat(t3.state.subscribed).filter((id) => id === 'report').length).toBeGreaterThan(1));
    await are(d);
    // Both runs made one alert, and so does the question the person has not seen.
    const question = (await d.board())['Nightly build'].id;
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.stringMatching(/\/failed:run:(question|report):1$/), question]));
    await d.close();
    const next = await dusk(t3, d.dbPath);
    await next.shows('Weekly build');
    await are(next);
    expect(next.alerts).toEqual([]);
  });

  it('and a newer run that fails with the same words is news: the card has its time and alerts again', async () => {
    const t3 = await anotherMachine();
    const row = failed(listed('build', 'Nightly build'));
    const report = (run: number, minute: number) => ({ ...said(`build-report-${run}`, 'assistant', FAILED('Free some space on the disk'), minute), runId: `run:build:${run}` });
    const messages = [said('build-start', 'user', 'Please begin.', 0), report(1, 1)];
    t3.hold(row, messages);
    const d = await dusk(t3);
    await have(d, 'Nightly build');
    const { id, askCreatedAt } = (await d.board())['Nightly build'];
    // While the link is away a person has it try again, and it stops in the same place. T3's list says so at once.
    t3.hold({ ...row, latestRunId: 'run:build:2', latestRunStartedAt: at(4), latestRunCompletedAt: at(6), updatedAt: at(6),
      latestUserMessageAt: at(4), latestUserAuthoredMessageAt: at(4), latestVisibleMessage: report(2, 6) },
    [...messages, said('build-again', 'user', 'Try again.', 4), report(2, 6)]);
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())['Nightly build'].askMessageId).toBe('build-report-2'), { timeout: 5000 });
    expect(askCreatedAt).toBe(at(1));
    expect((await d.board())['Nightly build']).toMatchObject({ id, status: 'open', askCreatedAt: at(6) });
    expect(stored(d)).toHaveLength(1);
    await vi.waitFor(() => expect(d.alerts).toEqual([id, id]));
  });

  it('and a newer run that fails after a report gets its own card and alert', async () => {
    const t3 = await anotherMachine();
    const row = failed(listed('build', 'Nightly build'));
    const report = said('build-report', 'assistant', FAILED('Free some space on the disk'), 1);
    t3.hold(row, [report]);
    const d = await dusk(t3);
    await have(d, 'Nightly build');
    const first = (await d.board())['Nightly build'];
    t3.hold({ ...row, latestRunId: 'run:build:2', latestRunStartedAt: at(5), latestRunCompletedAt: at(6), updatedAt: at(6) }, [report]);
    t3.drop();
    await vi.waitFor(() => expect(d.store.listCards('open').map((c) => c.id)).not.toContain(first.id), { timeout: 5000 });
    expect(d.store.listCards('open')).toMatchObject([{ kind: 'failed_run', askMessageId: null }]);
    expect(d.store.getCardById(first.id)).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });
});

describe('A report that says FAILED on a run that ended well', () => {
  const TITLE = 'Publish the help pages';
  const pages = () => waiting('pages', TITLE, FAILED('Give the agent access to the help site'));

  it('has the card the history reader files for it, alerts once and takes an answer', async () => {
    const history = ownHistory();
    history.hold(...pages());
    const own = await dusk(null, database(), { ...history.config, ...contexts('Publish') });
    await own.sync.syncNow();
    const t3 = await anotherMachine();
    t3.hold(...pages());
    const d = await dusk(t3, database(), contexts('Publish'));
    await have(d, TITLE);
    const [here, there] = [(await own.board())[TITLE], (await d.board())[TITLE]];
    expect(here).toMatchObject({ kind: 'failed_run', status: 'open' });
    expect(shown(there)).toEqual(shown(here));
    await vi.waitFor(() => expect(d.alerts).toEqual([there.id]));
    expect(await d.answer('pages', 'You have access now.')).toEqual([200, undefined]);
    expect((await d.board())[TITLE]).toMatchObject({ status: 'done', resolutionNote: 'You have access now.' });
  });

  it.each([
    ['completed', { kind: 'failed_run', askMessageId: 'pages-ask' }],
    ['failed', { kind: 'failed_run', askMessageId: 'pages-ask' }],
  ])('waits for the end of its run, and has one card and one alert when that is %s', async (status, card) => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    t3.hold({ ...row, status: 'running', activeRunId: 'run:pages:1', latestRunCompletedAt: null }, [start]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['pages']), { timeout: 5000 });
    t3.live('pages', 'message.updated', report);
    await later();
    // T3 may still call the run failed, and then the report is that failure's.
    expect(stored(d)).toEqual([]);
    t3.live('pages', 'run.updated', { id: 'run:pages:1', status, startedAt: at(0), completedAt: at(1) });
    t3.hold({ ...row, status }, [start, report]);
    t3.send(t3.updated(t3.rows.get('pages')!));
    await have(d, TITLE);
    await later();
    expect(stored(d)).toMatchObject([card]);
    await vi.waitFor(() => expect(d.alerts).toEqual(['@studio/pages/pages-ask']));
    expect(d.asks()).toEqual({ 'pages/pages-ask': 'open' });
  });

  it('stays while the agent goes on without closing lines, and gives way to a newer run that fails', async () => {
    const t3 = await anotherMachine();
    const [row, messages] = pages();
    t3.hold(row, messages);
    const d = await dusk(t3);
    await have(d, TITLE);
    const { id } = (await d.board())[TITLE];
    const second = { latestRunId: 'run:pages:2', latestRunStartedAt: at(3), latestRunCompletedAt: at(4), updatedAt: at(4) };
    t3.hold({ ...row, ...second }, [...messages, said('pages-more', 'assistant', 'I tidied the folder meanwhile.', 4)]);
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())[TITLE].buriedTurns).toBe(1), { timeout: 5000 });
    expect((await d.board())[TITLE]).toMatchObject({ id, status: 'open' });
    const third = { latestRunId: 'run:pages:3', latestRunStartedAt: at(5), latestRunCompletedAt: at(6), updatedAt: at(6) };
    t3.hold({ ...row, ...third, status: 'failed' }, messages);
    t3.drop();
    await vi.waitFor(() => expect(d.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' }), { timeout: 5000 });
    expect(d.store.listCards('open')).toMatchObject([{ kind: 'failed_run', askMessageId: null }]);
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });

  /** A run of the thread, as T3 lists it. */
  const run = (number: number, status: string, minute: number) =>
    ({ id: `run:pages:${number}`, status, startedAt: at(minute), completedAt: at(minute + 1) });
  /** What T3's list says of the thread's latest run. */
  const latest = ({ id, status, startedAt, completedAt }: ReturnType<typeof run>) =>
    ({ latestRunId: id, status, latestRunStartedAt: startedAt, latestRunCompletedAt: completedAt, updatedAt: completedAt });
  /** The thread once T3 called its first run failed, and once a second run ended well and said nothing. */
  const recovers = (t3: Machine, names = true) => {
    const [row, [start, report]] = pages();
    const messages = [start, names ? { ...report, runId: 'run:pages:1' } : report];
    const hold = (...runs: ReturnType<typeof run>[]) => {
      t3.state.runs.set('pages', runs);
      t3.hold({ ...row, ...latest(runs.at(-1)!) }, messages);
    };
    return { fails: () => hold(run(1, 'failed', 0)), goesOn: () => hold(run(1, 'failed', 0), run(2, 'completed', 3)) };
  };

  it.each([
    ['the agent\'s report was read', true, false],
    ['the report names no run', false, false],
    ['only the failed run itself was known', true, true],
  ])('is no new ask once T3 called its run failed and a later run went well, when %s', async (_when, names, bare) => {
    const t3 = await anotherMachine();
    const { fails, goesOn } = recovers(t3, names);
    fails();
    if (bare) t3.state.failReads = Infinity;
    const d = await dusk(t3);
    await vi.waitFor(async () => expect((await d.board())[TITLE]).toMatchObject({ status: 'open', askMessageId: bare ? null : 'pages-ask' }), { timeout: 5000 });
    const { id } = (await d.board())[TITLE];
    goesOn();
    t3.drop();
    const over = { id, status: 'done', resolutionNote: 'run_recovered' };
    await vi.waitFor(async () => expect((await d.board())[TITLE]).toMatchObject(over), { timeout: 5000 });
    await d.close();
    t3.state.failReads = 0;
    t3.state.reads.length = 0;
    const next = await dusk(t3, d.dbPath);
    await vi.waitFor(() => expect(t3.state.reads).toContain('pages'), { timeout: 5000 });
    await next.shows(TITLE);
    await later();
    expect((await next.board())[TITLE]).toMatchObject(over);
    expect(stored(next)).toHaveLength(1);
    // While T3 did not answer for its thread, the alert waited for it, and by then the failure was over.
    expect([...d.alerts, ...next.alerts]).toEqual(bare ? [] : [id]);
  });

  it.each([
    ['names its run', true],
    ['names no run', false],
  ])('is no ask when it %s, and that had failed and a later one had gone well before Dusk first saw the thread', async (_which, names) => {
    const t3 = await anotherMachine();
    recovers(t3, names).goesOn();
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.reads).toContain('pages'), { timeout: 5000 });
    await later();
    expect(stored(d)).toEqual([]);
  });

  it('waits for T3 to say how its run ended when the link broke before that', async () => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    const known = { ...report, runId: 'run:pages:1' };
    const goes = { ...run(1, 'running', 0), completedAt: null };
    t3.state.runs.set('pages', [goes]);
    t3.hold({ ...row, status: 'running', activeRunId: goes.id, latestRunCompletedAt: null }, [start]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['pages']), { timeout: 5000 });
    t3.live('pages', 'message.updated', known);
    await later();
    // The run fails and another one ends well meanwhile. T3 gives the list, and the thread only later.
    t3.state.runs.set('pages', [run(1, 'failed', 0), run(2, 'completed', 3)]);
    t3.hold({ ...row, title: 'Publish them', ...latest(run(2, 'completed', 3)) }, [start, known]);
    t3.state.failReads = 1;
    t3.drop();
    await d.shows('Publish them');
    await vi.waitFor(() => expect(t3.state.failReads).toBe(0), { timeout: 5000 });
    await later();
    expect(stored(d)).toEqual([]);
    t3.drop();
    await vi.waitFor(() => expect(t3.state.reads.filter((id) => id === 'pages').length).toBeGreaterThan(1), { timeout: 5000 });
    await later();
    expect([stored(d), d.alerts]).toEqual([[], []]);
  });

  it('closes when T3 tried its run again, that failed, and a later run went well while the machine was away', async () => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    const known = { ...report, runId: 'run:pages:1' };
    t3.state.runs.set('pages', [run(1, 'completed', 0)]);
    t3.hold(row, [start, known]);
    const d = await dusk(t3);
    await have(d, TITLE);
    recovers(t3).goesOn();
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())[TITLE]).toMatchObject({ status: 'done', resolutionNote: 'run_recovered' }), { timeout: 5000 });
  });

  it('is still the card of its run when T3 tried that again, it failed, and Dusk starts with a list that has no messages', async () => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    t3.state.runs.set('pages', [run(1, 'completed', 0)]);
    t3.hold(row, [start, { ...report, runId: 'run:pages:1' }]);
    const d = await dusk(t3);
    await have(d, TITLE);
    const { id } = (await d.board())[TITLE];
    await vi.waitFor(() => expect(d.alerts).toEqual([id]));
    await d.close();
    recovers(t3).fails();
    t3.state.failReads = Infinity;
    const next = await dusk(t3, d.dbPath);
    await next.shows(TITLE);
    await later();
    expect((await next.board())[TITLE]).toMatchObject({ id, status: 'open', askMessageId: 'pages-ask' });
    expect([stored(next).length, next.alerts]).toEqual([1, []]);
  });

  it('alerts for another report when T3 tried the same run again', async () => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    const known = { ...report, runId: 'run:pages:1' };
    const other = { ...known, id: 'pages-other', text: FAILED('Renew the certificate of the help site'), createdAt: at(4), updatedAt: at(4) };
    t3.state.runs.set('pages', [run(1, 'completed', 0)]);
    t3.hold(row, [start, known]);
    const d = await dusk(t3);
    await have(d, TITLE);
    const { id } = (await d.board())[TITLE];
    t3.hold({ ...row, updatedAt: at(4) }, [start, known, other]);
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())[TITLE].askMessageId).toBe('pages-other'), { timeout: 5000 });
    await vi.waitFor(() => expect(d.alerts).toEqual([id, '@studio/pages/pages-other']));
  });

  it.each([
    ['of the newer one', at(0)],
    ['of either', null],
  ])('does not lend its card to a newer run that fails, when T3 does not say the start %s', async (_which, startedAt) => {
    const t3 = await anotherMachine();
    const [row, messages] = pages();
    t3.state.runs.set('pages', [{ ...run(1, 'completed', 0), startedAt }]);
    t3.hold({ ...row, latestRunStartedAt: startedAt }, messages);
    const d = await dusk(t3);
    await have(d, TITLE);
    const { id } = (await d.board())[TITLE];
    t3.hold({ ...row, ...latest(run(2, 'failed', 3)), latestRunStartedAt: null }, messages);
    t3.drop();
    await vi.waitFor(() => expect(d.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' }), { timeout: 5000 });
    expect(d.store.listCards('open')).toMatchObject([{ kind: 'failed_run', askMessageId: null }]);
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });

  it('leaves the card to a newer run that fails, also when T3 tries that one again and it fails again', async () => {
    const t3 = await anotherMachine();
    const [row, messages] = pages();
    const list = (...runs: ReturnType<typeof run>[]) => {
      t3.state.runs.set('pages', runs);
      t3.hold({ ...row, ...latest(runs.at(-1)!) }, messages);
    };
    list(run(1, 'completed', 0));
    const d = await dusk(t3);
    await have(d, TITLE);
    const only = (id: string) => vi.waitFor(() => expect(d.store.listCards('open').map((card) => card.id)).toEqual([id]), { timeout: 5000 });
    list(run(1, 'completed', 0), run(2, 'failed', 3));
    t3.drop();
    await only('@studio/pages/failed:run:pages:2');
    list(run(1, 'completed', 0), run(2, 'running', 3));
    t3.drop();
    await only('@studio/pages/pages-ask');
    expect(d.asks()).toEqual({ 'pages/pages-ask': 'open', 'pages/failed:run:pages:2': 'run_recovered' });
    list(run(1, 'completed', 0), run(2, 'failed', 3));
    t3.drop();
    await only('@studio/pages/failed:run:pages:2');
  });

  it('is back, without an alert, once a newer failure is over, since nobody answered it', async () => {
    const t3 = await anotherMachine();
    const [row, messages] = pages();
    const list = (...runs: ReturnType<typeof run>[]) => {
      t3.state.runs.set('pages', runs);
      t3.hold({ ...row, ...latest(runs.at(-1)!) }, messages);
    };
    list(run(1, 'completed', 0));
    const d = await dusk(t3);
    await have(d, TITLE);
    const { id } = (await d.board())[TITLE];
    list(run(1, 'completed', 0), run(2, 'failed', 3));
    t3.drop();
    await vi.waitFor(() => expect(d.store.getCardById(id)).toMatchObject({ status: 'done' }), { timeout: 5000 });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
    list(run(1, 'completed', 0), run(2, 'failed', 3), run(3, 'completed', 6));
    t3.drop();
    await vi.waitFor(() => expect(d.store.listCards('open')).toMatchObject([{ id, askMessageId: 'pages-ask' }]), { timeout: 5000 });
    await later();
    expect(d.alerts).toHaveLength(2);
  });

  it('is left to its run when the thread itself names that run before T3\'s list does', async () => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    const second = { ...report, runId: 'run:pages:2', createdAt: at(4), updatedAt: at(4) };
    t3.state.runs.set('pages', [run(1, 'completed', 0), { ...run(2, 'running', 3), completedAt: at(3) }]);
    t3.hold({ ...row, ...latest(run(1, 'completed', 0)) }, [start, second]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.reads).toContain('pages'), { timeout: 5000 });
    await d.shows(TITLE);
    await later();
    expect(stored(d)).toEqual([]);
    t3.state.runs.set('pages', [run(1, 'completed', 0), run(2, 'failed', 3)]);
    t3.hold({ ...row, ...latest(run(2, 'failed', 3)) }, [start, second]);
    t3.send(t3.updated(t3.rows.get('pages')!));
    await have(d, TITLE);
    t3.hold({ ...row, ...latest(run(3, 'completed', 6)) }, [start, second]);
    t3.send(t3.updated(t3.rows.get('pages')!));
    await vi.waitFor(async () => expect((await d.board())[TITLE]).toMatchObject({ status: 'done', resolutionNote: 'run_recovered' }), { timeout: 5000 });
  });

  it('follows its run when T3 tries it again and it fails, and its message when the agent changes it to a question', async () => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    const known = { ...report, runId: 'run:pages:1' };
    const hold = (status: string, message: Said) => {
      t3.state.runs.set('pages', [run(1, status, 0)]);
      t3.hold({ ...row, ...latest(run(1, status, 0)) }, [start, message]);
    };
    hold('completed', known);
    const d = await dusk(t3);
    await have(d, TITLE);
    const { id } = (await d.board())[TITLE];
    hold('failed', known);
    t3.drop();
    await vi.waitFor(() => expect(d.store.db.prepare('SELECT kind, status FROM environment_asks').all()).toEqual([{ kind: 'failed', status: 'open' }]), { timeout: 5000 });
    expect((await d.board())[TITLE]).toMatchObject({ id, status: 'open', kind: 'failed_run' });
    // T3 has the same message with other words.
    const question = { ...known, text: NEEDS('Choose who may read the pages'), updatedAt: at(3) };
    hold('failed', question);
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())[TITLE]).toMatchObject({ id, status: 'open', kind: 'decision' }), { timeout: 5000 });
    hold('completed', question);
    t3.drop();
    await vi.waitFor(() => expect(d.store.getCardById(id)!.metadata.runFailed).toBeUndefined(), { timeout: 5000 });
    expect((await d.board())[TITLE]).toMatchObject({ id, status: 'open', summary: 'Choose who may read the pages' });
    expect(d.alerts).toHaveLength(1);
  });

  it('alerts again when a newer run stops in the same words, on the same card', async () => {
    const t3 = await anotherMachine();
    const [row, [start, report]] = pages();
    const first = { ...report, runId: 'run:pages:1' };
    const second = { ...first, id: 'pages-again', runId: 'run:pages:2', createdAt: at(4), updatedAt: at(4) };
    t3.state.runs.set('pages', [run(1, 'completed', 0)]);
    t3.hold(row, [start, first]);
    const d = await dusk(t3);
    await have(d, TITLE);
    const { id } = (await d.board())[TITLE];
    t3.state.runs.set('pages', [run(1, 'completed', 0), run(2, 'completed', 3)]);
    t3.hold({ ...row, ...latest(run(2, 'completed', 3)) }, [start, first, second]);
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())[TITLE]).toMatchObject({ id, status: 'open', askMessageId: 'pages-again', askCreatedAt: at(4) }), { timeout: 5000 });
    expect(stored(d)).toHaveLength(1);
    await vi.waitFor(() => expect(d.alerts).toEqual([id, id]));
  });

  it('is shown after an update from a version that left it out, and only a newer one alerts', async () => {
    const t3 = await anotherMachine();
    t3.hold(...waiting('header', 'Website header'));
    const d = await dusk(t3);
    await have(d, 'Website header');
    // The version before knew the ask and noted no start with this rule.
    d.store.db.exec("DELETE FROM kv_meta WHERE key = 'machine_reports_quiet_before'");
    await d.close();
    t3.hold(...pages());
    const next = await dusk(t3, d.dbPath);
    await have(next, TITLE, 'Website header');
    const [row, [start, report]] = pages();
    const now = new Date().toISOString();
    t3.hold({ ...row, id: 'form', title: 'Order form', latestRunCompletedAt: now, updatedAt: now },
      [start, { ...report, id: 'form-ask', createdAt: now, updatedAt: now }]);
    t3.send(t3.updated(t3.rows.get('form')!));
    await have(next, 'Order form');
    await vi.waitFor(() => expect(next.alerts).toEqual(['@studio/form/form-ask']));
    await later();
    expect(next.alerts).toHaveLength(1);
  });
});

describe('Cards of a machine that goes and comes back', () => {
  /** Two asks: one waits, one is snoozed until tomorrow, and one more was marked done. */
  const three = async (t3: Machine) => {
    for (const title of ['Open', 'Snoozed', 'Done']) t3.hold(...waiting(title.toLowerCase(), title));
    const d = await dusk(t3);
    await have(d, 'Open', 'Snoozed', 'Done');
    const cards = await d.board();
    const until = tomorrow();
    await press(d, cards.Snoozed, 'snoozed', { snoozedUntil: until });
    await press(d, cards.Done, 'done');
    d.alerts.length = 0;
    const back = { Open: { id: cards.Open.id, status: 'open' }, Snoozed: { id: cards.Snoozed.id, status: 'snoozed', snoozedUntil: until },
      Done: { id: cards.Done.id, status: 'done' } };
    return { d, back };
  };

  it('are off the list and out of the counts while the machine is turned off, and as they were once it is on', async () => {
    const t3 = await anotherMachine();
    const { d, back } = await three(t3);
    await d.call('PATCH', '/environments/studio', { enabled: false });
    expect(Object.keys(await d.board())).toEqual(['Done']);
    expect((await d.call('GET', '/snapshot')).body.counts.needsYou).toBe(0);
    await d.call('PATCH', '/environments/studio', { enabled: true });
    await vi.waitFor(async () => expect((await d.feed()).environments).toMatchObject([{ status: 'online' }]), { timeout: 5000 });
    expect(await d.board()).toMatchObject(back);
    expect(d.alerts).toEqual([]);
  });

  it('close and say so when the machine is taken out, and are the same cards when it is paired again', async () => {
    const t3 = await anotherMachine();
    const { d, back } = await three(t3);
    expect((await d.call('DELETE', '/environments/studio')).body).toMatchObject({ disconnected: true });
    expect(await d.board()).toMatchObject({
      Open: { id: back.Open.id, status: 'done', resolutionNote: 'machine_removed', environmentName: 'Studio' },
      Snoozed: { id: back.Snoozed.id, status: 'done', resolutionNote: 'machine_removed' },
      Done: { status: 'done', resolutionNote: null },
    });
    expect((await d.call('GET', '/snapshot')).body.counts.needsYou).toBe(0);
    await d.close();
    pair(d.dbPath, { local: t3 });
    const next = await dusk(null, d.dbPath);
    await vi.waitFor(async () => expect(await next.board()).toMatchObject(back), { timeout: 5000 });
    expect(stored(next)).toHaveLength(3);
    expect(next.alerts).toEqual([]);
  });

  it('are one card for each ask when the machine is reached another way', async () => {
    const [near, far] = [await anotherMachine(), await anotherMachine()];
    for (const t3 of [near, far]) t3.hold(...waiting('header', 'Website header'));
    const dbPath = database();
    pair(dbPath, { local: near, lan: far });
    const d = await dusk(null, dbPath);
    await have(d, 'Website header');
    const before = (await d.board())['Website header'];
    near.state.away = true;
    near.drop();
    await d.call('POST', '/environments/probe-all');
    await vi.waitFor(() => expect(far.state.sockets).toBe(1), { timeout: 5000 });
    far.hold(...waiting('footer', 'Website footer'));
    far.send(far.updated(far.rows.get('footer')!));
    await d.shows('Website footer');
    expect((await d.board())['Website header']).toMatchObject({ id: before.id, status: 'open' });
    expect(d.store.listCards().filter((c) => c.threadTitle === 'Website header')).toHaveLength(1);
    expect(d.alerts.filter((id) => id === before.id)).toHaveLength(1);
  });
});

describe('This computer, while its history reader stops and comes back', () => {
  const usual = { ...READER_BOUNDS };
  // The cards change hands at every check that finds the reader another way than before.
  beforeEach(() => { Object.assign(READER_BOUNDS, { handOverMs: 0 }); });
  afterEach(() => { Object.assign(READER_BOUNDS, usual); });
  /** This computer: its T3 over the link, and the reader of the same threads. */
  const studio = async (...asks: [Listed, Said[]][]) => {
    const t3 = await anotherMachine();
    const history = ownHistory();
    const hold = (...ask: [Listed, Said[]]) => { t3.hold(...ask); history.hold(...ask); };
    for (const ask of asks) hold(...ask);
    return { t3, history, hold };
  };
  const names = ['Open', 'Done', 'Snoozed', 'Hidden', 'Raised'];

  for (const first of ['works', 'breaks'] as const) {
    it(`keeps one card for an ask, with what the person did and no second alert, when the reader ${first} at first`, async () => {
      const { t3, history } = await studio(...names.map((title) => waiting(title.toLowerCase(), title)));
      history[first]();
      const dbPath = database();
      pair(dbPath, { local: t3 });
      const d = await dusk(null, dbPath, history.config);
      await check(d);
      await have(d, ...names);
      await check(d);
      // The link brings all of them at once, for which there is one alert.
      const told = first === 'works' ? 5 : 1;
      await vi.waitFor(() => expect(alerts(d)).toHaveLength(told));
      const before = await d.board();
      expect(stored(d).map((c) => c.threadId).sort()).toEqual(names.map((n) => n.toLowerCase()).sort());
      const until = tomorrow();
      await press(d, before.Done, 'done');
      await press(d, before.Snoozed, 'snoozed', { snoozedUntil: until });
      await press(d, before.Hidden, 'hidden');
      await d.call('POST', `/cards/${encodeURIComponent(before.Raised.id)}/priority`, { priority: 'urgent' });
      const turns = first === 'works' ? ['breaks', 'works', 'breaks'] as const : ['works', 'breaks', 'works'] as const;
      for (const turn of turns) {
        history[turn]();
        await check(d);
        const cards = await d.board();
        expect([turn, cards]).toMatchObject([turn, {
          Open: { id: before.Open.id, status: 'open' }, Done: { id: before.Done.id, status: 'done' },
          Snoozed: { id: before.Snoozed.id, status: 'snoozed', snoozedUntil: until }, Hidden: { id: before.Hidden.id, status: 'hidden' },
          Raised: { id: before.Raised.id, status: 'open', priority: 'urgent' },
        }]);
        expect(stored(d)).toHaveLength(5);
        expect(shown(cards.Open)).toEqual(shown(before.Open));
      }
      expect(alerts(d)).toHaveLength(told);
    });
  }

  it('keeps one card, with one alert, for a report that says FAILED on a run that ended well', async () => {
    const { t3, history } = await studio(waiting('pages', 'Publish the help pages', FAILED('Give the agent access to the help site')));
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    const { id } = (await d.board())['Publish the help pages'];
    for (const turn of ['breaks', 'works', 'breaks'] as const) {
      history[turn]();
      await check(d);
      expect((await d.board())['Publish the help pages']).toMatchObject({ id, status: 'open', kind: 'failed_run' });
      expect(stored(d)).toHaveLength(1);
    }
    await vi.waitFor(() => expect(alerts(d)).toEqual([id]));
  });

  it('leaves out the card of a thread that is snoozed in T3 until the snooze ends, whichever of the two keeps it', async () => {
    const until = tomorrow();
    const [row, messages] = waiting('later', 'Later');
    const [broken, report] = waiting('broken', 'Broken', FAILED('Fix the lint'));
    const { t3, history } = await studio([{ ...row, snoozedUntil: until }, messages],
      [{ ...broken, status: 'failed', snoozedUntil: until }, report], waiting('open', 'Open'));
    const dbPath = database();
    pair(dbPath, { local: t3 });
    let d = await dusk(null, dbPath, { ...history.config, ...contexts('Later') });
    const seen = async () => {
      const { cards, counts, contextVisibility, workstreams } = (await d.call('GET', '/snapshot')).body as DashboardSnapshot;
      // A reader that stops, and a T3 that is not running, have a card of their own.
      const others = cards.filter((card) => !card.threadId && card.status === 'open').length;
      return { cards: cards.filter((card) => card.threadId).map((card) => card.threadTitle), needsYou: counts.needsYou - others,
        inContexts: contextVisibility!.contexts.map((context) => [context.contextId, context.activeItemCount]),
        threads: Object.fromEntries(workstreams.map((w) => [w.title, [w.status, w.blockedOnMeCount, w.blockedOnMeSummary.length]])) };
    };
    const asleep = { cards: ['Open'], needsYou: 1, inContexts: [['northwind', 0], ['other', 1]],
      threads: { Later: ['idle', 0, 0], Broken: ['idle', 0, 0], Open: ['needs_you', 1, 1] } };
    await d.shows('Later');
    for (const turn of ['works', 'breaks', 'works'] as const) {
      history[turn]();
      await check(d);
      expect([turn, await seen()]).toMatchObject([turn, asleep]);
    }
    const [open] = d.store.listCards('open').filter((card) => card.threadId === 'open');
    await vi.waitFor(() => expect(alerts(d)).toEqual([open.id]));
    // T3 is stopped, so that nothing but what was stored says that the thread is snoozed.
    await d.close();
    t3.state.away = true;
    d = await dusk(null, dbPath, { ...history.config, ...contexts('Later') });
    await check(d);
    expect(await seen()).toMatchObject(asleep);
    expect(alerts(d)).toEqual([]);
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(until) + 1);
    await check(d);
    expect(await seen()).toMatchObject({ needsYou: 3, inContexts: [['northwind', 1], ['other', 2]],
      threads: { Later: ['needs_you', 1, 1], Broken: ['failed', 1, 1], Open: ['needs_you', 1, 1] } });
    const woken = d.store.listCards('open').filter((card) => card.threadId === 'later' || card.threadId === 'broken');
    await vi.waitFor(() => expect(alerts(d).sort()).toEqual(woken.map((card) => card.id).sort()));
  });

  it('leaves out every card of a thread snoozed in T3 after a start without T3, also one whose ask the link never stored', async () => {
    const [row, messages] = waiting('later', 'Later', 'The import broke off.\n\nFAILED\nNeeds operator: none\nDefault: none');
    // A question takes the place of such a failure on the link. The reader keeps both.
    const { t3, history } = await studio([{ ...row, snoozedUntil: tomorrow() }, [...messages, said('later-more', 'assistant', NEEDS('Approve the footer'), 3)]]);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    let d = await dusk(null, dbPath, history.config);
    await d.shows('Later');
    for (const away of [false, true]) {
      await check(d);
      expect([away, stored(d).map((card) => [card.askMessageId, card.status]).sort()]).toEqual([away, [['later-ask', 'open'], ['later-more', 'open']]]);
      expect([away, await d.board(), alerts(d)]).toEqual([away, {}, []]);
      await d.close();
      t3.state.away = true;
      if (!away) d = await dusk(null, dbPath, history.config);
    }
  });

  it('shows an ask from after the link lost its session, since the person may have ended the snooze by then', async () => {
    const [row, messages] = waiting('later', 'Later');
    const { t3, history } = await studio([{ ...row, snoozedUntil: tomorrow() }, messages]);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    let d = await dusk(null, dbPath, history.config);
    await d.shows('Later');
    t3.state.signedOut = true;
    t3.drop();
    await vi.waitFor(async () => expect((await d.feed()).environments).toMatchObject([{ status: 'sign_in' }]), { timeout: 5000 });
    await check(d);
    expect([stored(d).length, await d.board(), alerts(d)]).toEqual([1, {}, []]);
    // The person writes in T3, which ends the snooze, and the agent asks something else.
    history.hold({ ...row, updatedAt: at(125) }, [...messages, said('later-answer', 'user', 'Take the photo.', 124), said('later-more', 'assistant', NEEDS('Approve the footer'), 125)]);
    await check(d);
    const card = (await d.board()).Later;
    expect(card).toMatchObject({ status: 'open', askMessageId: 'later-more', summary: 'Approve the footer' });
    await vi.waitFor(() => expect(alerts(d)).toEqual([card.id]));
    await d.close();
    d = await dusk(null, dbPath, history.config);
    await check(d);
    expect((await d.board()).Later).toMatchObject({ id: card.id, status: 'open' });
  });

  it('leaves out the cards the reader filed while its T3 is turned off in Connections, and alerts for none of them', async () => {
    const { t3, history, hold } = await studio(waiting('open', 'Open'));
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    await vi.waitFor(() => expect(alerts(d)).toHaveLength(1));
    await d.call('PATCH', '/environments/studio', { enabled: false });
    hold(...waiting('more', 'More'));
    await check(d);
    expect(stored(d)).toHaveLength(2);
    expect(await d.board()).toEqual({});
    expect((await d.call('GET', '/snapshot')).body.counts.needsYou).toBe(0);
    await later();
    expect(alerts(d)).toHaveLength(1);
    await d.call('PATCH', '/environments/studio', { enabled: true });
    await check(d);
    expect(Object.keys(await d.board()).sort()).toEqual(['More', 'Open']);
    await vi.waitFor(() => expect(alerts(d)).toHaveLength(2));
  });

  it('takes answers over the link once the reader has failed for a while, also on a hidden card that is opened again', async () => {
    Object.assign(READER_BOUNDS, { handOverMs: 300 });
    const { t3, history } = await studio(waiting('open', 'Open'), waiting('hidden', 'Hidden'));
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    const before = await d.board();
    await vi.waitFor(() => expect(alerts(d)).toHaveLength(2));
    await press(d, before.Hidden, 'hidden');
    const linked = () => stored(d).map((card) => linkedSource(card) !== null);
    history.breaks();
    // One check that fails moves nothing, since the next one often reads again.
    await check(d);
    expect(linked()).toEqual([false, false]);
    await new Promise((resolve) => setTimeout(resolve, 350));
    await check(d);
    expect(linked()).toEqual([true, true]);
    expect(await d.board()).toMatchObject({ Open: { status: 'open' }, Hidden: { status: 'hidden' } });
    await press(d, before.Hidden, 'open');
    await check(d);
    for (const [id, title] of [['open', 'Open'], ['hidden', 'Hidden']]) {
      expect(await d.answer(id, 'Take the photo.')).toEqual([200, undefined]);
      expect((await d.board())[title]).toMatchObject({ id: before[title].id, status: 'done', resolutionNote: 'Take the photo.' });
    }
    expect(t3.state.answers).toEqual(['open: Take the photo.', 'hidden: Take the photo.']);
    expect(stored(d)).toHaveLength(2);
    expect(alerts(d)).toHaveLength(2);
  });

  it('leaves the cards to the link while the reader fails and T3 writes nothing, and takes them back once it reads', async () => {
    const { t3, history } = await studio(waiting('open', 'Open'));
    utimesSync(path.join(history.config.t3DataDir, 'statev2.sqlite'), new Date(at(1)), new Date(at(1)));
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    await d.shows('Open');
    // The first read opened a card, whose thread the next one asks for by name.
    await check(d);
    /** The sync of every 30 seconds, which has its answers from before while T3 writes nothing. */
    const sync = () => d.sync.syncNow(true, { cached: true });
    const linked = () => stored(d).map((card) => linkedSource(card) !== null);
    history.breaks();
    await sync();
    await d.environments.checkLocal();
    expect(linked()).toEqual([false]);
    // The read before an answer is the first to fail, and the next check of the reader looks for itself.
    const card = (await d.board()).Open;
    const refused = await d.call('POST', `/cards/${card.id}/reply`,
      { message: 'Take the photo.', clientRequestId: 'r-1', expectedAskMessageId: card.askMessageId });
    expect([refused.status, t3.state.answers]).toEqual([503, []]);
    await d.environments.checkLocal();
    expect(linked()).toEqual([true]);
    await sync();
    expect(linked()).toEqual([true]);
    history.works();
    await d.environments.checkLocal();
    await sync();
    expect(linked()).toEqual([false]);
    expect((await d.board()).Open).toMatchObject({ id: card.id, status: 'open' });
  });

  it('keeps another machine\'s card that was opened again although its ask is closed, also when the reader just read', async () => {
    const { t3, history } = await studio(waiting('own', 'Own'));
    const attic = await anotherMachine('attic', 'Attic');
    const ask = waiting('header', 'Website header');
    attic.hold(...ask);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    pair(dbPath, { lan: attic });
    const d = await dusk(null, dbPath, history.config);
    await have(d, 'Website header');
    attic.hold(...answered(ask));
    attic.drop();
    await vi.waitFor(async () => expect((await d.board())['Website header'].status).toBe('done'), { timeout: 5000 });
    await check(d);
    await press(d, (await d.board())['Website header'], 'open');
    await d.environments.checkLocal();
    expect((await d.board())['Website header'].status).toBe('open');
    expect(await d.answer('header', 'The plain one after all.')).toEqual([200, undefined]);
    expect((await d.board())['Website header']).toMatchObject({ status: 'done', resolutionNote: 'The plain one after all.' });
  });

  it('keeps what the reader read of a question that T3 waits on', async () => {
    const { t3, history } = await studio();
    const row = listed('header', 'Website header', { status: 'waiting' });
    const messages = [said('header-start', 'user', 'Please begin.', 0)];
    const questions = [{ id: 'q1', header: 'Header', question: 'Which header do you want?', options: [{ label: 'The photo' }, { label: 'The plain one' }] }];
    t3.asks(row, questions, { id: 'request-1', createdAt: at(1) }, messages);
    history.hold(row, messages);
    history.asks('header', 'request-1', questions);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    let d = await dusk(null, dbPath, history.config);
    await check(d);
    const before = (await d.board())['Website header'];
    expect(before.summary).toContain('Which header do you want?');
    const same = { id: before.id, status: 'open', title: before.title, summary: before.summary, body: before.body, items: before.items,
      metadata: { t3RuntimeRequest: before.metadata.t3RuntimeRequest } };
    for (const turn of ['breaks', 'works', 'breaks'] as const) {
      history[turn]();
      await check(d);
      expect([turn, (await d.board())['Website header']]).toMatchObject([turn, same]);
    }
    await d.close();
    d = await dusk(null, dbPath, history.config);
    await d.shows('Website header');
    await check(d);
    expect((await d.board())['Website header']).toMatchObject(same);
    expect(stored(d)).toHaveLength(1);
  });

  it('opens a question again that the reader closed with its thread, once T3 waits on it and the reader is away', async () => {
    const { t3, history } = await studio();
    const row = listed('header', 'Website header', { status: 'waiting' });
    const messages = [said('header-start', 'user', 'Please begin.', 0)];
    const questions = [{ id: 'q1', header: 'Header', question: 'Which header do you want?', options: [{ label: 'The photo' }, { label: 'The plain one' }] }];
    history.hold(row, messages);
    history.asks('header', 'request-1', questions);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    const { id } = (await d.board())['Website header'];
    d.store.updateCardStatus(id, 'done', { resolutionNote: 't3_request_archived' });
    history.breaks();
    await check(d);
    t3.asks(row, questions, { id: 'request-1', createdAt: at(1) }, messages);
    t3.drop();
    await vi.waitFor(async () => expect((await d.board())['Website header']).toMatchObject({ id, status: 'open' }), { timeout: 5000 });
    expect(stored(d)).toHaveLength(1);
  });

  it('closes its cards when the person disconnects it while nothing reads them, and the reader opens them again', async () => {
    const [both, only] = [waiting('both', 'Both'), waiting('only', 'Only the reader')];
    const { t3, history } = await studio(both);
    history.hold(...only);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    const before = await d.board();
    const are = async (status: string, note: string | null) => expect(await d.board()).toMatchObject({
      Both: { id: before.Both.id, status, resolutionNote: note }, 'Only the reader': { id: before['Only the reader'].id, status, resolutionNote: note } });
    await are('open', null);
    history.breaks();
    await check(d);
    await d.call('DELETE', '/environments/studio');
    await are('done', 'machine_removed');
    history.works();
    await check(d);
    await are('open', null);
    expect(stored(d)).toHaveLength(2);
  });

  it('keeps a card the link filed when the reader read the history just before its message came', async () => {
    const { t3, history } = await studio();
    const [row, messages] = waiting('open', 'Open');
    t3.hold(row, messages);
    history.hold(row, messages.slice(0, 1));
    history.breaks();
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    await have(d, 'Open');
    const { id } = (await d.board()).Open;
    history.works();
    await check(d);
    expect((await d.board()).Open).toMatchObject({ id, status: 'open' });
    history.hold(row, messages);
    await check(d);
    expect((await d.board()).Open).toMatchObject({ id, status: 'open' });
    expect(stored(d)).toHaveLength(1);
  });

  /** A card of this computer, and T3 as it takes the next answer: it has it, and says so once `over` is called. */
  const answering = async () => {
    const ask = waiting('open', 'Open', NEEDS('Choose the header').replace('wait', 'use the plain one'));
    const parts = await studio(ask);
    const dbPath = database();
    pair(dbPath, { local: parts.t3 });
    const d = await dusk(null, dbPath, parts.history.config);
    await vi.waitFor(async () => expect((await d.feed()).environments).toMatchObject([{ status: 'online' }]), { timeout: 5000 });
    await check(d);
    let over = () => {};
    parts.t3.state.says = new Promise((resolve) => { over = resolve; });
    return { ...parts, d, ask, card: (await d.board()).Open, over };
  };
  type Answer = [route: string, body: object];
  const reply = (card: InboxCard, clientRequestId = 'r-1'): Answer => [`/cards/${card.id}/reply`,
    { message: 'Take the photo.', clientRequestId, expectedAskMessageId: card.askMessageId }];
  const decision = (card: InboxCard, clientRequestId = 'r-1'): Answer => [`/cards/${card.id}/decide`, { clientRequestId,
    decisions: [{ index: 0, choice: 'default', expectedAsk: card.items[0].ask }] }];
  const byDefault = (card: InboxCard): Answer => [`/cards/${card.id}/take-default`, { expectedAskMessageId: card.askMessageId }];

  it('sends one answer to a card when the reader comes back or goes while it is on its way', async () => {
    for (const goes of ['over the link', 'by itself']) {
      for (const second of [reply, decision]) {
        const { t3, history, d, card, over } = await answering();
        const linked = goes === 'over the link';
        if (linked) history.breaks();
        await check(d);
        const first = d.call('POST', ...reply(card));
        await vi.waitFor(() => expect(t3.state.answers).toHaveLength(1));
        // The same card is now the other reader's, with what was typed still in its box.
        if (linked) history.works(); else history.breaks();
        await check(d);
        expect(linkedSource((await d.board()).Open) === null).toBe(linked);
        const again = d.call('POST', ...second(card, 'r-2'));
        await later();
        over();
        expect((await first).status).toBe(200);
        expect(t3.state.answers).toEqual(['open: Take the photo.']);
        expect(await again).toMatchObject({ status: 409, body: { error: expect.stringContaining('already in flight') } });
      }
    }
  });

  describe('opens a question again that the agent asks once more before the answer to it is written down', () => {
    type Answering = Awaited<ReturnType<typeof answering>>;
    /** T3 has the answer, and since then the same question again, which is news. */
    const asksAgain = async ({ t3, hold, ask: [row, messages] }: Pick<Answering, 't3' | 'hold' | 'ask'>, answer = t3.state.commands[0]) => {
      const now = Date.now();
      const then = (message: Said, ms: number) => ({ ...message, createdAt: new Date(now + ms).toISOString(), updatedAt: new Date(now + ms).toISOString() });
      const more = [then(said(answer.messageId, 'user', answer.text, 2), 0), then(said('open-again', 'assistant', messages[1].text, 3), 1)];
      const next = { ...row, latestUserMessageAt: more[0].createdAt, latestUserAuthoredMessageAt: more[0].createdAt, updatedAt: more[1].createdAt };
      hold(next, [...messages, ...more]);
      // The link hears of it at once, and the history reader at its next look.
      t3.send(t3.updated(next));
      await later();
    };
    const isAskedAgain = async (d: Dusk, { id }: InboxCard) => {
      await vi.waitFor(async () => expect((await d.board()).Open).toMatchObject({ id, status: 'open', askMessageId: 'open-again' }));
      expect(stored(d)).toHaveLength(1);
    };

    const answers = [['a reply', reply], ['a decision', decision], ['the default', byDefault]] as const;
    for (const by of ['the reader', 'the link'] as const) {
      const look = async (d: Dusk, { t3, history }: Pick<Answering, 't3' | 'history'>) => {
        if (by === 'the link') { history.breaks(); t3.drop(); }
        await check(d);
      };
      for (const [how, press] of answers) {
        it(`${how}, read by ${by}`, async () => {
          const { d, card, over, ...parts } = await answering();
          const answer = d.call('POST', ...press(card));
          await vi.waitFor(() => expect(parts.t3.state.answers).toHaveLength(1));
          await asksAgain(parts);
          over();
          expect((await answer).status).toBe(200);
          expect((await d.board()).Open.status).toBe('done');
          await look(d, parts);
          await isAskedAgain(d, card);
        });

        it(`${how} that was found in T3 later, read by ${by}`, async () => {
          const { d, card, ...parts } = await answering();
          parts.t3.state.says = null;
          expect(await d.call('POST', ...press(card))).toMatchObject({ status: 503, body: { mayHaveArrived: true } });
          await asksAgain(parts);
          await vi.waitFor(async () => {
            await d.environments.checkLocal();
            expect(await d.call('POST', ...press(card))).toMatchObject({ status: 200 });
          }, { timeout: 5000 });
          expect(parts.t3.state.answers).toHaveLength(1);
          expect((await d.board()).Open.status).toBe('done');
          await look(d, parts);
          await isAskedAgain(d, card);
        });
      }
    }

    it('the default through the `t3` command, which this computer uses without a link', async () => {
      const dir = path.dirname(database());
      const [cli, out, end] = ['t3', 'went-out', 'over'].map((name) => path.join(dir, name));
      writeFileSync(cli, `#!/bin/sh\ncat > /dev/null\ntouch '${out}'\nwhile [ ! -e '${end}' ]; do sleep 0.02; done\necho '{"messageId":"open-default"}'\n`, { mode: 0o755 });
      const ask = waiting('open', 'Open', NEEDS('Choose the header').replace('wait', 'use the plain one'));
      const parts = await studio(ask);
      const d = await dusk(null, database(), { ...parts.history.config, t3CliBin: cli });
      await check(d);
      const card = (await d.board()).Open;
      const answer = d.call('POST', ...byDefault(card));
      await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 5000 });
      await asksAgain({ ...parts, ask }, { threadId: 'open', messageId: 'open-default', text: 'Go with your default.' });
      writeFileSync(end, '');
      expect((await answer).status).toBe(200);
      expect((await d.board()).Open.status).toBe('done');
      await check(d);
      await isAskedAgain(d, card);
    });

    it('a reply that broke off, which the reader finds in the thread by itself', async () => {
      const { d, card, ...parts } = await answering();
      parts.t3.state.says = null;
      expect((await d.call('POST', ...reply(card))).status).toBe(503);
      await asksAgain(parts);
      await check(d);
      await isAskedAgain(d, card);
    });

    for (const [how, press] of answers) {
      it(`${how} over the link`, async () => {
        const { d, card, over, history, t3, ...parts } = await answering();
        history.breaks();
        await check(d);
        const answer = d.call('POST', ...press(card));
        await vi.waitFor(() => expect(t3.state.answers).toHaveLength(1));
        await asksAgain({ t3, ...parts });
        over();
        expect((await answer).status).toBe(200);
        t3.drop();
        await isAskedAgain(d, card);
      });
    }
  });

  it('closes a card answered while the reader was away, files a new ask once, and neither changes when the reader is back', async () => {
    const [open, more] = [waiting('open', 'Open'), waiting('more', 'More')];
    const { t3, history, hold } = await studio(open);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    await check(d);
    const before = (await d.board()).Open;
    await vi.waitFor(() => expect(alerts(d)).toEqual([before.id]));
    history.breaks();
    await check(d);
    hold(...answered(open));
    hold(...more);
    t3.drop();
    await vi.waitFor(async () => expect(await d.board()).toMatchObject({ Open: { status: 'done' }, More: { status: 'open' } }), { timeout: 5000 });
    const { id } = (await d.board()).More;
    history.works();
    await check(d);
    expect(await d.board()).toMatchObject({ Open: { id: before.id, status: 'done', resolutionNote: 'answered_in_t3' }, More: { id, status: 'open' } });
    expect(stored(d)).toHaveLength(2);
    expect(alerts(d)).toEqual([before.id, id]);
  });

  it('alerts for a newer run that failed in the same words before anything showed that the reader had stopped', async () => {
    const report = (run: number, minute: number) => ({ ...said(`build-report-${run}`, 'assistant', FAILED('Free some space on the disk'), minute), runId: `run:build:${run}` });
    const row = { ...listed('build', 'Nightly build'), status: 'failed' };
    const messages = [said('build-start', 'user', 'Please begin.', 0), report(1, 1)];
    const { t3, history } = await studio([row, messages]);
    const dbPath = database();
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    await check(d);
    const { id } = (await d.board())['Nightly build'];
    await vi.waitFor(() => expect(alerts(d)).toEqual([id]));
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'build/build-report-1': 'open' }), { timeout: 5000 });
    // The link hears of the second run at once. The reader reads nothing of it any more, and has waited its time.
    Object.assign(READER_BOUNDS, { askWaitMs: 0 });
    t3.hold({ ...row, latestRunId: 'run:build:2', latestRunStartedAt: at(4), latestRunCompletedAt: at(6), updatedAt: at(6),
      latestUserMessageAt: at(4), latestUserAuthoredMessageAt: at(4), latestVisibleMessage: report(2, 6) },
    [...messages, said('build-again', 'user', 'Try again.', 4), report(2, 6)]);
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'build/build-report-2': 'open' }), { timeout: 5000 });
    await later();
    expect((await d.board())['Nightly build']).toMatchObject({ id, status: 'open', askCreatedAt: at(1) });
    history.breaks();
    await check(d);
    expect((await d.board())['Nightly build']).toMatchObject({ id, status: 'open', askCreatedAt: at(6), askMessageId: 'build-report-2' });
    expect(stored(d)).toHaveLength(1);
    await vi.waitFor(() => expect(alerts(d)).toEqual([id, id]));
  });

  it('keeps the list through a restart, whether or not the reader reads by then', async () => {
    const { t3, history } = await studio(waiting('open', 'Open'));
    const dbPath = database();
    pair(dbPath, { local: t3 });
    let d = await dusk(null, dbPath, history.config);
    await check(d);
    await check(d);
    const { id } = (await d.board()).Open;
    await vi.waitFor(() => expect(alerts(d)).toEqual([id]));
    for (const turn of ['breaks', 'works'] as const) {
      await d.close();
      history[turn]();
      d = await dusk(null, dbPath, history.config);
      // Before the reader was checked and before T3 sent anything.
      expect(await d.board()).toMatchObject({ Open: { id, status: 'open' } });
      await d.shows('Open');
      await check(d);
      expect(await d.board()).toMatchObject({ Open: { id, status: 'open' } });
      expect(stored(d)).toHaveLength(1);
      expect(alerts(d)).toEqual([]);
    }
  });
});

describe('An update from a version that kept no cards for paired machines', () => {
  /** Takes a database back to what the version before had: the asks without their cards, and the alerts by its own keys. */
  const older = (dbPath: string, alerted: string[]) => {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      DROP TRIGGER environment_asks_changed;
      DROP INDEX idx_environment_asks_due;
      ALTER TABLE environment_asks DROP COLUMN card_due;
      ALTER TABLE environment_asks DROP COLUMN card_id;
      ALTER TABLE environment_asks DROP COLUMN snoozed_until;
      DELETE FROM cards;
      DELETE FROM push_sent_log;
      DELETE FROM kv_meta WHERE key = 'machine_asks_quiet_before';
    `);
    const asks = db.prepare('SELECT id, ask_at FROM environment_asks').all() as { id: string; ask_at: string }[];
    for (const ask of asks) {
      if (!alerted.some((thread) => ask.id.includes(`/${thread}/`))) continue;
      db.prepare('INSERT INTO push_sent_log (dedupe_key, card_id, sent_at) VALUES (?, ?, ?)').run(`${ask.id}:${ask.ask_at}`, ask.id, at(2));
    }
    db.close();
    return asks.map((ask) => ask.id);
  };

  it('files each open ask once, shows no answered one and sends no alert, also when it starts again', async () => {
    const t3 = await anotherMachine();
    const closed = waiting('closed', 'Closed');
    for (const ask of [waiting('alerted', 'Alerted'), waiting('quiet', 'Quiet'), closed]) t3.hold(...ask);
    const d = await dusk(t3);
    await have(d, 'Alerted', 'Quiet', 'Closed');
    t3.hold(...answered(closed));
    t3.drop();
    await vi.waitFor(async () => expect(await d.cards()).toEqual(['alerted', 'quiet']), { timeout: 5000 });
    await d.close();
    const ids = older(d.dbPath, ['alerted', 'closed']);
    expect(ids).toHaveLength(3);
    // The machine sleeps at the first start, and is back at the second.
    t3.state.away = true;
    const first = await dusk(null, d.dbPath);
    const cards = await first.board();
    expect(Object.keys(cards).sort()).toEqual(['Alerted', 'Quiet']);
    // Under the ID the page had for it before, so a half-typed answer in the browser finds its card.
    expect(ids).toEqual(expect.arrayContaining([cards.Alerted.id, cards.Quiet.id]));
    await first.close();
    t3.state.away = false;
    const second = await dusk(null, d.dbPath);
    await second.shows('Quiet');
    await second.sync.syncNow(false);
    const again = await second.board();
    expect([again.Alerted.id, again.Quiet.id]).toEqual([cards.Alerted.id, cards.Quiet.id]);
    expect(stored(second)).toHaveLength(2);
    expect([...first.alerts, ...second.alerts]).toEqual([]);
  });
});
