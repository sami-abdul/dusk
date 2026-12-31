import { unlinkSync, writeFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { computeRailBadges } from '@dusk/shared/badges';
import { takesRequest } from '@dusk/shared/card-requests';
import { inGroup } from '@dusk/shared/groups';
import { dashboardSnapshotSchema } from '@dusk/shared/schemas';
import { groupOpenCards, sortOpenCards } from '@dusk/shared/sorting';
import type { FlowAnswer, InboxCard } from '@dusk/shared/types';
import { FlowFile } from '../adapters/flow.js';
import { cardsForView } from '../contexts/service.js';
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
  await d.app.ready();
  await vi.waitFor(() => expect(d.sync.flow?.health).toBeDefined(), { timeout: 5000 });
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
  expect((await d.call('POST', '/cards/' + id + '/status', { status: 'open' })).status).toBe(409);
  d.answers();
  expect(d.card().status).toBe('open');
  d.answers({ ...answer, state: 'sent', at: at(-1440) });
  expect(d.card().status).toBe('open');
  expect(d.alerts).toEqual([]);
  d.answers({ ...answer, state: 'back', why: 'The thread closed.' });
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
    expect([result.status, result.body.error], path).toEqual([409, 'Answer this question in Flow.']);
  };
  for (const action of ['reply', 'decide', 'take-default', 'close-questions', 'answer', 'approval', 'sign-in', 'priority', 'undo-move', 'check']) {
    await post(id + '/' + action, { message: 'Go ahead.' });
  }
  await post(id + '/status', { status: 'done' });
  await post('batch-status', { ids: [id, 'other'], status: 'done' });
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

it('holds the last list, closes after an unreadable start and returns quietly, even after a brief absence', async () => {
  const d = await boot(list());
  const { id } = d.card();
  await d.read({ version: 2 });
  await d.read(null);
  expect(d.card().status).toBe('open');
  await d.close();
  const again = await boot(undefined, d.db);
  expect(again.card().status).toBe('done');
  await again.read(list());
  expect(again.card()).toMatchObject({ id, status: 'open' });
  await again.read(list(0));
  expect(again.card().status).toBe('done');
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
  await d.sync.syncNow();
  await later();
  expect(d.alerts).toEqual([]);
  await d.close();
  const again = await boot(list(2), d.db);
  await again.sync.syncNow();
  await vi.waitFor(() => expect(again.alerts).toHaveLength(1));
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
  vi.spyOn(FlowFile.prototype, 'start').mockResolvedValueOnce();
  const again = await dusk(null, d.db, { flowFile: d.db + '.json' });
  await again.app.ready();
  await again.sync.syncNow();
  await later();
  expect(again.sync.flow?.health).toBeUndefined();
  expect(again.store.getCardById(id)?.status).toBe('open');
  expect(again.alerts).toEqual([]);
  await again.sync.flow!.start(false);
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
  vi.spyOn(FlowFile.prototype, 'start').mockResolvedValueOnce();
  const again = await dusk(null, d.db, { flowFile: d.db + '.json' });
  await again.app.ready();
  const held = new FlowFile(d.db + '.json', () => again.sync.announce(), () => new Promise(() => {}));
  again.sync.flow = held;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const reading = held.start(false);
    await vi.advanceTimersByTimeAsync(2000);
    await reading;
    expect(held.health?.state).toBe('degraded');
    expect(again.store.getCardById(id)?.status).toBe('open');
    expect(again.alerts).toEqual([]);
  } finally {
    vi.useRealTimers();
    held.close();
  }
});
