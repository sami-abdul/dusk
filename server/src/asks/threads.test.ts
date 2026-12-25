import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { askPlan, conversation, item, when, type Said } from '../__tests__/fixtures/asks.js';
import { askCard } from '../__tests__/fixtures/answers.js';
import { Store } from '../db.js';
import { setPersonTimeZone } from '../person-time.js';
import type { ThreadMessage } from './question.js';
import { ThreadReader, type EndedThread, type ThreadReaderDeps } from './threads.js';

/** What a plan reads of threads that no card stands for. All conversations are made up. */

const NOW = Date.UTC(2026, 11, 24, 18);
const MINUTE = 60_000;
beforeEach(() => {
  setPersonTimeZone('Asia/Karachi');
  vi.useFakeTimers({ now: NOW });
});
const open: { close: () => void }[] = [];
afterEach(() => {
  for (const one of open.splice(0).reverse()) one.close();
  vi.useRealTimers();
});

const DONE = 'The menu is on the page: https://shop.example/menu\n\nDONE';

function shop(over: Partial<ThreadReaderDeps> = {}) {
  const store = new Store(':memory:');
  const plan = askPlan();
  const threads = new Map<string, EndedThread & { messages: ThreadMessage[]; isRunning: boolean }>();
  const changed = vi.fn();
  const deps: ThreadReaderDeps = {
    store, canRead: () => true, mayRead: () => () => true, read: plan.readAsk, placeOf: () => ({ workspace: 'general', groupId: null }), changed,
    conversation: async (threadId) => threads.get(threadId) ?? Promise.reject(new Error('T3 does not answer')),
    threads: () => [...threads.values()].filter(({ isRunning }) => !isRunning), ...over,
  };
  const reader = (more: Partial<ThreadReaderDeps> = {}) => {
    const made = new ThreadReader({ ...deps, ...more });
    open.push(made);
    return made;
  };
  open.push(store);
  /** The conversation of a thread, whose newest message the agent finished so many minutes ago. */
  const ends = (threadId: string, said: Said[], ago = 1, isRunning = false) => {
    const messages = conversation(...said).map((one) => ({ ...one, id: `${threadId}-${one.id}` }));
    threads.set(threadId, { threadId, messageId: messages.findLast(({ by }) => by === 'agent')!.id, at: new Date(Date.now() - ago * MINUTE).toISOString(), messages, isRunning });
  };
  const first = reader();
  /** Dusk hears that something was written, and this much time goes by. */
  const passes = async (minutes = 1, by = first) => {
    by.noticed();
    await vi.advanceTimersByTimeAsync(minutes * MINUTE);
  };
  const says = async (...given: Parameters<typeof plan.says>) => {
    plan.says(...given);
    await vi.advanceTimersByTimeAsync(0);
  };
  const readThreads = () => plan.asked.map(({ about: { key } }) => key.split('\n')[1]);
  return { store, asked: plan.asked, says, threads, changed, reader, ends, passes, readThreads };
}

it('reads what an agent finished and when it needs the person next, once for each time it stops', async () => {
  const d = shop();
  d.ends('shop', [['person', 'Do the menu.'], `The proof comes on Monday, I need your yes to it by 30 December. Is the green right? ${DONE}`]);
  await d.passes();
  expect(d.asked).toHaveLength(1);
  await d.says((at) => ({
    items: [item(at('Is the green right'))], finished: [{ what: 'The menu is on the page', look: 'Open the page.', line: at('The menu is')[0], link: 1 }],
    next: [{ what: 'Your yes to the proof', ...when(at('The proof comes'), '2026-12-30')[0] }],
  }));
  const word = {
    upTo: 'shop-message-1', finished: { what: 'The menu is on the page', url: 'https://shop.example/menu', messageId: 'shop-message-1' }, next: { what: 'Your yes to the proof', day: '2026-12-30' },
  };
  expect(d.store.asksRead.wordOf('shop')).toMatchObject(word);
  expect(d.store.asksRead.reading('shop', '')).toMatchObject({ items: [], gone: [], title: '' });
  expect(d.changed).toHaveBeenCalledTimes(1);
  await d.passes(90);
  await d.passes(90, d.reader());
  expect(d.asked).toHaveLength(1);
  d.ends('shop', [['person', 'Do the menu.'], DONE, ['person', 'Which font is it?'], 'It is Inter.\n\nDONE']);
  await d.passes();
  await d.says(() => ({}));
  expect(d.store.asksRead.wordOf('shop')).toEqual({ upTo: 'shop-message-3', finished: null, next: null });
});

it('leaves out what a card stands for, what no plan may read, what is long over and what goes on', async () => {
  const d = shop({
    mayRead: () => ({ workspace }) => workspace !== 'private', placeOf: (threadId) => (threadId === 'gone' ? null : { workspace: threadId, groupId: null }),
  });
  const card = d.store.upsertCard(askCard({ threadId: 'with-a-card', askMessageId: 'ask-1' })).card;
  for (const threadId of ['with-a-card', 'private', 'gone']) d.ends(threadId, [DONE]);
  d.ends('old', [DONE], 15 * 24 * 60);
  d.ends('works', [DONE], 1, true);
  await d.passes();
  expect(d.readThreads()).toEqual([]);
  d.store.updateCardStatus(card.id, 'snoozed');
  await d.passes();
  expect(d.readThreads()).toEqual([]);
  d.store.updateCardStatus(card.id, 'done');
  d.ends('works', [DONE]);
  await d.passes();
  await d.says(() => ({}));
  await d.passes();
  expect(d.readThreads().sort()).toEqual(['with-a-card', 'works']);
});

it('drops an answer when the person writes there, or a card comes, while the plan reads', async () => {
  const d = shop();
  d.ends('shop', [DONE]);
  await d.passes();
  d.threads.delete('shop');
  expect(d.asked[0].about.stillWanted()).toBe(false);
  await d.says(() => ({}));
  expect([d.store.asksRead.wordOf('shop'), d.changed.mock.calls]).toEqual([undefined, []]);
});

it('waits until an agent has been still for half a minute', async () => {
  const d = shop();
  d.ends('shop', [DONE], 0);
  await d.passes(0.4);
  expect(d.asked).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(0.2 * MINUTE);
  expect(d.asked).toHaveLength(1);
});

it('reads one at a time, the newest first, and no more than a few in an hour', async () => {
  const d = shop();
  for (let count = 1; count <= 25; count++) d.ends(`thread-${count}`, [DONE], count);
  await d.passes();
  expect(d.readThreads()).toEqual(['thread-1']);
  for (let count = 0; count < 30; count++) {
    if (d.asked.length > count) await d.says(() => ({}), count);
    await d.passes(0.1);
  }
  expect(d.readThreads()).toEqual(Array.from({ length: 20 }, (_, index) => `thread-${index + 1}`));
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(d.readThreads().at(-1)).toBe('thread-21');
});

it('reads one busy thread six times in an hour, and the others meanwhile', async () => {
  const d = shop();
  for (let count = 1; count <= 8; count++) {
    d.ends('busy', Array.from({ length: count }, () => DONE));
    await d.passes(2);
    if (d.asked.length === count) await d.says(() => ({}));
  }
  expect(d.readThreads()).toEqual(Array.from({ length: 6 }, () => 'busy'));
  d.ends('other', [DONE]);
  await d.passes();
  expect(d.readThreads().at(-1)).toBe('other');
});

it('tries again later when no plan can answer or T3 does not, and not when an answer cannot be used', async () => {
  const d = shop();
  d.ends('shop', [DONE]);
  await d.passes();
  await d.says({ none: 'no-room', why: '' });
  await vi.advanceTimersByTimeAsync(4 * MINUTE);
  expect(d.asked).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  expect(d.asked).toHaveLength(2);
  await d.says({ none: 'unusable', why: '' });
  await d.passes(90);
  expect(d.asked).toHaveLength(2);
  expect([d.store.asksRead.wordOf('shop'), d.store.asksRead.readTo('shop')]).toEqual([undefined, 'shop-message-0']);
});
