import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatThread } from '@/components/chat/ChatThread';
import { AgentWorkingRow, formatWorkingElapsed } from '@/components/chat/AgentWorkingRow';
import { buildCardChat } from '@/components/inbox/CardDetail';
import {
  clearThreadTimelineCache,
  createThreadTimelineController,
  LIVE_TIMELINE_POLL_MS,
  reconcileTimelinePage,
  shouldRefreshTimelineForEvent,
  type TimelineSnapshotState,
} from '@/components/inbox/useThreadTimeline';
import { FluidProvider } from '@/lib/fluid-provider';
import {
  clearLiveEventListeners,
  notifyLiveSnapshot,
  notifyTimelineUpdated,
} from '@/lib/live-events';
import type { ActiveRunInfo, DashboardSnapshot, ThreadMessageItem } from '@/lib/types';

function makeMsg(overrides: Partial<ThreadMessageItem> & { id: string }): ThreadMessageItem {
  return {
    role: 'assistant',
    createdBy: 'agent',
    createdAt: '2026-12-19T12:00:00.000Z',
    text: 'Message body',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    syncedAt: overrides.syncedAt ?? '2026-12-19T12:00:00.000Z',
    hostName: 'test-host',
    tailscaleUrl: 'https://test.example',
    workspaces: [{ id: 'ws-alpha', label: 'Alpha' }],
    counts: {
      needsYou: 1,
      urgent: 0,
      buried: 0,
      brokenHealth: 0,
      healthIssues: 0,
      pendingDrafts: 0,
      dueTrackerMe: 0,
      waitingOnOthers: 0,
    },
    cards: overrides.cards ?? [],
    workstreams: overrides.workstreams ?? [],
    projects: [],
    comms: [],
    health: [],
    subscriptions: [],
    trackers: [],
    rules: [],
    recentAudit: [],
    pushStatus: {
      enabled: false,
      subscriptionCount: 0,
      vapidPublicKey: null,
      quietHoursPkt: { start: 23, end: 7 },
    },
    voiceStatus: { available: false, model: 'none' },
    activeRunsByThread: overrides.activeRunsByThread ?? {},
  };
}

beforeEach(() => {
  clearThreadTimelineCache();
  clearLiveEventListeners();
});

afterEach(() => {
  vi.useRealTimers();
  clearThreadTimelineCache();
  clearLiveEventListeners();
});

describe('Slice 2 — Web timeline SSE refresh, polling across progress updates, and deletion reconciliation', () => {
  it('reconciles deleted message IDs and queued-to-sent transitions cleanly while preserving older pages', () => {
    const older = makeMsg({ id: 'm-old', createdAt: '2026-12-19T11:00:00.000Z', text: 'Earlier' });
    const m1 = makeMsg({ id: 'm-1', createdAt: '2026-12-19T12:00:00.000Z', text: 'Ask' });
    const m2 = makeMsg({
      id: 'm-2',
      role: 'user',
      createdBy: 'user',
      createdAt: '2026-12-19T12:01:00.000Z',
      text: 'Queued reply',
      deliveryState: 'queued',
    });
    const m3 = makeMsg({ id: 'm-3', createdAt: '2026-12-19T12:02:00.000Z', text: 'Delete me' });

    // Full thread (< pageSize): deleting m-3 removes it and updates m-2 to sent
    const afterFullReplace = reconcileTimelinePage(
      [m1, m2, m3],
      [m1, { ...m2, deliveryState: 'sent' }],
      16
    );
    expect(afterFullReplace.map((m) => [m.id, m.deliveryState])).toEqual([
      ['m-1', undefined],
      ['m-2', 'sent'],
    ]);

    // Paginated thread (incoming.length === pageSize): preserves strictly older messages and drops deleted ID inside live page
    const afterPaged = reconcileTimelinePage(
      [older, m1, m2, m3],
      [m1, { ...m2, deliveryState: 'sent' }],
      2
    );
    expect(afterPaged.map((m) => m.id)).toEqual(['m-old', 'm-1', 'm-2']);
    expect(afterPaged[2].deliveryState).toBe('sent');
  });

  it('keeps tied rows and revalidates every loaded page after new arrivals and deletions', async () => {
    const message = (i: number) => makeMsg({ id: `m-${String(i).padStart(3, '0')}` });
    let rows = Array.from({ length: 53 }, (_, i) => message(i));
    const fetchPage = vi.fn(async (_thread: string, limit: number, before?: string, beforeId?: string) => ({
      messages: rows.filter((m) => !before || (m.createdAt === before && !!beforeId && m.id < beforeId)).slice(-limit),
    }));
    const ctrl = createThreadTimelineController({ threadId: 'tied', fetchPage });
    await ctrl.refresh();
    await ctrl.loadEarlier();
    expect(fetchPage).toHaveBeenCalledWith('tied', 16, rows[37].createdAt, rows[37].id);
    expect(ctrl.getState().messages).toEqual(rows.slice(-32));
    await ctrl.loadEarlier();
    await ctrl.loadEarlier();
    expect(ctrl.getState().messages).toEqual(rows);
    expect(ctrl.getState().earlier).toBe('none');

    rows = [...rows.filter((_, i) => i !== 7), ...Array.from({ length: 44 }, (_, i) => message(i + 53))];
    await ctrl.refresh();
    expect(ctrl.getState().messages).toEqual(rows);
    expect(ctrl.getState().error).toBeNull();
    ctrl.dispose();
  });

  it('reads first and older pages again and keeps the full cached window when a read fails', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => makeMsg({ id }));
    const fetchPage = vi.fn(async (_thread: string, limit: number, _before?: string, beforeId?: string) => ({
      messages: rows.filter((m) => !beforeId || m.id < beforeId).slice(-limit),
    }));
    const opts = { threadId: 'retry', pageSize: 2, fetchPage };
    const ctrl = createThreadTimelineController(opts);
    fetchPage.mockRejectedValueOnce(new Error('First page unavailable'));
    await ctrl.refresh();
    expect(ctrl.getState()).toMatchObject({ state: 'loading', failing: true, messages: [] });
    await ctrl.refresh();
    expect(ctrl.getState()).toMatchObject({ state: 'ready', error: null, messages: rows.slice(-2) });
    fetchPage.mockRejectedValueOnce(new Error('Earlier page unavailable'));
    await ctrl.loadEarlier();
    expect(ctrl.getState()).toMatchObject({ earlier: 'more', error: 'earlier', messages: rows.slice(-2) });
    await ctrl.loadEarlier();
    expect(ctrl.getState()).toMatchObject({ error: null, messages: rows.slice(-4) });
    ctrl.dispose();

    const cached = createThreadTimelineController(opts);
    const previous = rows.slice(-4);
    // So many are new that one page does not reach back to those the page has, and the second page fails.
    rows.push(...['f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n'].map((id) => makeMsg({ id })));
    fetchPage.mockResolvedValueOnce({ messages: rows.slice(-12) }).mockRejectedValueOnce(new Error('Lost connection'));
    await cached.refresh();
    expect(cached.getState()).toMatchObject({ state: 'ready', failing: true, messages: previous });
    await cached.refresh();
    expect(cached.getState()).toMatchObject({ failing: false, messages: rows.slice(1), earlier: 'more' });
    await cached.loadEarlier();
    expect(cached.getState()).toMatchObject({ messages: rows, earlier: 'none' });
    cached.dispose();
  });

  it('shows the newest messages when the ones before them did not come, and never puts them in the place of what it has', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => makeMsg({ id }));
    const fetchPage = vi.fn(async (_thread: string, limit: number, _before?: string, beforeId?: string): Promise<{ messages: ThreadMessageItem[]; more?: boolean }> => ({
      messages: rows.filter((m) => !beforeId || m.id < beforeId).slice(-limit),
    }));
    const ctrl = createThreadTimelineController({ threadId: 'part', pageSize: 4, fetchPage });
    fetchPage.mockResolvedValueOnce({ messages: rows.slice(-2), more: true });
    await ctrl.refresh();
    expect(ctrl.getState()).toMatchObject({ state: 'ready', error: null, earlier: 'more', messages: rows.slice(-2) });
    await ctrl.loadEarlier();
    expect(ctrl.getState()).toMatchObject({ earlier: 'none', messages: rows });

    // After much news they come so again. What was said in between may be missing, so the person keeps what was there.
    vi.useFakeTimers();
    const before = [...rows];
    rows.push(...['f', 'g', 'h'].map((id) => makeMsg({ id })));
    for (let i = 0; i < 2; i++) fetchPage.mockResolvedValueOnce({ messages: rows.slice(-2), more: true });
    await ctrl.refresh();
    expect(ctrl.getState()).toMatchObject({ error: null, messages: before });
    await vi.advanceTimersByTimeAsync(LIVE_TIMELINE_POLL_MS);
    expect(ctrl.getState()).toMatchObject({ error: 'refresh', messages: before });
    await vi.advanceTimersByTimeAsync(LIVE_TIMELINE_POLL_MS);
    expect(ctrl.getState()).toMatchObject({ error: null, messages: rows });
    ctrl.dispose();
  });

  it('refreshes on SSE timeline_updated / snapshot, removes deleted messages, keeps polling across multiple progress updates until run finishes, and cleans up on dispose', async () => {
    vi.useFakeTimers();

    const activeRun: ActiveRunInfo = {
      runId: 'run-1',
      status: 'running',
      startedAt: '2026-12-19T12:00:00.000Z',
    };
    const msgAsk = makeMsg({ id: 'm-ask', createdAt: '2026-12-19T12:00:00.000Z', text: 'Initial ask' });
    const msgQueued = makeMsg({
      id: 'm-q',
      role: 'user',
      createdBy: 'user',
      createdAt: '2026-12-19T12:00:05.000Z',
      text: 'Queued follow-up',
      deliveryState: 'queued',
    });
    const msgProgress1 = makeMsg({ id: 'm-p1', createdAt: '2026-12-19T12:00:10.000Z', text: 'Progress 1' });
    const msgFinal = makeMsg({ id: 'm-p2', createdAt: '2026-12-19T12:00:20.000Z', text: 'Final answer' });

    let serverResponse: { messages: ThreadMessageItem[]; activeRun: ActiveRunInfo | null } = {
      messages: [msgAsk, msgQueued],
      activeRun,
    };

    const fetchPage = vi.fn(async () => ({
      messages: serverResponse.messages,
      activeRun: serverResponse.activeRun,
    }));

    const states: TimelineSnapshotState[] = [];
    const ctrl = createThreadTimelineController({
      threadId: 'th-live',
      pollIntervalMs: 2500,
      fetchPage,
      onChange: (next) => states.push(next),
    });

    // 1. Start loads initial state and starts polling because activeRun + queued message exist
    ctrl.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(ctrl.getState().activeRun).toEqual(activeRun);
    expect(ctrl.getState().hasQueuedMessages).toBe(true);
    expect(ctrl.isPolling()).toBe(true);

    // 2. First progress update arrives while run is STILL active -> polling MUST NOT stop!
    serverResponse = {
      messages: [msgAsk, { ...msgQueued, deliveryState: 'sent' }, msgProgress1],
      activeRun,
    };
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(ctrl.getState().messages.map((m) => m.id)).toEqual(['m-ask', 'm-q', 'm-p1']);
    expect(ctrl.getState().messages[1].deliveryState).toBe('sent');
    expect(ctrl.getState().activeRun).toEqual(activeRun);
    expect(ctrl.isPolling()).toBe(true);

    // 3. Final reply arrives and run finishes (activeRun becomes null) -> polling STOPS cleanly
    serverResponse = {
      messages: [msgAsk, { ...msgQueued, deliveryState: 'sent' }, msgProgress1, msgFinal],
      activeRun: null,
    };
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(ctrl.getState().messages.map((m) => m.id)).toEqual(['m-ask', 'm-q', 'm-p1', 'm-p2']);
    expect(ctrl.getState().activeRun).toBeNull();
    expect(ctrl.isPolling()).toBe(false);

    // No extra polling ticks once idle
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(3);

    // 4. SSE timeline_updated triggers immediate refresh & removes deleted message without reload
    serverResponse = {
      messages: [msgAsk, { ...msgQueued, deliveryState: 'sent' }, msgFinal],
      activeRun: null,
    };
    notifyTimelineUpdated({
      threadIds: ['th-live'],
      dbChanged: true,
      updatedAt: '2026-12-19T12:00:30.000Z',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPage).toHaveBeenCalledTimes(4);
    expect(ctrl.getState().messages.map((m) => m.id)).toEqual(['m-ask', 'm-q', 'm-p2']);

    // Unrelated thread update does NOT trigger refresh
    expect(
      shouldRefreshTimelineForEvent('th-live', {
        threadIds: ['th-other'],
        dbChanged: true,
        updatedAt: '2026-12-19T12:00:31.000Z',
      })
    ).toBe(false);

    // 5. SSE snapshot with new active run starts polling again
    serverResponse = {
      messages: [msgAsk, { ...msgQueued, deliveryState: 'sent' }, msgFinal],
      activeRun: { runId: 'run-2', status: 'starting', startedAt: '2026-12-19T12:00:35.000Z' },
    };
    notifyLiveSnapshot(
      makeSnapshot({
        activeRunsByThread: {
          'th-live': { runId: 'run-2', status: 'starting', startedAt: '2026-12-19T12:00:35.000Z' },
        },
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchPage).toHaveBeenCalledTimes(5);
    expect(ctrl.getState().activeRun?.runId).toBe('run-2');
    expect(ctrl.isPolling()).toBe(true);

    // 6. Dispose (unmount / card switch) clears interval & SSE subscriptions completely
    ctrl.dispose();
    expect(ctrl.isPolling()).toBe(false);
    notifyTimelineUpdated({
      threadIds: ['th-live'],
      dbChanged: true,
      updatedAt: '2026-12-19T12:00:40.000Z',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(5);
  });

  it('waits for the next poll from the last read, and draws only what a read changed', async () => {
    vi.useFakeTimers();
    const activeRun: ActiveRunInfo = { runId: 'run-1', status: 'running', startedAt: '2026-12-19T12:00:00.000Z' };
    let text = 'I start.';
    const fetchPage = vi.fn(async () => ({ messages: [makeMsg({ id: 'm-1', text })], activeRun }));
    const states: TimelineSnapshotState[] = [];
    const ctrl = createThreadTimelineController({ threadId: 'th-pace', pollIntervalMs: 2500, fetchPage, onChange: (next) => states.push(next) });
    ctrl.start();
    await vi.advanceTimersByTimeAsync(0);
    expect([fetchPage.mock.calls.length, states.length]).toEqual([1, 1]);

    // The agent writes, and the server says so at once each time.
    for (const [read, next] of [[2, 'I read.'], [3, 'I read on.']] as const) {
      await vi.advanceTimersByTimeAsync(2400);
      text = next;
      notifyTimelineUpdated({ threadIds: ['th-pace'], dbChanged: false, updatedAt: '2026-12-19T12:00:10.000Z' });
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchPage).toHaveBeenCalledTimes(read);
      expect(states.at(-1)!.messages[0].text).toBe(next);
    }
    // It uses its tools for a while, so nothing new is there to read.
    await vi.advanceTimersByTimeAsync(2499);
    expect(fetchPage).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5001);
    expect([fetchPage.mock.calls.length, states.length]).toEqual([6, 3]);
    ctrl.dispose();
  });
});

describe('Slice 2 — Dashed queued bubbles vs solid sent bubbles & live working indicator', () => {
  it('renders queued user messages with border-dashed and Queued label, and sent user messages as solid bubbles', () => {
    const card = {
      id: 'card-1',
      askMessageId: 'm-ask',
      askCreatedAt: '2026-12-19T12:00:00.000Z',
      body: 'Approve staging deploy?\n\nNEEDS YOU\nNeeds operator: Confirm staging deploy',
      summary: 'Confirm staging deploy',
      kind: 'decision' as const,
    };

    const chat = buildCardChat(card, [
      makeMsg({
        id: 'm-ask',
        role: 'assistant',
        createdBy: 'agent',
        createdAt: '2026-12-19T12:00:00.000Z',
        text: card.body,
      }),
      makeMsg({
        id: 'm-sent',
        role: 'user',
        createdBy: 'user',
        createdAt: '2026-12-19T12:01:00.000Z',
        text: 'Confirmed, go ahead.',
        deliveryState: 'sent',
      }),
      makeMsg({
        id: 'm-queued',
        role: 'user',
        createdBy: 'user',
        createdAt: '2026-12-19T12:01:15.000Z',
        text: 'Also verify smoke tests afterward.',
        deliveryState: 'queued',
      }),
    ]);

    expect(chat.find((m) => m.id === 'm-sent')?.delivery).toBe('read');
    expect(chat.find((m) => m.id === 'm-queued')?.delivery).toBe('queued');

    const html = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(ChatThread, {
          messages: chat,
          nowMs: Date.parse('2026-12-19T12:02:00.000Z'),
        })
      )
    );

    // Split by chat rows so attributes preceding data-message-id are included in each row segment
    const rows = html.split('<div data-chat-row="true"').slice(1);
    const sentRow = rows.find((r) => r.includes('data-message-id="m-sent"'));
    const queuedRow = rows.find((r) => r.includes('data-message-id="m-queued"'));
    expect(sentRow).toBeDefined();
    expect(queuedRow).toBeDefined();

    expect(sentRow).toContain('data-delivery-state="sent"');
    expect(sentRow).toContain('bg-[var(--bubble-out)]');
    expect(sentRow).not.toContain('border-dashed');
    expect(sentRow).not.toContain('data-queued-label');

    expect(queuedRow).toContain('data-delivery-state="queued"');
    expect(queuedRow).toContain('border-dashed');
    expect(queuedRow).toContain('data-queued-label');
    expect(queuedRow).toContain('Queued');
  });

  it('says that the agent starts or works, and since when once that is known', () => {
    const startIso = '2026-12-19T12:00:00.000Z';
    expect(formatWorkingElapsed(startIso, Date.parse('2026-12-19T12:00:14.000Z'))).toBe('14s');
    expect(formatWorkingElapsed(startIso, Date.parse('2026-12-19T12:02:05.000Z'))).toBe('2m 5s');
    expect(formatWorkingElapsed(null)).toBeNull();

    const row = (run: ActiveRunInfo | null) =>
      renderToStaticMarkup(createElement(AgentWorkingRow, { run, nowMs: Date.parse('2026-12-19T12:00:14.000Z') }));
    const running = row({ runId: 'run-live', status: 'running', startedAt: startIso });
    for (const part of ['data-agent-working', 'data-run-status="running"', 'Agent is working<', '14s', 'ci-breathe']) expect(running).toContain(part);
    const starting = row({ runId: 'run-start', status: 'starting', startedAt: startIso });
    for (const part of ['data-run-status="starting"', 'Agent is starting', '14s']) expect(starting).toContain(part);
    const unknown = row({ runId: 'run-new', status: 'starting', startedAt: '' });
    expect(unknown).toContain('Agent is working...');
    expect(unknown).not.toContain('data-working-elapsed');
    expect(row(null)).toBe('');
  });

  it('orders waited messages by begunAt, drops doubles across pages, preserves written cursors through trimming, and formats begunAt on bubbles', async () => {
    const iso = (m: number) => new Date(Date.parse('2026-12-19T12:00:00.000Z') + m * 60_000).toISOString();
    const uWait = makeMsg({
      id: 'u-wait',
      role: 'user',
      createdBy: 'user',
      createdAt: iso(1),
      begunAt: iso(29.5),
      text: 'Waited note',
      deliveryState: 'sent',
    });
    const written = [
      makeMsg({ id: 'a-00', createdAt: iso(0), text: 'Start' }),
      uWait,
      ...Array.from({ length: 30 }, (_, i) =>
        makeMsg({ id: `a-${String(i + 1).padStart(2, '0')}`, createdAt: iso(i + 1 + 0.1), text: `Part ${i + 1}` })
      ),
    ];
    let runsDown = false;
    const fetchPage = vi.fn(async (_thread: string, limit: number, before?: string, beforeId?: string) => {
      const older = written
        .filter((m) => !before || m.createdAt < before || (m.createdAt === before && !!beforeId && m.id < beforeId))
        .map((m) => (runsDown ? { ...m, begunAt: undefined } : m));
      const slice = older.slice(-limit);
      const oldest = slice[0];
      const held = runsDown || !oldest
        ? []
        : written.filter((m) => {
            if (!m.begunAt || slice.some((s) => s.id === m.id)) return false;
            if (m.createdAt >= oldest.createdAt) return false;
            if (m.begunAt < oldest.createdAt) return false;
            return !before || m.begunAt < before;
          });
      return { messages: slice, ...(held.length ? { held } : {}) };
    });

    const ctrl = createThreadTimelineController({ threadId: 'waited-ui', pageSize: 16, fetchPage });
    await ctrl.refresh();
    // Page 1 brings a-15..a-30 plus held u-wait sorted between a-29 and a-30.
    expect(ctrl.getState().messages.slice(-3).map((m) => m.id)).toEqual(['a-29', 'u-wait', 'a-30']);
    expect(ctrl.getState().messages.filter((m) => m.id === 'u-wait')).toHaveLength(1);
    expect(ctrl.getState().earlier).toBe('more');

    // Runs time out on refresh (24 written rows trimmed back to 16, no held); then runs recover and Load earlier uses written cursor a-15.
    runsDown = true;
    await ctrl.refresh();
    expect(ctrl.getState().messages.map((m) => m.id)).toEqual(written.slice(-16).map((m) => m.id));
    runsDown = false;
    await ctrl.loadEarlier();
    expect(fetchPage).toHaveBeenLastCalledWith('waited-ui', 16, iso(15.1), 'a-15');
    // u-wait arrived in the older written page (16 rows, full page) with begunAt: shown once, between a-29 and a-30.
    expect(ctrl.getState().messages.filter((m) => m.id === 'u-wait')).toHaveLength(1);
    expect(ctrl.getState().messages.slice(-3).map((m) => m.id)).toEqual(['a-29', 'u-wait', 'a-30']);
    await ctrl.loadEarlier();
    expect(ctrl.getState().earlier).toBe('none');
    expect(ctrl.getState().messages.filter((m) => m.id === 'u-wait')).toHaveLength(1);

    // A refresh that trims a waited message written inside the fetched 24-row window keeps it in held.
    clearThreadTimelineCache();
    const nearWait = makeMsg({
      id: 'u-near',
      role: 'user',
      createdBy: 'user',
      createdAt: iso(12.5),
      begunAt: iso(29.2),
      text: 'Trimmed then kept',
      deliveryState: 'sent',
    });
    const nearRows = [...written.slice(0, 14), nearWait, ...written.slice(14)];
    const nearFetch = vi.fn(async (_thread: string, limit: number) => {
      const slice = nearRows.slice(-limit);
      const oldest = slice[0];
      const held = nearRows.filter(
        (m) => m.begunAt && !slice.some((s) => s.id === m.id) && m.createdAt < oldest.createdAt && m.begunAt >= oldest.createdAt
      );
      return { messages: slice, ...(held.length ? { held } : {}) };
    });
    const ctrl2 = createThreadTimelineController({ threadId: 'waited-trim', pageSize: 16, fetchPage: nearFetch });
    await ctrl2.refresh();
    expect(ctrl2.getState().messages.slice(-4).map((m) => m.id)).toEqual(['a-29', 'u-near', 'u-wait', 'a-30']);
    // Second refresh fetches 24 rows (which includes u-near in messages and trims it off written): u-near stays shown.
    await ctrl2.refresh();
    expect(ctrl2.getState().messages.slice(-4).map((m) => m.id)).toEqual(['a-29', 'u-near', 'u-wait', 'a-30']);
    expect(ctrl2.getState().messages.filter((m) => m.id === 'u-near')).toHaveLength(1);

    // buildCardChat uses begunAt for the bubble's sentAt timestamp.
    const card = { id: 'c-w', askMessageId: 'a-30', askCreatedAt: iso(30.1), body: 'Part 30', summary: 'Part 30', kind: 'decision' as const };
    const chat = buildCardChat(card, ctrl2.getState().messages.slice(-4));
    expect(chat.find((m) => m.id === 'u-wait')?.sentAt).toBe(iso(29.5));

    ctrl.dispose();
    ctrl2.dispose();
  });
});
