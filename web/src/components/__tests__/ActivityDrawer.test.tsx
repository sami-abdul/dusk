import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActivityDrawer } from '@/components/ActivityDrawer';
import { findAll, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { AuditEntry, DashboardSnapshot } from '@/lib/types';

const calls: string[] = [];
const entry = (id: string, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id, action: 'card_done', targetType: 'card', targetId: 'card-1', summary: `Entry ${id}`, detail: null, createdAt: '2026-12-24T08:00:00.000Z', ...over,
});
const show = (recentAudit: AuditEntry[]) => mount(() => ActivityDrawer({
  open: true,
  onClose: () => calls.push('closed'),
  onSelectCard: (id) => calls.push(`card ${id}`),
  onSelectComms: (id) => calls.push(`comms ${id}`),
  onUndo: (closed) => calls.push(`undo ${closed.map(({ id }) => id).join(' and ')}`),
  snapshot: { recentAudit, cards: [{ id: 'card-1' }], comms: [{ id: 'comms-1' }] } as DashboardSnapshot,
}));
/** What can be pressed there, the close button aside. */
const buttons = (drawer: Awaited<ReturnType<typeof show>>) =>
  findAll(drawer.view(), (el) => el.props.type === 'button' && el.props['aria-label'] !== 'Close activity drawer');
/** What each of them is called, and what a press of it does. */
const pressAll = (drawer: Awaited<ReturnType<typeof show>>) => buttons(drawer).map(({ props }) => {
  calls.length = 0;
  (props.onClick as () => void)();
  return [props['aria-label'] ?? 'the row', ...calls];
});
const closed = (...ids: string[]) => ids.map((id) => ({ id, status: 'open' as const, snoozedUntil: null, resolvedAt: null, resolutionNote: null }));

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} });
  // Half an hour beside UTC, so that a time that was not moved to this clock shows.
  vi.stubEnv('TZ', 'Asia/Kolkata');
});
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('opens the card or the conversation that an entry is about', async () => {
  const drawer = await show([entry('a'), entry('b', { action: 'comms_archive', targetType: 'comms', targetId: 'comms-1' })]);
  expect(pressAll(drawer)).toEqual([['the row', 'closed', 'card card-1'], ['the row', 'closed', 'comms comms-1']]);
});

it.each([
  ['a card that Dusk has no more', { targetId: 'card-gone' }],
  ['several cards', { action: 'batch_card_done', summary: 'Done: 3 cards' }],
  ['an issue', { action: 'tracker_close', targetType: 'tracker', targetId: 'BOOK-33' }],
])('offers nothing to press for %s', async (_what, over) => {
  expect(buttons(await show([entry('a', over)]))).toEqual([]);
});

it('takes back what closed by itself, and still opens the card', async () => {
  const drawer = await show([
    entry('a', { action: 'asked_again', summary: 'Asked again later: Pick a venue', detail: 'A newer question took its place.', closed: closed('card-1') }),
    entry('b'),
  ]);
  expect(pressAll(drawer)).toEqual([
    ['the row', 'closed', 'card card-1'],
    ['Undo: Asked again later: Pick a venue', 'closed', 'undo card-1'],
    ['the row', 'closed', 'card card-1'],
  ]);
  expect(drawer.markup()).toContain('>A newer question took its place.<');
});

it('takes back several cards in one press, and opens none of them', async () => {
  const drawer = await show([
    entry('a', { action: 'batch_asked_again', summary: 'Asked again later: 2 cards of Launch', closed: closed('card-1', 'card-2') }),
  ]);
  expect(pressAll(drawer)).toEqual([['Undo: Asked again later: 2 cards of Launch', 'closed', 'undo card-1 and card-2']]);
});

it('says on the clock of the browser until when a card sleeps', async () => {
  const markup = (await show([
    entry('a', { action: 'card_snoozed', detail: '2026-12-25T03:30:00.000Z' }),
    entry('b', { action: 't3_reply', detail: '2026-12-25T03:30:00.000Z is the time of the call' }),
  ])).markup();
  expect(markup).toContain('>Until 25 Dec, 09:00<');
  expect(markup).toContain('>2026-12-25T03:30:00.000Z is the time of the call<');
  expect(markup).toContain('24 Dec, 13:30<');
});
