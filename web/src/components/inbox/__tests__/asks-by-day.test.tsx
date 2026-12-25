import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupOpenCards, sortOpenCards } from '@dusk/shared';
import { useDayClock } from '@/hooks/useDayClock';
import { useSteadyPlaces } from '@/hooks/useSteadyPlaces';
import type { InboxCard } from '@/lib/types';

const makeCard = (id: string, day: string, at: string | null = null): InboxCard => ({
  id,
  fingerprint: `fp-${id}`,
  kind: 'decision',
  workspace: 'alpha',
  priority: 'normal',
  basePriority: 'normal',
  score: 50,
  status: 'open',
  title: id,
  summary: id,
  body: '',
  recommendedDefault: null,
  defaultDeadlinePkt: null,
  dueAt: null,
  reversibleDefault: false,
  items: [{
    ask: id,
    defaultAction: '',
    reversible: false,
    deadlinePkt: null,
    needed: { day, at, is: 'by', quote: day, messageId: 'm1', saidBy: 'person' },
  }],
  threadId: null,
  threadTitle: null,
  threadLink: null,
  sourceRef: null,
  sender: null,
  channel: null,
  buriedTurns: 0,
  askCreatedAt: '2026-12-24T08:00:00.000Z',
  snoozedUntil: null,
  resolvedAt: null,
  resolutionNote: null,
  appliedRuleIds: [],
  metadata: {},
  updatedAt: '2026-12-24T08:00:00.000Z',
});

describe('midnight clock rollover and steady places in the queue', () => {
  let root: Root | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const CARDS = [makeCard('dec25', '2026-12-25'), makeCard('dec26', '2026-12-26')];
  let clock = 0;
  let sections: string[] = [];
  /** The cards as the rows show them, from top to bottom. */
  let rows: InboxCard[] = [];
  let hand!: (at: number | null) => void;
  function List({ cards, intervalMs }: { cards: InboxCard[]; intervalMs: number }) {
    const nowMs = useDayClock(intervalMs);
    const { nowMs: steadyMs, asPlaced, asItIs, onHand } = useSteadyPlaces(cards, nowMs);
    [clock, hand] = [nowMs, onHand];
    const placed = sortOpenCards(cards.map(asPlaced), steadyMs);
    sections = groupOpenCards(placed, steadyMs).map((s) => s.id);
    rows = placed.map(asItIs);
    return null;
  }
  const show = (cards: InboxCard[], intervalMs = 30_000) => act(async () => root!.render(<List cards={cards} intervalMs={intervalMs} />));

  /** The list 90 seconds before midnight, with a clock that ticks every `intervalMs`. */
  async function open(intervalMs: number) {
    vi.setSystemTime(new Date(2026, 11, 24, 23, 58, 30));
    root = createRoot({
      nodeType: 1, tagName: 'DIV', ownerDocument: document, addEventListener() {},
    } as unknown as HTMLElement);
    await show(CARDS, intervalMs);
    expect(sections).toEqual(['tomorrow', 'day:2026-12-26']);
  }
  const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
  /** The hand leaves, and the press of a finger has landed. */
  const leave = async () => {
    await act(async () => hand(null));
    await pass(500);
  };

  it('moves the cards of the new day up at midnight, by a timer of its own', async () => {
    // So long that only the timer for midnight can do it.
    await open(3_600_000);
    await pass(95_000);
    expect(clock).toBeGreaterThanOrEqual(new Date(2026, 11, 25).getTime());
    expect(sections).toEqual(['today', 'tomorrow']);
  });

  it('moves no row under a hand at midnight, and does it once the hand leaves', async () => {
    await open(30_000);
    await pass(60_000);
    await act(async () => hand(Date.now()));
    await pass(60_000);
    expect(clock).toBeGreaterThanOrEqual(new Date(2026, 11, 25).getTime());
    expect(sections).toEqual(['tomorrow', 'day:2026-12-26']);
    await leave();
    expect(sections).toEqual(['today', 'tomorrow']);
  });

  it('keeps the place of a card that gets another day under a hand, with all else as it is now, until the press has landed', async () => {
    await open(30_000);
    await act(async () => hand(Date.now()));
    const moved = [makeCard('dec25', '2026-12-29'), CARDS[1], makeCard('new', '2026-12-25', '2026-12-25T04:00:00.000Z')];
    await show(moved);
    expect(sections).toEqual(['tomorrow', 'day:2026-12-26']);
    expect(rows).toEqual([moved[2], moved[0], moved[1]]);
    await act(async () => hand(null));
    await pass(400);
    // A pointer that comes back within that time has never left.
    await act(async () => hand(Date.now()));
    await pass(400);
    expect(rows).toEqual([moved[2], moved[0], moved[1]]);
    await leave();
    expect(sections).toEqual(['tomorrow', 'day:2026-12-26', 'day:2026-12-29']);
    expect(rows).toEqual([moved[2], moved[1], moved[0]]);
    // Nobody is there, so the next one moves at once.
    await show([CARDS[0], CARDS[1]]);
    expect(rows).toEqual(CARDS);
  });

  it('goes on after two minutes under a pointer or a focus that was left there for the night', async () => {
    await open(30_000);
    await act(async () => hand(Date.now()));
    await pass(100_000);
    expect(sections).toEqual(['tomorrow', 'day:2026-12-26']);
    await pass(60_000);
    expect(sections).toEqual(['today', 'tomorrow']);
  });
});
