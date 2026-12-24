import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InboxCard } from '../types.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make } from './fakes/services.js';

// Longer than a line of the list.
const TITLE = 'Fix the flaky export test in the nightly billing run, and say whether old invoices need it too';
const MONDAY = '2999-01-07T09:00:00.000Z';

let bench: AccountsBench;
beforeEach(async () => {
  bench = await accountsBench();
});
afterEach(async () => {
  await bench.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ask = (threadId: string) => bench.store.upsertCard({
  fingerprint: threadId, kind: 'decision', workspace: 'work', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
  title: TITLE, summary: 'Which way?', body: 'Which way?', recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
  items: [], threadId, threadTitle: 'Nightly billing', threadLink: null, sourceRef: `t3:${threadId}`, sender: null, channel: 'T3 Thread',
  buriedTurns: 0, askCreatedAt: new Date().toISOString(), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  askMessageId: `${threadId}-ask`, metadata: {},
} satisfies Parameters<typeof bench.store.upsertCard>[0]).card;
const post = async (url: string, payload: object) => {
  const res = await bench.app.inject({ method: 'POST', url, payload });
  expect(res.body).toContain('"ok":true');
  return res.json();
};
const press = (card: InboxCard, payload: object) => post(`/api/cards/${card.id}/status`, payload);
/** What the page shows of the newest entry. */
const told = () => {
  const [{ summary, detail }] = bench.store.listRecentAudit(1);
  return [summary, detail];
};

it('begins with what the person pressed, keeps the whole title, and shows no name of the code', async () => {
  const [card, other] = [ask('thread-1'), ask('thread-2')];
  await press(card, { status: 'done', note: 'marked_done_in_inbox' });
  expect(told()).toEqual([`Done: ${TITLE}`, null]);
  await press(card, { status: 'open' });
  expect(told()).toEqual([`Reopened: ${TITLE}`, null]);
  await press(card, { status: 'snoozed', snoozedUntil: MONDAY });
  expect(told()).toEqual([`Snoozed: ${TITLE}`, MONDAY]);
  await press(card, { status: 'hidden', note: 'hidden_by_operator' });
  expect(told()).toEqual([`Hidden: ${TITLE}`, null]);
  await press(other, { status: 'hidden', note: 'A weekly report' });
  expect(told()).toEqual([`Hidden: ${TITLE}`, 'A weekly report']);
});

it('tells of a rule by the thread, the sender or the words that it goes by, and of the same one only once', async () => {
  const hide = (rule: object) => post('/api/rules', { ruleType: 'suppress', ...rule });
  await hide({ matchField: 'thread_id', matchValue: 'thread-1', matchName: 'Nightly billing', workspace: 'work' });
  expect(told()).toEqual(['Always hide: Nightly billing', 'Cards like it are hidden from now on. The rule is in Settings.']);
  await hide({ matchField: 'sender', matchValue: 'Dana Reyes', matchName: 'Dana Reyes' });
  expect(told()[0]).toBe('Always hide: Dana Reyes');
  for (let twice = 0; twice < 2; twice++) await hide({ matchField: 'keyword', matchValue: 'billing' });
  expect(told()[0]).toBe('Always hide: “billing”');
  expect(bench.store.listRecentAudit()).toHaveLength(3);
});

it('leaves out a rule of a hidden context, also when the rule is deleted', async () => {
  const { rule } = await post('/api/rules', { ruleType: 'suppress', matchField: 'sender', matchValue: 'Dana Reyes', matchName: 'Dana Reyes', workspace: 'work' });
  await post('/api/rules', { ruleType: 'suppress', matchField: 'keyword', matchValue: 'digest' });
  const shown = () => bench.store.listRecentAudit(30, ['work']).map((entry) => entry.summary);
  expect(shown()).toEqual(['Always hide: “digest”']);
  bench.store.deleteRule(rule.id);
  expect(shown()).toEqual(['Always hide: “digest”']);
});

it('says how many cards a press on several moved, and what taking it back left out', async () => {
  const cards = [ask('thread-1'), ask('thread-2')];
  const ids = cards.map((card) => card.id);
  await post('/api/cards/batch-status', { ids, status: 'snoozed', snoozedUntil: MONDAY, note: 'batch_snoozed_in_inbox' });
  expect(told()).toEqual(['Snoozed: 2 cards', MONDAY]);
  const { previousStates } = await post('/api/cards/batch-status', { ids, status: 'done', note: 'batch_done_in_inbox' });
  expect(told()).toEqual(['Done: 2 cards', null]);
  await press(cards[0], { status: 'open' });
  await post('/api/cards/batch-restore', { entries: previousStates.map((state: object) => ({ ...state, expectedStatus: 'done' })) });
  expect(told()).toEqual(['Put 1 card back where it was', '1 had changed since and stayed as it was']);
});

it('says where a card went when a press on it was taken back, and leads to that card', async () => {
  const card = ask('thread-1');
  const takeBack = async (status: InboxCard['status']) => {
    const { previousStates } = await post('/api/cards/batch-status', { ids: [card.id], status });
    await post('/api/cards/batch-restore', { entries: previousStates });
    return told();
  };
  expect(await takeBack('done')).toEqual([`Back in Open: ${TITLE}`, null]);
  await press(card, { status: 'hidden' });
  expect(await takeBack('open')).toEqual([`Back in Closed: ${TITLE}`, null]);
  // An entry whose name begins with `batch` is about several cards, and the page opens none for it.
  expect(bench.store.listRecentAudit(1)[0]).toMatchObject({ action: 'card_undo', targetId: card.id });
});

it('says which priority a card has now, and whether that is remembered', async () => {
  const card = ask('thread-1');
  await post(`/api/cards/${card.id}/priority`, { priority: 'high', remember: false });
  expect(told()).toEqual([`Priority set to high: ${TITLE}`, null]);
  await post(`/api/cards/${card.id}/priority`, { priority: 'low', remember: true });
  expect(told()).toEqual([`Priority set to low: ${TITLE}`, 'Remembered for future asks from this source.']);
});

it('names an issue that was moved to another day or closed', async () => {
  bench.services.linear.mine.push(make.linearIssue(1));
  await bench.connect('linear');
  expect(await bench.until(() => bench.store.listTrackerItems().length === 1)).toBe(true);
  const [{ id, issueKey, title }] = bench.store.listTrackerItems();
  await post(`/api/trackers/${encodeURIComponent(id)}/mutate`, { dueDate: '2999-01-07' });
  expect(told()).toEqual([`Due 7 Jan: ${issueKey} ${title}`, null]);
  await post(`/api/trackers/${encodeURIComponent(id)}/mutate`, { close: true });
  expect(told()).toEqual([`Closed: ${issueKey} ${title}`, null]);
  // Nothing was asked for, so no entry may say that the issue was closed.
  const refused = await bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent(id)}/mutate`, payload: { close: false } });
  expect(refused.statusCode).toBe(400);
});

it('puts what an earlier version stored into the same words', () => {
  const stored: [action: string, summary: string, detail: string | null, shown: [string, string | null]][] = [
    ['card_done', 'Marked "Choose the header "photo"" as done', 'marked_done_in_inbox', ['Done: Choose the header "photo"', null]],
    ['card_open', 'Marked "Choose the header" as open', null, ['Reopened: Choose the header', null]],
    ['card_hidden', 'Marked "Choose the header" as hidden', 'hidden_by_operator', ['Hidden: Choose the header', null]],
    ['card_snoozed', 'Marked "Choose the header" as snoozed', MONDAY, ['Snoozed: Choose the header', MONDAY]],
    ['batch_card_done', 'Updated 3 cards to done', 'batch_done_in_inbox', ['Done: 3 cards', null]],
    ['batch_card_undo', 'Put "Choose the header" back in Closed', null, ['Back in Closed: Choose the header', null]],
    ['batch_card_undo', 'Put 2 cards back where they were', null, ['Put 2 cards back where they were', null]],
    // What a person wrote stays as it is, also when it looks like a name.
    ['t3_reply', 'Replied to Nightly billing', 'use_main', ['Replied to Nightly billing', 'use_main']],
    ['card_hidden', 'Marked "Choose the header" as hidden', 'flaky_export_test', ['Hidden: Choose the header', 'flaky_export_test']],
  ];
  for (const [action, summary, detail, shown] of stored) {
    bench.store.recordAudit({ action, targetType: 'card', targetId: 'card-1', summary, detail });
    expect(told()).toEqual(shown);
  }
  // The page opens the card of an entry only when its name does not begin with `batch`.
  expect(bench.store.listRecentAudit(20).filter(({ action }) => action === 'card_undo')).toHaveLength(1);
});
