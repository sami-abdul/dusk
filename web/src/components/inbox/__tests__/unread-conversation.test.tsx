import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card as cardOf, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { clearAllCardOutboxes } from '@/components/composer/useMessageQueue';
import { CardDetail } from '@/components/inbox/CardDetail';
import {
  clearThreadTimelineCache, createThreadTimelineController, LIVE_TIMELINE_POLL_MS, type TimelineSnapshotState,
} from '@/components/inbox/useThreadTimeline';
import { byAttr, click, findAll, hasAttr, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { clearLiveEventListeners, notifyTimelineUpdated } from '@/lib/live-events';
import { NoAnswerError } from '@/lib/reach';
import type { DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';

const messages: ThreadMessageItem[] = Array.from({ length: 30 }, (_, i) => ({
  id: `m-${i + 10}`, role: 'assistant', createdBy: 'agent', createdAt: `2026-12-24T09:${i + 10}:00.000Z`, text: `Message ${i + 10}`,
}));
/** What the server says while it cannot read T3. */
const broken = () => Promise.reject(new ApiError('Failed to load thread messages', 502));
const silent = () => Promise.reject(new NoAnswerError(null));
const fetchPage = vi.fn(api.getThreadMessages);
/** How much of the thread was written so far. */
let written = 20;

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** The server says that something of the thread is another one now. */
const news = () => act(async () => notifyTimelineUpdated({ threadIds: ['th-1'], dbChanged: true, updatedAt: '2026-12-24T09:40:00.000Z' }));
const works = () => fetchPage.mockImplementation(async (threadId, limit, before, beforeId) => ({
  ok: true, threadId, activeRun: null,
  messages: messages.slice(0, written).filter((m) => !before || m.id < beforeId!).slice(-limit!),
}));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  written = 20;
  fetchPage.mockReset();
  works();
});

afterEach(async () => {
  await unmountAll();
  clearThreadTimelineCache();
  clearLiveEventListeners();
  clearAllCardOutboxes();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('A conversation that cannot be read', () => {
  let thread: ReturnType<typeof createThreadTimelineController>;
  const state = (): TimelineSnapshotState => thread.getState();
  const open = async () => {
    thread = createThreadTimelineController({ threadId: 'th-1', fetchPage });
    thread.start();
    await pass(0);
  };
  afterEach(() => thread.dispose());

  it('is read again a moment later without a word, and then no more', async () => {
    await open();
    fetchPage.mockImplementationOnce(broken);
    written += 1;
    await news();
    await pass(LIVE_TIMELINE_POLL_MS - 1);
    expect(state()).toMatchObject({ state: 'ready', error: null });
    await pass(1);
    expect(state()).toMatchObject({ error: null, messages: messages.slice(4, 21) });
    expect(thread.isPolling()).toBe(false);
  });

  it('says so when the second try fails too, and goes on at longer distances until one works', async () => {
    await open();
    fetchPage.mockImplementation(broken);
    await news();
    await pass(300);
    // What fails in the same moment is no second try.
    await news();
    await pass(0);
    expect(state().error).toBeNull();
    await pass(LIVE_TIMELINE_POLL_MS);
    expect(state()).toMatchObject({ state: 'ready', error: 'refresh', messages: messages.slice(4, 20) });

    fetchPage.mockClear();
    await pass(5 * 60_000);
    expect(fetchPage.mock.calls.length).toBeGreaterThan(9);
    expect(fetchPage.mock.calls.length).toBeLessThan(16);
    works();
    await pass(30_000);
    expect(state().error).toBeNull();
    expect(thread.isPolling()).toBe(false);
  });

  it.each([['T3 cannot be read', broken], ['nothing answers', silent]])('loads until a second try failed while %s', async (_, fails) => {
    fetchPage.mockImplementation(fails);
    await open();
    await pass(LIVE_TIMELINE_POLL_MS - 1);
    expect(state()).toMatchObject({ state: 'loading', error: null });
    await pass(1);
    expect(state()).toMatchObject({ state: 'error', error: 'initial' });
  });

  it('says at once that it was refused, as a second try would be too', async () => {
    await open();
    fetchPage.mockRejectedValueOnce(new ApiError('Thread is excluded by policy', 403));
    await news();
    await pass(0);
    expect(state().error).toBe('refresh');
  });

  it('is read in one go when little was added', async () => {
    await open();
    fetchPage.mockClear();
    written += 3;
    await thread.refresh();
    expect(state().messages).toEqual(messages.slice(4, 23));
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

describe('The line on a card whose conversation cannot be read', () => {
  const card = { ...cardOf('card-1', 'ask-1'), threadId: 'th-1', metadata: {}, updatedAt: '2026-12-24T09:30:00.000Z' } as InboxCard;
  const snapshot = { syncedAt: '2026-12-24T09:30:00.000Z', workspaces: [], cards: [card], trackers: [], workstreams: [], comms: [],
    health: [], subscriptions: [], projects: [], rules: [] } as unknown as DashboardSnapshot;
  const nothing = () => undefined;

  it('answers a press on Retry at once, and goes when that read works', async () => {
    installSessionStorage();
    vi.spyOn(api, 'getThreadMessages').mockImplementation(fetchPage);
    const pane = await mount(() => CardDetail({
      card, snapshot, nowMs: Date.parse('2026-12-24T09:30:00.000Z'), workspaceLabel: null, threadCount: 1, threadFilterActive: false,
      onToggleThreadFilter: nothing, keysEnabled: false, onSnapshot: nothing, onOpenHealth: nothing,
    }));
    await pass(0);
    const line = () => hasAttr(pane.view(), 'data-thread-state', 'error');
    const retry = () => findAll(byAttr(pane.view(), 'data-thread-state', 'error').children, (el) => el.type === Button)[0].props;
    fetchPage.mockImplementation(broken);
    await news();
    expect(line()).toBe(false);
    await pass(LIVE_TIMELINE_POLL_MS);
    expect([line(), retry().loading]).toEqual([true, false]);

    for (const ends of [broken, works]) {
      let end!: () => void;
      fetchPage.mockImplementationOnce(() => new Promise((resolve, reject) => {
        end = () => (ends === broken ? reject(new ApiError('Failed to load thread messages', 502))
          : resolve({ ok: true, threadId: 'th-1', messages: messages.slice(4, 20), activeRun: null }));
      }));
      await click(retry());
      expect([line(), retry().loading]).toEqual([true, true]);
      await act(async () => end());
      if (ends === broken) expect([line(), retry().loading]).toEqual([true, false]);
    }
    expect(line()).toBe(false);
  });
});
