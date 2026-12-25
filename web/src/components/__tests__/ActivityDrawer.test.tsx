import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActivityDrawer } from '@/components/ActivityDrawer';
import { findAll, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { AuditEntry, DashboardSnapshot } from '@/lib/types';

const calls: string[] = [];
const entry = (id: string, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id, action: 'card_done', targetType: 'card', targetId: 'card-1', summary: `Entry ${id}`, detail: null, createdAt: '2026-12-24T08:00:00.000Z', ...over,
});
const show = (
  recentAudit: AuditEntry[],
  opts: {
    comms?: Partial<DashboardSnapshot['comms'][number]>[];
    onUndoComms?: (id: string) => void | Promise<void>;
  } = {}
) => mount(() => ActivityDrawer({
  open: true,
  onClose: () => calls.push('closed'),
  onSelectCard: (id) => calls.push(`card ${id}`),
  onSelectComms: (id) => calls.push(`comms ${id}`),
  onUndoComms: opts.onUndoComms,
  snapshot: {
    recentAudit,
    cards: [{ id: 'card-1' }],
    comms: opts.comms ?? [{ id: 'comms-1' }],
  } as DashboardSnapshot,
}));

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
  for (const row of findAll(drawer.view(), (el) => el.type === 'button' && !el.props['aria-label'])) (row.props.onClick as () => void)();
  expect(calls).toEqual(['closed', 'card card-1', 'closed', 'comms comms-1']);
});

it.each([
  ['a card that Dusk has no more', { targetId: 'card-gone' }],
  ['several cards', { action: 'batch_card_done', summary: 'Done: 3 cards' }],
  ['an issue', { action: 'tracker_close', targetType: 'tracker', targetId: 'BOOK-33' }],
])('offers nothing to press for %s', async (_what, over) => {
  const drawer = await show([entry('a', over)]);
  expect(findAll(drawer.view(), (el) => el.type === 'button').map((el) => el.props['aria-label'])).toEqual(['Close activity drawer']);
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

it('offers a sibling Undo button for plan-cleared comms rows still waiting as resolved_by_reconciler', async () => {
  const undone: string[] = [];
  const clearedEntry = entry('c1', {
    action: 'comms_turn_cleared',
    targetType: 'comms',
    targetId: 'comms-1',
    summary: 'Dana Reyes: Lee only says the post is live.',
    detail: 'WhatsApp',
  });
  const drawer = await show([clearedEntry], {
    comms: [{ id: 'comms-1', direction: 'inbound', state: 'waiting', waitReason: 'resolved_by_reconciler' }],
    onUndoComms: (id) => { undone.push(id); },
  });
  const undoBtn = findAll(drawer.view(), (el) => el.type === 'button' && el.props['data-undo-comms'] === 'comms-1');
  expect(undoBtn).toHaveLength(1);
  await (undoBtn[0].props.onClick as () => Promise<void>)();
  expect(undone).toEqual(['comms-1']);
  expect(calls).toEqual([]);

  // Once the row is back to needs_reply, Undo disappears.
  const after = await show([clearedEntry], {
    comms: [{ id: 'comms-1', direction: 'inbound', state: 'needs_reply', waitReason: null }],
    onUndoComms: (id) => { undone.push(id); },
  });
  expect(findAll(after.view(), (el) => el.type === 'button' && el.props['data-undo-comms'] === 'comms-1')).toHaveLength(0);
});
