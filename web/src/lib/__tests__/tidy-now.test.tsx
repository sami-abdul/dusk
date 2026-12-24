import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import { TidyNowButton } from '@/components/tidying/TidyNowButton';
import { FluidProvider } from '@/lib/fluid-provider';
import { followRuns, forgetRunForTest, tidyNow } from '@/lib/tidy-now';
import type { AutomationSettingsState, TidyingOutcome } from '@/lib/pr11-types';
import type { DashboardSnapshot } from '@/lib/types';

const snapshot = {
  syncedAt: '2026-01-01T00:00:00Z', hostName: '', tailscaleUrl: '',
  counts: { needsYou: 0, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0 },
  cards: [], workspaces: [], workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
  pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 22, end: 7 } },
  voiceStatus: { available: false, model: '' },
} as unknown as DashboardSnapshot;
const settings: AutomationSettingsState = {
  enabled: true, intervalMinutes: 15, provider: 'claude-main', model: 'small', effort: null, updatedAt: null, providerNote: null, suggestedPlan: null,
  profile: 'local', sorting: false, recentRuns: [],
  tasks: [{ id: 'reconcile_cards', label: 'Clear old asks', description: '', enabled: true, lastStatus: 'ok', lastRunAt: null, lastSummary: null, lastError: null, lastDurationMs: null }],
};
const closedCard = (id: string) => ({
  id, status: 'open' as const, snoozedUntil: null, resolvedAt: null, resolutionNote: null,
  expectedStatus: 'done' as const, expectedSnoozedUntil: null, expectedResolutionNote: 'superseded_duplicate',
});
const cardIn = (id: string, status: string, summary = id) =>
  ({ id, status, kind: 'decision', source: 't3', workspace: 'studio', title: summary, summary, items: [], metadata: {}, snoozedUntil: null });
const answer = (outcome: Partial<TidyingOutcome>, more: object = {}) => ({
  ok: true, settings, runs: [], summary: '', snapshot, closed: [], did: '', unfinished: '', hold: null, ...outcome, ...more,
});

const http = vi.fn<typeof fetch>();
const show = vi.fn();
const openSettings = vi.fn();
type Said = { title: unknown; type: string; description?: string; action?: { label: string; onAction: () => Promise<void> | void }; cancel?: { label: string; onCancel: () => void } };
let said: Said[];

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  said = [];
  // Notices of cards come as a plain toast with a type, all others by the name of their type.
  for (const type of ['success', 'info', 'warning', 'error'] as const) {
    vi.spyOn(toast, type).mockImplementation(((title: unknown, options?: object) => {
      said.push({ title, type, ...options });
      return 'id';
    }) as typeof toast.success);
  }
});
afterEach(() => {
  forgetRunForTest();
  toast.dismiss();
  http.mockReset();
  show.mockReset();
  openSettings.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Presses the button while the server gives this answer, and returns the notice. */
async function press(body: unknown): Promise<Said> {
  http.mockResolvedValueOnce(Response.json(body));
  await tidyNow({ show, openSettings });
  const card = toast.toasts()[0] as unknown as Said | undefined;
  return said[0] ?? card!;
}

describe('what a press on "Tidy now" says', () => {
  it('counts the cards that were closed and brings them back with Undo', async () => {
    const notice = await press(answer({ closed: ['a', 'b', 'c'].map(closedCard), did: 'Cleared 1 answered conversation.' }));
    expect(notice).toMatchObject({ title: '3 cards closed', description: 'Cleared 1 answered conversation.', action: { label: 'Undo' } });
    expect(notice.cancel).toBeUndefined();
    expect(show).toHaveBeenCalledOnce();

    http.mockResolvedValueOnce(Response.json({ ok: true, restoredCount: 3, skippedCount: 0, snapshot: { ...snapshot, cards: ['a', 'b', 'c'].map((id) => cardIn(id, 'open')) } }));
    await notice.action!.onAction();
    const [url, init] = http.mock.calls[1];
    expect(url).toBe('/api/cards/batch-restore');
    expect(JSON.parse(String(init?.body))).toEqual({ entries: ['a', 'b', 'c'].map(closedCard) });
    expect(toast.toasts()[0]).toMatchObject({ title: '3 cards back in Open' });
  });

  it('names the card when it was only one', async () => {
    const cards = [cardIn('a', 'done', 'Which region should it run in?')];
    const notice = await press(answer({ closed: [closedCard('a')] }, { snapshot: { ...snapshot, cards } }));
    expect(notice).toMatchObject({ title: '1 card closed', data: { cardId: 'a', cardTitle: 'Which region should it run in?' } });
  });

  it('says that there was nothing to tidy', async () => {
    expect(await press(answer({}))).toMatchObject({ type: 'success', title: 'Nothing to tidy' });
  });

  it('says what was done when no card was closed', async () => {
    const did = 'Cleared 2 answered conversations. Wrote 1 summary of who waits.';
    expect(await press(answer({ did }))).toMatchObject({ type: 'success', title: 'Tidied up', description: did });
  });

  it.each([
    ['pick', 'Tidying has no plan yet', 'It can find more once you pick one.', 'tidying-plan'],
    ['off', 'Tidying is off', 'It can find more once you turn it on.', 'tidying'],
    ['pause', 'Tidying is paused', 'T3 uses another profile now.', 'tidying-plan'],
    ['room', 'None of your plans can tidy right now', 'Fix one of them in T3, or wait until one has room again.', 'tidying-plan'],
    ['parts', 'Everything that tidying does is turned off', 'Turn on what it should do.', 'tidying-parts'],
  ] as const)('says what is missing and leads there (%s)', async (hold, title, why, place) => {
    const paused = { settings: { ...settings, providerNote: hold === 'pause' ? `Tidying is paused. ${why}` : null } };
    const nothing = await press(answer({ hold }, paused));
    expect(nothing).toMatchObject({ type: 'info', title, description: why, action: { label: 'Open Settings' } });
    void nothing.action!.onAction();
    expect(openSettings).toHaveBeenLastCalledWith(place);

    said = [];
    const closed = await press(answer({ hold, closed: [closedCard('a'), closedCard('b')] }, paused));
    expect(closed).toMatchObject({ title: '2 cards closed', description: `${title}. ${why}`, action: { label: 'Undo' }, cancel: { label: 'Open Settings' } });
    closed.cancel!.onCancel();
    expect(openSettings).toHaveBeenCalledTimes(2);
  });

  it('names what was closed also when another part failed, with Undo', async () => {
    const unfinished = 'The plan gave no answer in time, or its program stopped with an error.';
    const notice = await press(answer({ closed: [closedCard('a'), closedCard('b')], unfinished }, { ok: false, summary: `Cleared 2 old asks. ${unfinished}` }));
    expect(notice).toMatchObject({ title: '2 cards closed', type: 'warning', description: unfinished, action: { label: 'Undo' } });
  });

  it('says why it did not finish', async () => {
    const unfinished = 'The plan gave no answer in time, or its program stopped with an error.';
    expect(await press(answer({ unfinished }, { ok: false }))).toMatchObject({ type: 'error', title: 'Tidying did not finish', description: unfinished });
    said = [];
    const busy = '“Clear old asks” is running already.';
    expect(await press(answer({ unfinished: busy }))).toMatchObject({ type: 'warning', title: 'Tidying did not finish', description: busy });
  });

  it('says so when no answer comes', async () => {
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await tidyNow({ show, openSettings });
    expect(said).toMatchObject([{ type: 'error', title: 'Tidying did not work' }]);
    expect(said[0].description).toMatch(/does not answer/);
  });

  it('keeps no words and no button of the notice before it', async () => {
    // The real notices, because these take over what the one before them with the same ID had.
    vi.restoreAllMocks();
    await press(answer({ hold: 'pick' }));
    expect(toast.toasts()).toMatchObject([{ title: 'Tidying has no plan yet', action: { label: 'Open Settings' } }]);
    await press(answer({ already: true }));
    expect(toast.toasts()).toMatchObject([{ title: 'Tidying is running already' }]);
    expect(toast.toasts()[0].action).toBeUndefined();
    expect(toast.toasts()[0].description).toBeUndefined();
  });
});

describe('one run at a time', () => {
  it('starts no second one from this window', async () => {
    let finish!: (res: Response) => void;
    http.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const first = tidyNow({ show, openSettings });
    await tidyNow({ show, openSettings });
    expect(http).toHaveBeenCalledOnce();
    finish(Response.json(answer({})));
    await first;
    expect(said).toHaveLength(1);
    await press(answer({}));
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('says so when another window was faster', async () => {
    expect(await press(answer({ already: true }))).toMatchObject({ type: 'info', title: 'Tidying is running already' });
  });

  it('tells Settings when a run begins and how it ended', async () => {
    const ended = vi.fn();
    const begins = vi.fn(() => ended);
    followRuns(begins);
    await press(answer({}));
    expect(begins).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ settings: expect.objectContaining({ provider: 'claude-main' }) }), null);
  });
});

describe('the button', () => {
  const html = (button: ReactElement) => renderToStaticMarkup(<FluidProvider>{button}</FluidProvider>);
  const onClick = vi.fn();

  it('says what happens, and takes no press while tidying runs', () => {
    expect(html(<TidyNowButton tidying={false} onClick={onClick} />)).toMatch(/Tidy now/);
    const busy = html(<TidyNowButton tidying onClick={onClick} />);
    expect(busy).toMatch(/Tidying…/);
    expect(busy).toMatch(/aria-disabled="true"/);
    // It keeps the focus.
    expect(busy).not.toMatch(/ disabled=/);
    for (const tidying of [true, false]) {
      const button = TidyNowButton({ tidying, onClick });
      if (isValidElement<{ onClick: () => void }>(button)) button.props.onClick();
      expect(onClick).toHaveBeenCalledTimes(tidying ? 0 : 1);
    }
  });

  it('has its name also as an icon alone', () => {
    expect(html(<TidyNowButton tidying={false} onClick={onClick} iconOnly />)).toMatch(/aria-label="Tidy now"/);
    expect(html(<TidyNowButton tidying onClick={onClick} iconOnly />)).toMatch(/aria-label="Tidying…"/);
  });
});
