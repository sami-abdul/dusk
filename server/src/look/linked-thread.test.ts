import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ThreadPart } from '../t3-host/types.js';
import { linkedThread, LinkedThreads } from './linked-thread.js';
import { Looker, type LookCard } from './looker.js';
import type { LookEnd } from './look.js';
import { LookResults } from './results.js';
import { readThread, threadPlace } from './thread.js';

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
  const link = {}, otherLink = {};
  const db = new DatabaseSync(':memory:');
  close.push(() => db.close());
  const results = new LookResults(db);
  const calls: { thread: string; before: number; start: number; end: number }[] = [];
  const plans: string[] = [];
  const done: string[] = [];
  const state = { count, ms: 100, pick: false, full: false, local: false, counter: undefined as number | undefined, unlisted: false, online: true, allowed: true, fail: (_before: number) => false, entry: message };
  const source = (name: string) => linkedThread({
    shared: { cache, name, link: name === 'other' ? otherLink : link }, marked: (lines) => lines,
    newest: async () => {
      if (!state.unlisted) throw new Error('Unexpected read');
      const start = performance.now();
      calls.push({ thread: name, before: -1, start, end: start + state.ms });
      await new Promise((resolve) => setTimeout(resolve, state.ms));
      return {} as never;
    },
    counter: () => state.counter,
    online: () => state.online,
    allowed: async () => {
      if (!state.allowed) throw new Error('Thread unavailable.');
      if (state.unlisted) return 'unlisted';
    },
    async part(cursor, timeout) {
      const before = cursor === null ? (name === 'small' || name === 'other' ? 100 : state.count) : Number(cursor);
      const ms = name === 'small' ? 1_500 : name === 'other' ? 100 : state.ms;
      if (timeout !== 20_000) throw new Error('The read did not get twenty seconds.');
      const start = performance.now();
      calls.push({ thread: name, before, start, end: start + ms });
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (state.fail(before)) throw new Error('History unavailable.');
      const from = Math.max(0, before - 100);
      const entries = Array.from({ length: before - from }, (_, i) => state.entry(i + from));
      return { entries, cursor: from ? String(from) : null };
    },
  });
  const looker = new Looker({ getMeta: () => null, setMeta: () => {} }, results, {
    thread: ({ threadId }) => threadPlace(state.local ? readThread([]) : source(threadId)), connected: () => [], isAgreed: () => true,
    ask: async (prompt) => {
      plans.push(prompt);
      if (state.full) return { none: 'no-room', why: 'Busy.' };
      const line = Number(/(\d+)\| Hi Kim, here is the timetable/.exec(prompt)?.[1]);
      if (state.pick && line) return { data: { look: [], found: [{ first: line, last: line }], finished: true, state: 'found' }, by: 'test' };
      return { data: { look: [], found: [], finished: false, state: 'not there' }, by: 'test' };
    },
  }, ({ askMessageId }) => done.push(askMessageId));
  close.push(() => looker.close());

  function check(requests: number, busiest?: number) {
    expect(calls).toHaveLength(requests);
    let peak = 0;
    for (const [i, call] of calls.entries()) {
      if (i) {
        const previous = calls[i - 1];
        expect(call.start).toBeGreaterThanOrEqual(previous.end + 9 * (previous.end - previous.start));
      }
      // The fullest rolling minute ends at the end of a request.
      const inMinute = calls.slice(0, i + 1).reduce((ms, { start, end }) => ms + Math.max(0, end - Math.max(start, call.end - 60_000)), 0);
      peak = Math.max(peak, inMinute);
    }
    if (busiest !== undefined) expect(peak).toBe(busiest);
  }
  return { state, calls, done, plans, check, looker, results, source };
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
  expect(done).toEqual([]);
  expect(results.of('shop', 'ask', need)).toBeUndefined();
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

it('keeps the found text and retries only the failed part over five hours', async () => {
  const { state, looker, calls, plans, done, results, check } = rig(300);
  const one = wanted('shop');
  const end: LookEnd = { is: 'found', finished: true, pieces: [
    { what: 'message', messageId: '1', text: 'Kim, please come on Monday.', by: 'agent', at: null, who: null, from: null },
  ] };
  results.put({ threadId: 'shop', askMessageId: 'ask', at: new Date(Date.now() - 1_000).toISOString(), need, places: ['thread'], isOld: false, end });
  looker.heard(one.card, [{ id: 'news', text: 'Kim needs it tomorrow.', at: new Date().toISOString() }]);
  expect(looker.isOld(one.card, need)).toBe(true);
  state.fail = (before) => before === 200;
  looker.want([one]);
  await wait(5 * 3_600_000);
  expect(done).toEqual([]);
  expect(plans).toEqual([]);
  expect(results.of('shop', 'ask', need)?.end).toEqual(end);
  // One successful part. Then the failed one at 0, 2, 12, 42, 102, 162, 222 and 282 minutes.
  expect(calls.map(({ before }) => before)).toEqual([300, ...Array(8).fill(200)]);
  check(9, 200);
  state.fail = () => false;
  await wait(3_600_000);
  expect(done).toEqual(['ask']);
  check(11, 200);
});

it.each([false, true])('resumes when a plan has no room for six hours, local reader: %s', async (local) => {
  const { state, looker, done, plans, results, check } = rig(300);
  state.local = local;
  state.full = true;
  looker.want([wanted('shop')]);
  await wait(6 * 3_600_000);
  expect(done).toEqual([]);
  expect(plans).toHaveLength(9);
  expect(results.of('shop', 'ask', need)).toBeUndefined();
  state.full = false;
  await wait(3_600_000);
  expect(done).toEqual(['ask']);
  check(local ? 0 : 12, local ? 0 : 300);
});

it('allows a 1.5 second read beside ten large conversations without evicting unfinished reads', async () => {
  const { looker, done, check, calls } = rig();
  const large = Array.from({ length: 10 }, (_, i) => wanted('shop' + i, 'ask' + i));
  looker.want([large[0], wanted('small', 'short'), ...large.slice(1)]);
  await wait(2_900_000);
  expect(done[0]).toBe('short');
  expect(done).toHaveLength(11);
  expect(calls.filter(({ thread }) => thread === 'small')).toHaveLength(1);
  check(2_601);
}, 30_000);

it('gives a twelve second part time to finish and waits 108 seconds before the next', async () => {
  const { looker, done, state, check, calls } = rig(200);
  state.ms = 12_000;
  looker.want([wanted('shop')]);
  await wait(119_999);
  expect(calls).toHaveLength(1);
  await wait(15_000);
  expect(done).toEqual(['ask']);
  check(2, 12_000);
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
  state.allowed = true;
  looker.want([wanted('shop', 'again')]);
  await wait(5_000);
  // After an exclusion there is no old copy to meet at the first part.
  check(8, 800);
});

it('checks the newest part after a change during a long read, even if the agent keeps writing', async () => {
  const { looker, state, done, plans, check } = rig(500);
  state.counter = 1;
  state.entry = (n) => message(n, n === 490 ? 'Kim has the old timetable.' : undefined);
  looker.want([wanted('shop')]);
  await wait(3_000);
  state.counter++;
  state.entry = (n) => message(n, n === 490 ? 'Kim has the corrected timetable.' : undefined);
  await wait(2_100);
  state.counter++;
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

it('keeps one copy throughout a run, even when another look replaces it, and checks access each time', async () => {
  const { state, source, check } = rig(100);
  const signal = new AbortController().signal;
  const first = source('shop');
  const starting = first.prepare!(signal);
  await wait(1_500);
  const release = await starting;
  state.entry = (n) => message(n, 'The new words.');
  const other = source('shop').read(['2'], signal);
  await wait(1_500);
  expect((await other)[0].text).toBe('The new words.');
  expect((await first.read(['2'], signal))[0].text).toBe('Work continues.');
  state.allowed = false;
  await expect(first.read(['2'], signal)).rejects.toThrow('Thread unavailable.');
  release(false);
  check(2, 200);
});

it.each(['rewound', 'replaced', 'unchanged'])('reopens the current words after a plan had no room and the text was %s', async (change) => {
  const { state, looker, done, results, calls } = rig(2);
  const text = 'Hi Kim, here is the timetable for Monday.';
  state.entry = (n) => message(n, n === 1 ? text : undefined);
  state.pick = state.full = true;
  looker.want([wanted('shop')]);
  await wait(5 * 3_600_000);
  expect(done).toEqual([]);
  if (change === 'rewound') state.count = 1;
  if (change === 'replaced') state.entry = (n) => message(n, 'The office has closed.');
  state.full = false;
  await wait(3_600_000);
  expect(done).toEqual(['ask']);
  const end = results.of('shop', 'ask', need)?.end;
  if (change === 'unchanged') expect(end).toMatchObject({ is: 'found', pieces: [{ text }] });
  else expect(end?.is).not.toBe('found');
  expect(calls).toHaveLength(9);
});

it('lets another computer answer while two slow conversations share the first link', async () => {
  const { state, looker, done, calls } = rig(500);
  state.ms = 12_000;
  looker.want([wanted('shop'), wanted('office', 'second'), wanted('other', 'third')]);
  await wait(1_000);
  expect(done).toEqual(['third']);
  expect(calls.map(({ thread }) => thread)).toEqual(['shop', 'other']);
});

it('waits two minutes after each isolated failure when the intervening parts arrived', async () => {
  const { state, looker, done, calls, check } = rig(5_000);
  const missing = new Set([4_900, 4_600, 4_200, 3_700, 2_500, 1_900, 900]);
  state.fail = (before) => missing.delete(before);
  looker.want([wanted('shop')]);
  await wait(16 * 60_000);
  expect(done).toEqual(['ask']);
  for (const [i, call] of calls.entries()) {
    if (i && call.before === calls[i - 1].before) {
      expect(call.start - calls[i - 1].end).toBeGreaterThanOrEqual(120_000);
      expect(call.start - calls[i - 1].end).toBeLessThan(121_000);
    }
  }
  check(57);
});
