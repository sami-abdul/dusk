import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupOpenCards, sortOpenCards } from '@dusk/shared';
import { useDayClock } from '@/hooks/useDayClock';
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

describe('midnight clock rollover and steady queue clock', () => {
  let root: Root | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const target = new EventTarget();
    vi.stubGlobal('window', Object.assign(target, {
      HTMLIFrameElement: class {},
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    }));
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('advances across local midnight on its own and holds queue order steady while interacting', async () => {
    // Set clock 90 seconds before local midnight so we do not depend on the 30s interval alone.
    const localBeforeMidnight = new Date(2026, 11, 24, 23, 58, 30, 0);
    vi.setSystemTime(localBeforeMidnight);

    const cards = [
      makeCard('dec25', '2026-12-25'),
      makeCard('dec26', '2026-12-26'),
    ];

    let observedClock = 0;
    let observedSections: string[] = [];
    let setHeld!: (held: boolean) => void;

    function Harness() {
      const nowMs = useDayClock(3_600_000); // long interval so ONLY the midnight timer drives rollover
      const [held, setHeldState] = useState(false);
      setHeld = setHeldState;
      const [queueNowMs, setQueueNowMs] = useState(nowMs);
      if (!held && queueNowMs !== nowMs) setQueueNowMs(nowMs);
      observedClock = nowMs;
      observedSections = groupOpenCards(sortOpenCards(cards, queueNowMs), queueNowMs).map((s) => s.id);
      return null;
    }

    root = createRoot({
      nodeType: 1, tagName: 'DIV', ownerDocument: document, addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root!.render(<Harness />));

    // Before midnight: Dec 25 is Tomorrow, Dec 26 is day:2026-12-26.
    expect(observedSections).toEqual(['tomorrow', 'day:2026-12-26']);

    // Hold the queue as if the pointer or focus is inside it when midnight passes.
    await act(async () => setHeld(true));
    await act(async () => {
      vi.advanceTimersByTime(95_000);
    });
    // The page clock has crossed midnight into Dec 25, but the held queue has NOT jumped yet!
    expect(observedClock).toBeGreaterThanOrEqual(new Date(2026, 11, 25, 0, 0, 0, 0).getTime());
    expect(observedSections).toEqual(['tomorrow', 'day:2026-12-26']);

    // The moment pointer/focus leaves the queue, Dec 25 moves up to Today and Dec 26 to Tomorrow.
    await act(async () => setHeld(false));
    expect(observedSections).toEqual(['today', 'tomorrow']);
  });
});
