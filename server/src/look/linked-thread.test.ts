import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ThreadPart } from '../t3-host/types.js';
import { linkedThread, LinkedThreads } from './linked-thread.js';
import { Looker, type LookCard } from './looker.js';
import { LookResults } from './results.js';
import { threadPlace } from './thread.js';

const close: (() => void)[] = [];
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }); });
afterEach(() => { for (const stop of close.splice(0).reverse()) stop(); vi.useRealTimers(); });

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const need = { ask: 'Send Kim the timetable', quote: 'Send Kim the timetable', what: 'message' as const, to: 'Kim', isOutbound: true };
const wanted = (threadId: string, askMessageId = 'ask') => ({
  card: { threadId, askMessageId, body: need.ask, workspace: 'shop', askCreatedAt: new Date().toISOString() } as LookCard,
  need, stillWanted: () => true,
});
type Entry = ThreadPart['entries'][number];
const message = (ordinal: number, text = 'Work continues.'): Entry => ({
  ordinal, threadId: 'shop', type: 'assistant_message', messageId: String(ordinal), text, updatedAt: new Date(ordinal * 1_000).toISOString(),
});

/** One link. A page of a hundred messages takes a tenth of a second, including on a failed request. */
function rig(count = 26_000) {
  const cache = new LinkedThreads();
  const link = {};
  const db = new DatabaseSync(':memory:');
  close.push(() => db.close());
  const results = new LookResults(db);
  const calls: { thread: string; before: number; start: number; end: number }[] = [];
  const plans: string[] = [];
  const done: string[] = [];
  const state = { count, ms: 100, news: undefined as number | undefined, unlisted: false, online: true, allowed: true, fail: (_before: number) => false, entry: message };
  const source = (name: string) => linkedThread({
    shared: { cache, name, link }, marked: (lines) => lines,
    newest: async () => {
      if (!state.unlisted) throw new Error('Unexpected read');
      const start = performance.now();
      calls.push({ thread: name, before: -1, start, end: start + state.ms });
      await new Promise((resolve) => setTimeout(resolve, state.ms));
      return {} as never;
    },
    news: () => state.news,
    online: () => state.online,
    allowed: async () => {
      if (!state.allowed) throw new Error('Thread unavailable.');
      if (state.unlisted) return 'unlisted';
    },
    async part(cursor) {
      const before = cursor === null ? state.count : Number(cursor);
      const start = performance.now();
      calls.push({ thread: name, before, start, end: start + state.ms });
      await new Promise((resolve) => setTimeout(resolve, state.ms));
      if (state.fail(before)) throw new Error('History unavailable.');
      const from = Math.max(0, before - 100);
      const entries = Array.from({ length: before - from }, (_, i) => state.entry(i + from));
      return { entries, cursor: from ? String(from) : null };
    },
  });
  const tools: ReturnType<typeof threadPlace>[] = [];
  const looker = new Looker({ getMeta: () => null, setMeta: () => {} }, results, {
    thread: ({ threadId }) => threadPlace(source(threadId)), connected: () => tools, isAgreed: () => true,
    ask: async (prompt) => {
      plans.push(prompt);
      return { data: { look: [], found: [], finished: false, state: 'not there' }, by: 'test' };
    },
  }, ({ askMessageId }) => done.push(askMessageId));
  close.push(() => looker.close());

  function check(requests: number, busiest: number) {
    expect(calls).toHaveLength(requests);
    let peak = 0;
    for (const [i, call] of calls.entries()) {
      if (i) expect(call.start).toBeGreaterThanOrEqual(calls[i - 1].end + Math.min(5_000, 9 * state.ms));
      // The fullest rolling minute ends at the end of a request.
      const inMinute = calls.slice(0, i + 1).reduce((ms, { start, end }) => ms + Math.max(0, end - Math.max(start, call.end - 60_000)), 0);
      peak = Math.max(peak, inMinute);
    }
    expect(peak).toBe(busiest);
    expect(peak).toBeLessThanOrEqual(6_000);
  }
  return { state, tools, calls, done, plans, check, looker, results, db, source };
}

it('reads 26,000 messages once, asks no plan partway through and shares them across ten looks', async () => {
  const { state, plans, looker, done, check } = rig();
  state.entry = (n) => message(n, n === 0 ? 'Kim has the original timetable.' : undefined);
  looker.want([wanted('shop')]);
  await wait(180_000);
  expect(plans).toEqual([]);
  await wait(90_000);
  expect(done).toEqual(['ask']);
  expect(plans[0]).toContain('original timetable');
  check(260, 6_000);
  for (let n = 1; n < 10; n++) {
    looker.want([wanted('shop', String(n))]);
    await wait(2_000);
    expect(done).toHaveLength(n + 1);
  }
  check(269, 6_000);
});

it('gives another thread a turn and keeps one pace for both', async () => {
  const { looker, done, check, calls } = rig();
  looker.want([wanted('shop'), wanted('office', 'other')]);
  await wait(550_000);
  expect(done.sort()).toEqual(['ask', 'other']);
  expect(new Set(calls.slice(0, 10).map(({ thread }) => thread)).size).toBe(2);
  check(520, 6_000);
});

it('finishes while the agent writes and then reads back only to the first known part', async () => {
  const { state, plans, looker, done, check } = rig();
  looker.want([wanted('shop')]);
  await wait(120_000);
  state.count += 150;
  state.entry = (n) => message(n, n === 26_010 ? 'Kim has the revised timetable.' : undefined);
  await wait(150_000);
  expect(done).toHaveLength(1);
  expect(plans.join('')).not.toContain('revised timetable');
  looker.want([wanted('shop', 'later')]);
  await wait(3_000);
  expect(done).toHaveLength(2);
  expect(plans.join('')).toContain('revised timetable');
  check(262, 6_000);
});

it('resumes at the failed part, even after the long retry delays', async () => {
  const { state, calls, looker, plans, done, check } = rig();
  let failures = 3;
  state.fail = (before) => before === 13_000 && failures-- > 0;
  looker.want([wanted('shop')]);
  await wait(48 * 60_000);
  expect(done).toEqual(['ask']);
  expect(plans.length).toBeGreaterThan(0);
  expect(calls.slice(130, 135).map(({ before }) => before)).toEqual([13_000, 13_000, 13_000, 13_000, 12_900]);
  check(263, 6_000);
});

it('never asks T3 for a missing message or a step, and drops a message that was taken back', async () => {
  const { state, plans, looker, done, check } = rig();
  state.entry = (n) => message(n, n === 25_990 ? 'Kim has the old timetable.' : undefined);
  looker.want([wanted('shop')]);
  await wait(270_000);
  expect(plans[0]).toContain('old timetable');
  plans.length = 0;
  state.entry = (n) => n === 25_990 ? { ...message(n), status: 'rolled_back' } : n === 25_991 ? { ...message(n, 'Kim'), type: 'command' } : message(n);
  looker.want([wanted('shop', 'later')]);
  await wait(2_000);
  expect(plans.join('')).not.toContain('old timetable');
  expect(done).toHaveLength(2);
  check(261, 6_000);
});

it('does not give the plan a thread that left the list during a read', async () => {
  const { state, plans, looker, done, check, results } = rig();
  looker.want([wanted('shop')]);
  await wait(60_000);
  state.allowed = false;
  await wait(2 * 3_600_000);
  expect(plans).toEqual([]);
  expect(done).toEqual(['ask']);
  expect(results.of('shop', 'ask', need)?.end).toMatchObject({ unread: ['This conversation'] });
  check(60, 6_000);
});

it('finishes after the link goes away and comes back', async () => {
  const { state, looker, plans, done, check } = rig();
  looker.want([wanted('shop')]);
  await wait(60_000);
  state.online = false;
  await wait(50 * 60_000);
  expect(plans).toEqual([]);
  expect(done).toEqual([]);
  state.online = true;
  await wait(300_000);
  expect(done).toEqual(['ask']);
  check(260, 6_000);
});

it('ends after four failures and waits for news that can help or a restart', async () => {
  const { state, looker, plans, done, check, results, db, tools, source } = rig();
  state.fail = () => true;
  const one = wanted('shop');
  looker.want([one]);
  await wait(3 * 3_600_000);
  expect(plans).toEqual([]);
  expect(done).toEqual(['ask']);
  check(4, 100);
  const at = new Date().toISOString();
  looker.heard(one.card, [{ id: 'later', text: 'The door is open.', at }]);
  expect(looker.isOld(one.card, need)).toBe(false);
  expect(new LookResults(db).of('shop', 'ask', need)?.isOld).toBe(true);
  tools.push({ ...threadPlace(source('shop')), id: 'notes' });
  expect(looker.isOld(one.card, need)).toBe(true);
  tools.pop();
  looker.heard(one.card, [{ id: 'news', text: 'Kim needs it tomorrow.', at }]);
  expect(looker.isOld(one.card, need)).toBe(true);
});

it('finishes ten large conversations without evicting another unfinished read', async () => {
  const { looker, done, check } = rig();
  looker.want(Array.from({ length: 10 }, (_, i) => wanted('shop' + i, 'ask' + i)));
  await wait(2_900_000);
  expect(done).toHaveLength(10);
  check(2_600, 6_000);
}, 30_000);

it('allows for a part that takes several seconds even after the five second pause', async () => {
  const { looker, done, state, check } = rig(300);
  state.ms = 4_000;
  looker.want([wanted('shop')]);
  await wait(140_000);
  expect(done).toEqual(['ask']);
  check(3, 4_000);
});

it('reports the missing start, keeps the newest messages and hides a short reply at the cut', async () => {
  const { looker, done, state, plans, results, check } = rig(32_100);
  state.entry = (n) => {
    if (n === 99) return message(n, 'Which password should Kim use?');
    if (n === 100) return { ...message(n, 'Kim uses orange striped socks.'), type: 'user_message', createdBy: 'user', startedAt: new Date(n * 1_000).toISOString() };
    return message(n, n === 32_099 ? 'Kim needs the newest timetable.' : undefined);
  };
  looker.want([wanted('shop')]);
  await wait(350_000);
  expect(done).toEqual(['ask']);
  expect(plans.join('')).toContain('newest timetable');
  expect(plans.join('')).not.toContain('striped socks');
  expect(results.of('shop', 'ask', need)?.end).toMatchObject({ incomplete: [{ entry: 'this conversation', what: 'the older messages' }] });
  check(320, 6_000);
});

it('counts only consecutive failures, even when the same look loses four parts', async () => {
  const { looker, done, plans, state, check } = rig(500);
  const missing = new Set([500, 400, 300, 200]);
  state.fail = (before) => missing.delete(before);
  looker.want([wanted('shop')]);
  await wait(9 * 60_000);
  expect(done).toEqual(['ask']);
  expect(plans.length).toBeGreaterThan(0);
  check(9, 200);
});

it('paces the permission check for an unlisted thread and honours a later exclusion at once', async () => {
  const { looker, state, calls, done, plans, source, check } = rig(300);
  state.unlisted = true;
  looker.want([wanted('shop')]);
  await wait(5_000);
  expect(done).toEqual(['ask']);
  expect(calls.map(({ before }) => before)).toEqual([-1, 300, 200, 100]);
  expect(plans.length).toBeGreaterThan(0);
  state.allowed = false;
  await expect(source('shop').read(['1'], new AbortController().signal)).rejects.toThrow('Thread unavailable');
  check(4, 400);
});

it('checks the newest part after a change during a long read, even if the agent keeps writing', async () => {
  const { looker, state, done, plans, check } = rig(500);
  state.news = 1;
  state.entry = (n) => message(n, n === 490 ? 'Kim has the old timetable.' : undefined);
  looker.want([wanted('shop')]);
  await wait(3_000);
  state.news++;
  state.entry = (n) => message(n, n === 490 ? 'Kim has the corrected timetable.' : undefined);
  await wait(2_100);
  state.news++;
  await wait(2_000);
  expect(done).toEqual(['ask']);
  expect(plans[0]).toContain('corrected timetable');
  expect(plans.join('')).not.toContain('old timetable');
  check(6, 600);
});

it('keeps a quiet conversation for an hour, then reads it afresh', async () => {
  const { looker, done, check } = rig(300);
  looker.want([wanted('shop')]);
  await wait(45 * 60_000);
  looker.want([wanted('shop', 'second')]);
  await wait(61 * 60_000);
  looker.want([wanted('shop', 'third')]);
  await wait(5_000);
  expect(done).toEqual(['ask', 'second', 'third']);
  check(7, 300);
});
