import { unlinkSync, writeFileSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { computeRailBadges } from '@dusk/shared/badges';
import { takesRequest } from '@dusk/shared/card-requests';
import { inGroup } from '@dusk/shared/groups';
import { dashboardSnapshotSchema } from '@dusk/shared/schemas';
import { groupOpenCards, sortOpenCards } from '@dusk/shared/sorting';
import type { FlowAnswer, InboxCard } from '@dusk/shared/types';
import { cardsForView } from '../contexts/service.js';
import { pushKey } from '../services/push.js';
import { reconcileCards } from '../services/card-dedup.js';
import { at, cleanUp, database, dusk, later, signUp } from './fixtures/linked-machine.js';

afterEach(cleanUp);

const ask = (id: string, since?: string) => ({ id, question: 'Which colour for ' + id + '?', since, answers: [{ label: 'Green' }] });
const point = { id: 'cart', product: 'shop', title: 'Shopping cart', state: 'stuck', why: { reason: 'Paint' } };
const list = (count = 1) => ({
  version: 1, made: at(1), products: [{ id: 'shop', name: 'Web shop', asks: Array.from({ length: count }, (_, i) => ask('q' + (count - i))) }],
  points: [point], questions: [{ reason: 'Paint', question: 'Standard question?' }],
});
const waiting = (cards: InboxCard[]) => cards.filter(c => c.status === 'open' && c.metadata.flowAsk);
async function boot(content?: object, db = signUp(database()), quiet = false) {
  const flowFile = db + '.json';
  if (content) writeFileSync(flowFile, JSON.stringify(content));
  const d = await dusk(null, db, { flowFile, quietHours: { enabled: quiet, start: '00:00', end: '24:00', timezone: 'UTC' } });
  // Health can be ready while the first read still holds the file. A second start then does nothing.
  const first = vi.spyOn(d.sync.flow!, 'start');
  await d.app.ready();
  await first.mock.results[0].value;
  first.mockRestore();
  const read = async (next: object | null) => {
    if (next) writeFileSync(flowFile, JSON.stringify(next));
    else unlinkSync(flowFile);
    await d.sync.flow!.start(false);
  };
  const answers = (...answers: FlowAnswer[]) => {
    d.sync.flowAnswers = () => answers;
    d.sync.announce();
  };
  const card = () => d.store.getCardByFingerprint('flow:q1')!;
  const snapshot = () => d.sync.buildSnapshot();
  return { ...d, db, read, answers, card, snapshot };
}

it('puts 81 questions after other cards, outside groups, and alerts once when two more come', async () => {
  const d = await boot(list(81));
  const before = d.snapshot();
  const cards = waiting(before.cards);
  expect(cards).toHaveLength(81);
  expect(cards.every(c => d.store.hasPushBeenSent(pushKey(c)))).toBe(true);
  expect(cards.every(c => c.kind === 'decision' && c.threadId === null && c.groupId === null && !takesRequest(c))).toBe(true);
  expect(cardsForView(cards, new Set(['work', 'personal']))).toHaveLength(81);
  expect(cards.every(c => inGroup(c, 'all') && !inGroup(c, 'work'))).toBe(true);
  const without = { ...before, cards: before.cards.filter(c => !c.metadata.flowAsk) };
  const badges = computeRailBadges(before, 'all');
  const base = computeRailBadges(without, 'all');
  expect(badges.inbox.count).toBe(base.inbox.count + 81);
  expect(badges.workstreams).toEqual(base.workstreams);
  expect(computeRailBadges(before, 'work')).toEqual(computeRailBadges(without, 'work'));
  const other: InboxCard = { ...cards[0], kind: 'tracker_triage', metadata: {}, id: 'task' };
  const sections = groupOpenCards(sortOpenCards([...cards, other]));
  expect(sections.at(-1)?.label).toBe('Flow');
  expect(sections.at(-1)?.cards.map(c => c.metadata.flowAsk)).toEqual(Array.from({ length: 81 }, (_, i) => 'q' + (i + 1)));
  dashboardSnapshotSchema.parse(before);
  await d.sync.syncNow();
  expect(d.alerts).toEqual([]);
  const more = list(81);
  more.products[0].asks.push(ask('new', at(2)), ask('first', at(1)));
  await d.read(more);
  await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
  await d.sync.syncNow();
  expect(d.alerts).toHaveLength(1);
  expect(sortOpenCards(waiting(d.snapshot().cards)).slice(0, 2).map(c => c.metadata.flowAsk)).toEqual(['first', 'new']);
});

it('keeps the same card and snooze from point to part, then closes with the answer', async () => {
  const d = await boot({ ...list(0), points: [{ ...point, ask: ask('q1') }], groups: [{ id: 'small' }],
    changes: [{ id: 'bill', title: 'Address on bill', group: 'small', ask: ask('bill') }] });
  expect(waiting(d.snapshot().cards)).toHaveLength(2);
  const { id } = d.card();
  const until = at(1500);
  expect((await d.call('POST', '/cards/' + id + '/status', { status: 'snoozed', snoozedUntil: until })).status).toBe(200);
  await d.read({ ...list(0), products: [{ ...list(0).products[0], parts: [{ id: 'cart', name: 'Checkout', asks: [{ id: 'q1', question: 'Blue?' }] }] }] });
  expect(d.card()).toMatchObject({ id, status: 'snoozed', snoozedUntil: until, title: 'Web shop, Checkout', summary: 'Blue?' });
  await d.read(list(0));
  await d.read(list());
  expect(d.card()).toMatchObject({ id, status: 'snoozed', snoozedUntil: until });
  expect(d.store.getCardByFingerprint('flow:bill')?.resolutionNote).toContain('no longer');
  d.answers({ id: 'one', ask: 'q1', answer: 'Yes', words: 'For the shop.', state: 'waiting', at: at(119) });
  expect(d.card()).toMatchObject({ status: 'done', resolutionNote: 'Yes\nFor the shop.' });
  expect((await d.call('GET', '/cards/closed?id=' + id)).body.cards[0]).toMatchObject({
    id, sender: 'Web shop', summary: 'Which colour for q1?', resolutionNote: 'Yes\nFor the shop.',
  });
  expect(d.alerts).toEqual([]);
});

it('follows Undo, failed delivery and expiry across windows without repeating the failure alert', async () => {
  const d = await boot(list());
  const answer: FlowAnswer = { id: 'press', ask: 'q1', answer: 'Green', at: at(119), state: 'waiting' };
  const { id } = d.card();
  d.answers(answer);
  expect(waiting(d.snapshot().cards)).toEqual([]);
  expect((await d.call('POST', '/cards/' + id + '/status', { status: 'open' })).status).toBe(422);
  d.answers();
  expect(d.card().status).toBe('open');
  d.answers({ ...answer, state: 'sent', at: at(-1440) });
  expect(d.card().status).toBe('open');
  expect(d.alerts).toEqual([]);
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(d.card().askCreatedAt) });
  try {
    d.answers({ ...answer, state: 'back', why: 'The thread closed.' });
  } finally { vi.useRealTimers(); }
  await vi.waitFor(() => expect(d.alerts).toEqual([id]));
  d.sync.announce();
  await d.sync.syncNow();
  expect(d.alerts).toEqual([id]);
});

it('refuses actions from older pages, tidying and rules, even with two identical questions', async () => {
  const same = list(2);
  for (const a of same.products[0].asks) a.question = 'Which paint?';
  const d = await boot(same);
  const { id } = d.card();
  const post = async (path: string, body: object) => {
    const result = await d.call('POST', '/cards/' + path, body);
    expect([result.status, result.body.error], path).toEqual([422, 'Answer this question in Flow.']);
  };
  for (const action of ['reply', 'decide', 'take-default', 'close-questions', 'answer', 'approval', 'sign-in', 'priority', 'undo-move', 'check']) {
    await post(id + '/' + action, { message: 'Go ahead.' });
  }
  await post(id + '/status', { status: 'done' });
  await post('batch-status', { ids: [id], status: 'done' });
  await post('batch-restore', { entries: [{ id, status: 'done' }] });
  for (const ruleType of ['suppress', 'boost'] as const) d.store.addRule({
    ruleType, active: true, matchField: 'kind', matchValue: 'decision', priorityOverride: 'urgent', reason: 'Other decisions',
  });
  d.sync.reapplyRules();
  reconcileCards(d.store);
  await d.sync.syncNow();
  expect(waiting(d.snapshot().cards)).toHaveLength(2);
  expect(d.card()).toMatchObject({ id, status: 'open', priority: 'normal', appliedRuleIds: [], threadId: null });
});

function ordinary(d: Awaited<ReturnType<typeof boot>>) {
  return d.store.upsertCard({ ...d.card(), id: 'other', fingerprint: 'other', workspace: 'work', metadata: {} }).card.id;
}

it.each(['done', 'hidden'])('moves only the ordinary card to %s and restores it in a mixed batch', async status => {
  const d = await boot(list());
  const { id } = d.card();
  const other = ordinary(d);
  const move = await d.call('POST', '/cards/batch-status', { ids: [id, other], status });
  expect(move.body.updatedIds).toEqual([other]);
  expect(d.store.getCardById(other)?.status).toBe(status);
  expect(d.card().status).toBe('open');
  const restore = await d.call('POST', '/cards/batch-restore', { entries: [{ id, status }, { id: other, status: 'open' }] });
  expect(restore.body.restoredCount).toBe(1);
  expect(d.store.getCardById(other)?.status).toBe('open');
  expect(d.card().status).toBe('open');
});

it('allows Undo of a single postponement and leaves it alone in a mixed restore', async () => {
  const d = await boot(list());
  const { id } = d.card();
  const other = ordinary(d);
  await d.call('POST', '/cards/' + id + '/status', { status: 'snoozed', snoozedUntil: at(1500) });
  const entry = { id, status: 'open' };
  await d.call('POST', '/cards/batch-restore', { entries: [entry, { id: other, status: 'open' }] });
  expect(d.card().status).toBe('snoozed');
  await d.call('POST', '/cards/batch-restore', { entries: [entry] });
  expect(d.card().status).toBe('open');
});

it('keeps a manual close and an answer in Closed when 81 other questions leave', async () => {
  const d = await boot(list(82));
  const other = ordinary(d);
  const { id } = d.card();
  const gone = d.store.getCardByFingerprint('flow:q2')!.id;
  expect((await d.call('POST', '/cards/' + other + '/status', { status: 'done' })).status).toBe(200);
  d.answers({ id: 'press', ask: 'q1', answer: 'Green', at: at(119), state: 'sent' });
  await d.read(list(0));
  const closed = d.snapshot().cards.filter(c => c.status === 'done').map(c => c.id);
  expect(closed.sort()).toEqual([other, id].sort());
  expect((await d.call('GET', '/cards/closed?id=' + gone)).body.cards).toEqual([]);
});

it('holds the last list, closes after an unreadable start and returns quietly, even after a brief absence', async () => {
  const d = await boot(list());
  const { id } = d.card();
  await d.read({ version: 2 });
  await d.read(null);
  expect(d.card().status).toBe('open');
  await d.close();
  const again = await boot(undefined, d.db);
  expect(again.card().status).toBe('done');
  expect(again.snapshot().cards.some(c => c.id === id)).toBe(false);
  await again.read(list());
  expect(again.card()).toMatchObject({ id, status: 'open' });
  await again.read(list(0));
  expect(again.card().status).toBe('done');
  expect(again.snapshot().cards.some(c => c.id === id)).toBe(false);
  await again.read(list());
  await again.sync.syncNow();
  expect(again.card()).toMatchObject({ id, status: 'open' });
  expect(again.alerts).toEqual([]);
  await again.close();
  const off = await dusk(null, d.db);
  expect(off.sync.buildSnapshot().cards.some(c => c.id === id)).toBe(false);
  expect((await off.call('GET', '/cards/closed?id=' + id)).body.cards).toEqual([]);
});

it('keeps the new questions together until quiet hours end', async () => {
  const d = await boot(list(0), undefined, true);
  await d.read(list(2));
  await d.read(list(0));
  await d.read(list(2));
  await d.sync.syncNow();
  await later();
  expect(d.alerts).toEqual([]);
  await d.close();
  const again = await boot(list(2), d.db);
  await again.sync.syncNow();
  await vi.waitFor(() => expect(again.alerts).toHaveLength(1));
});

it('hides a missing question from Closed if its answer comes back after it left', async () => {
  const d = await boot({ ...list(), threads: { lead: 'shop' } });
  const { id } = d.card();
  const press = { id: 'press', ask: 'q1', answer: 'Green' };
  expect((await d.call('POST', '/flow/answers', press)).body).toEqual({ taken: true });
  expect(d.card().resolutionNote).toBe('Green');
  await d.read(list(0));
  await vi.waitFor(() => expect(d.snapshot().flow?.answers[0]).toMatchObject({
    ...press, state: 'back', why: expect.any(String),
  }), { timeout: 10_000, interval: 200 });
  expect(d.snapshot().cards.some(c => c.id === id)).toBe(false);
  expect((await d.call('GET', '/cards/closed?id=' + id)).body.cards).toEqual([]);
  expect(d.card().resolutionNote).not.toContain('Green');
  await d.sync.syncNow();
  expect(d.alerts).toEqual([]);
}, 15_000);

it('takes the answer out of Closed on Undo after the question has already left', async () => {
  const shop = { ...list(), threads: { lead: 'shop' } };
  const d = await boot(shop);
  const { id } = d.card();
  const press = { id: 'press', ask: 'q1', answer: 'Green', words: 'For the cart.' };
  expect((await d.call('POST', '/flow/answers', press)).body).toEqual({ taken: true });
  await d.read(list(0));
  expect(d.card()).toMatchObject({ status: 'done', resolutionNote: 'Green\nFor the cart.' });
  expect((await d.call('POST', '/flow/answers/undo', { id: press.id })).body).toEqual({ fate: 'undone' });
  expect(d.card()).toMatchObject({ status: 'done', resolutionNote: 'This question is no longer in Flow.' });
  expect(d.snapshot().cards.some(c => c.id === id)).toBe(false);
  expect((await d.call('GET', '/cards/closed?id=' + id)).body.cards).toEqual([]);
  await d.read(shop);
  expect(d.card()).toMatchObject({ id, status: 'open', resolutionNote: null });
  expect(d.snapshot().flow?.answers).toEqual([]);
  await d.sync.syncNow();
  expect(d.alerts).toEqual([]);
});

it('keeps an untold return through an unreadable start but never repeats a delivered alert', async () => {
  const d = await boot(list(), undefined, true);
  const { id } = d.card();
  const back: FlowAnswer = { id: 'press', ask: 'q1', answer: 'Green', at: at(119), state: 'back' };
  d.answers(back);
  await d.read(null);
  await d.close();
  expect(d.alerts).toEqual([]);
  const again = await boot(undefined, d.db);
  again.answers(back);
  await again.read(list());
  await again.sync.syncNow();
  await vi.waitFor(() => expect(again.alerts).toEqual([id]));
  await again.read(list(0));
  await again.read(list());
  await again.sync.syncNow();
  await later();
  expect(again.alerts).toEqual([id]);
});

it('keeps a delivered answer in Closed when its question reopens a day later and leaves', async () => {
  const d = await boot(list());
  const { id } = d.card();
  const delivered: FlowAnswer = { id: 'press', ask: 'q1', answer: 'Green', words: 'For checkout.', at: at(-1440), state: 'sent' };
  d.answers(delivered);
  expect(d.card().status).toBe('open');
  d.sync.flowAnswers = () => [];
  await d.read(list(0));
  expect(d.snapshot().cards.find(c => c.id === id)).toMatchObject({
    status: 'done', resolvedAt: delivered.at, resolutionNote: 'Green\nFor checkout.',
  });
});

it('adds no cards, heading or badge without a list', async () => {
  const d = await dusk(null);
  const snapshot = d.sync.buildSnapshot();
  expect(snapshot.flow).toBeUndefined();
  expect(waiting(snapshot.cards)).toEqual([]);
  expect(groupOpenCards(snapshot.cards).some(s => s.label === 'Flow')).toBe(false);
  expect(computeRailBadges(snapshot, 'all').inbox.count).toBe(0);
  expect(d.store.getMeta('flow_cards')).toBeNull();
});

it('keeps cards and pending alerts still until the first reading ends', async () => {
  const d = await boot(list(0), undefined, true);
  await d.read(list());
  const { id } = d.card();
  await d.close();
  const flowFile = d.db + '.json';
  const slow = Promise.withResolvers<FileHandle>();
  const again = await dusk(null, d.db, { flowFile }, undefined, { flowOpen: () => slow.promise });
  await again.app.ready();
  await again.sync.syncNow();
  await later();
  expect(again.sync.flow?.health).toBeUndefined();
  expect(again.store.getCardById(id)?.status).toBe('open');
  expect(again.alerts).toEqual([]);
  slow.resolve(await open(flowFile));
  await vi.waitFor(() => expect(again.sync.flow?.list).toBeDefined(), { timeout: 5000 });
  await again.sync.syncNow();
  await vi.waitFor(() => expect(again.alerts).toEqual([id]));
});

it('reopens a day after the answer without a file change or an alert', async () => {
  const d = await boot(list());
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    const at = new Date(Date.now() - 86_399_000).toISOString();
    d.answers({ id: 'press', ask: 'q1', answer: 'Green', state: 'sent', at });
    expect(d.card().status).toBe('done');
    await vi.advanceTimersByTimeAsync(1000);
    expect(d.card().status).toBe('open');
    expect(d.alerts).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('keeps questions quiet when alerts for decisions are off', async () => {
  const d = await boot(list(0));
  expect((await d.call('PATCH', '/alerts', { alerts: { humanBlockingAsks: false } })).status).toBe(200);
  await d.read(list(2));
  await d.sync.syncNow();
  await later();
  expect(d.alerts).toEqual([]);
  expect(waiting(d.snapshot().cards)).toHaveLength(2);
});

it('keeps the same place without another alert as a new question gets shorter', async () => {
  const d = await boot(list(0));
  const next = list(2);
  const q = next.products[0].asks[1];
  q.question = 'For the first version of the shop on the website, which colour?';
  await d.read(next);
  await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
  const { id, askCreatedAt } = d.card();
  for (let i = 0; i < 10; i++) {
    q.question = q.question.slice(q.question.indexOf(' ') + 1);
    await d.read(next);
    expect(d.card()).toMatchObject({ id, askCreatedAt, summary: q.question, metadata: { flowOrder: 0 } });
  }
  await d.sync.syncNow();
  expect(d.alerts).toHaveLength(1);
}, 20_000);

it('leaves open cards alone while the folder never opens, even after a warning', async () => {
  const d = await boot(list());
  const { id } = d.card();
  await d.close();
  const flowFile = d.db + '.json';
  const again = await dusk(null, d.db, { flowFile }, undefined, { flowOpen: () => new Promise(() => {}) });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await again.app.ready();
    await vi.advanceTimersByTimeAsync(2000);
    expect(again.sync.flow?.health?.state).toBe('degraded');
    expect(again.store.getCardById(id)?.status).toBe('open');
    expect(again.alerts).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('keeps a card open when the first file read never answers', async () => {
  const d = await boot(list());
  const { id } = d.card();
  await d.close();
  const flowFile = d.db + '.json';
  const handle = await open(flowFile);
  const began = Promise.withResolvers<void>();
  vi.spyOn(handle, 'read').mockImplementation(() => { began.resolve(); return new Promise(() => {}); });
  const again = await dusk(null, d.db, { flowFile }, undefined, { flowOpen: async () => handle });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await again.app.ready();
    await began.promise;
    await vi.advanceTimersByTimeAsync(10_001);
    expect(again.sync.flow?.health?.summary).toContain('not answering');
    expect(again.store.getCardById(id)?.status).toBe('open');
    expect(again.alerts).toEqual([]);
  } finally {
    vi.useRealTimers();
    await handle.close();
  }
});

it('closes on a press in another window and reopens on Undo', async () => {
  const d = await boot({ ...list(), threads: { lead: 'shop' } });
  const { id } = d.card();
  const answer = { id: 'press', ask: 'q1', answer: 'Green', words: 'For the cart.' };
  expect((await d.call('POST', '/flow/answers', answer)).body).toEqual({ taken: true });
  expect(d.card()).toMatchObject({ id, status: 'done', resolutionNote: 'Green\nFor the cart.' });
  expect((await d.call('POST', '/cards/' + id + '/status', { status: 'open' })).status).toBe(422);
  expect((await d.call('POST', '/flow/answers/undo', { id: answer.id })).body).toEqual({ fate: 'undone' });
  expect(d.card()).toMatchObject({ id, status: 'open', resolutionNote: null });
  expect(d.alerts).toEqual([]);
});

it('retries the same reading together if writing the second question fails', async () => {
  const d = await boot(list(0));
  d.store.db.exec(`CREATE TEMP TRIGGER interrupt_flow BEFORE INSERT ON cards WHEN NEW.fingerprint = 'flow:q2'
    BEGIN SELECT RAISE(ABORT, 'busy'); END`);
  await d.read(list(2));
  expect(waiting(d.snapshot().cards)).toHaveLength(0);
  expect(d.alerts).toEqual([]);
  d.store.db.exec('DROP TRIGGER interrupt_flow');
  d.sync.announce();
  expect(waiting(d.snapshot().cards)).toHaveLength(2);
  await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
});

it('says on the card where its question belongs, what it is about in short and since when, for a row that has no list', async () => {
  const since = at(30);
  const d = await boot({ ...list(0),
    products: [{ id: 'shop', name: 'Web shop', asks: [ask('whole')], parts: [{ id: 'cart', name: 'Checkout', asks: [ask('part', '2027-03-01')] }] }],
    points: [{ ...point, part: 'cart', ask: ask('q1', since) }], groups: [{ id: 'small', name: 'Small repair' }],
    changes: [{ id: 'bill', title: 'Address on bill', group: 'small', ask: ask('change') }] });
  const on = (id: string) => {
    const { flowPlace, flowTitle, flowSince } = d.store.getCardByFingerprint('flow:' + id)!.metadata;
    return [flowPlace, flowTitle, flowSince];
  };
  expect(on('q1')).toEqual(['Web shop, Checkout', 'Shopping cart', since]);
  expect(on('part')).toEqual(['Web shop, Checkout', 'Which colour for part?', '2027-03-01']);
  expect(on('whole').slice(1)).toEqual(['Which colour for whole?', undefined]);
  expect(on('whole')[0]).toBe('Web shop');
  expect(on('change')).toEqual(['Small repair', 'Address on bill', undefined]);
});

it('says in an alert what the list says, letter by letter, and never half of an emoji', async () => {
  const d = await boot(list(1));
  await vi.waitFor(() => expect(waiting(d.snapshot().cards)).toHaveLength(1));
  const sent = vi.mocked(webpush.sendNotification);
  sent.mockClear();
  const odd = 'Put a <br> and `two` [three';
  const long = 'a'.repeat(178) + '\u{1f389} and more';
  await d.read({ ...list(1), points: [{ ...point, title: odd, ask: { ...ask('odd'), question: long } }] });
  await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  const { title, body } = JSON.parse(String(sent.mock.calls[0][1]));
  expect([title, body]).toEqual([odd, 'a'.repeat(178) + '…']);
});
