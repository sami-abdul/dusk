import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxCard, NeedsOperatorItem } from '@/lib/types';
import { buildRowModels } from '../logic';
import { useWaitingRows, type WaitingRows } from '../useWaitingRows';

const hand = vi.hoisted(() => ({ here: false, menu: false, gone: () => undefined as void }));
vi.mock('@/lib/hand', () => ({
  hasOpenMenu: () => hand.menu,
  watchHand: (_part: unknown, gone: () => void) => {
    hand.gone = gone;
    return { here: () => hand.here, stop() {} };
  },
}));

const AT = '2026-12-24T10:00:05.000Z';
const words = { choice: 'override', text: 'accept on all', answeredAt: AT, by: 'words' };
const tuesday = { day: '2026-12-29', at: null, is: 'by', quote: 'Move to Tuesday next week.', messageId: 'message-1', saidBy: 'person' } as const;
/** Three items, with the answers that stand under some by now, and the move of the second one. */
const rows = (items: Record<number, object> = {}, needed?: NeedsOperatorItem['needed']) => buildRowModels({
  id: 'card-1', status: 'open', kind: 'decision', askMessageId: 'ask-1',
  items: ['Which provider?', 'Which day?', 'Which price?'].map((ask, index) => ({
    ask, defaultAction: 'Use the first one', hasDefault: true, reversible: true, deadlinePkt: null, ...(index === 1 && needed && { needed, deadlineAt: '2026-12-29T18:59:59.000Z' }),
  })),
  metadata: { answeredDecisions: { askMessageId: 'ask-1', items, revisions: Object.fromEntries(Object.keys(items).map((index) => [index, AT])) } },
} as unknown as InboxCard);

describe('the rows that the words of the person change', () => {
  /** Whether the caret stands in the field of one of the rows, or the keyboard is at any of its buttons. */
  let typing = false;
  let picked = false;
  /** The questions that share the default whose button the keyboard is at. */
  let shared: number[] = [];
  let waiting: WaitingRows;
  let root: Root;
  const panel = { current: Object.assign(new EventTarget(), {
    matches: () => false, querySelector: (what: string) => ((what === 'textarea:focus' && typing) || (what === ':focus-visible' && picked) ? {}
      : (what === '[data-shared-default]:focus-within' && shared.length > 0) || shared.some((index) => what === `[data-shared-default][data-for~="${index}"]`) ? { matches: () => false, querySelector: () => ({}) } : null),
  }) as unknown as HTMLElement };
  function Panel({ now, kept }: { now: ReturnType<typeof rows>; kept?: InboxCard['keptBy'] }) {
    waiting = useWaitingRows('card-1', now, panel, kept);
    return null;
  }
  const receive = (now: ReturnType<typeof rows>, kept?: InboxCard['keptBy']) => act(async () => root.render(createElement(Panel, { now, kept })));
  const moved = (now: ReturnType<typeof rows>) => waiting.shown(now[1]).moved?.day;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, matchMedia: () => ({ matches: true }) }));
    vi.stubGlobal('document', { hasFocus: () => true });
    typing = picked = hand.here = hand.menu = false;
    shared = [];
    root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
    await receive(rows());
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('change at once when nobody is there', async () => {
    const now = rows({ 0: words }, tuesday);
    await receive(now);
    expect([...waiting.settled, ...waiting.moves]).toEqual([]);
    expect(moved(now)).toBe('2026-12-29');
  });

  it('wait while the keyboard is at the default that they share with others', async () => {
    shared = [0, 1];
    await receive(rows({ 0: words, 2: words }));
    expect([...waiting.settled]).toEqual([0]);
    shared = [];
    await receive(rows({ 0: words, 2: words }));
    expect([...waiting.settled]).toEqual([]);
  });

  it('open again only once the keyboard has left a default that others share', async () => {
    await receive(rows({ 2: words }));
    shared = [0, 1];
    await receive(rows());
    expect([...waiting.opened.keys()]).toEqual([2]);
    shared = [];
    await receive(rows());
    expect([...waiting.opened.keys()]).toEqual([]);
  });

  it('wait for as long as somebody types in any of them, also in one below', async () => {
    typing = true;
    const now = rows({ 0: words }, tuesday);
    await receive(now);
    expect([[...waiting.settled], [...waiting.moves]]).toEqual([[0], [1]]);
    expect(moved(now)).toBeUndefined();
    expect(waiting.shown(now[1]).deadline.deadlineAt).toBeNull();
    // Later words open the first one again. It never folded.
    await receive(rows({}, tuesday));
    expect([...waiting.settled, ...waiting.opened.keys()]).toEqual([]);
    await receive(now);

    typing = false;
    await act(async () => {
      panel.current.dispatchEvent(new Event('focusout'));
      vi.runAllTimers();
    });
    expect([...waiting.settled, ...waiting.moves]).toEqual([]);
    expect(moved(now)).toBe('2026-12-29');
  });

  it('show another day once the hand has gone, and the old one at once after Undo', async () => {
    hand.here = true;
    const now = rows({}, tuesday);
    await receive(now);
    expect(moved(now)).toBeUndefined();
    hand.here = false;
    await act(async () => hand.gone());
    expect(moved(now)).toBe('2026-12-29');

    hand.here = true;
    await receive(rows());
    expect(moved(rows())).toBe('2026-12-29');
    await receive(now);
    waiting.movesNow(1);
    await receive(rows());
    expect(moved(rows())).toBeUndefined();
    expect(waiting.moves.size).toBe(0);
  });

  it('wait for a menu of a row to close, which hangs outside of the panel', async () => {
    hand.menu = true;
    const now = rows({ 0: words }, tuesday);
    await receive(now);
    expect([[...waiting.settled], moved(now)]).toEqual([[0], undefined]);
    hand.menu = false;
    await receive(rows({ 0: words }, tuesday));
    expect([[...waiting.settled], moved(now)]).toEqual([[], '2026-12-29']);
  });

  it('know whether somebody is at the questions, and take what a tap leaves behind for nobody', () => {
    expect(waiting.isThere()).toBe(false);
    for (const at of [() => (hand.here = true), () => (hand.menu = true), () => (typing = true), () => (picked = true)]) {
      at();
      expect(waiting.isThere()).toBe(true);
      typing = picked = hand.here = hand.menu = false;
    }
    // The focus that stays on a button after a tap is not one that shows.
    expect(waiting.isThere()).toBe(false);
  });

  it('show the day of a "Not now" with the press on it, also below the pointer', async () => {
    hand.here = true;
    const now = rows({}, { ...tuesday, is: 'from', quote: '', messageId: null });
    await receive(now);
    expect([moved(now), waiting.moves.size]).toEqual(['2026-12-29', 0]);
  });

  it('have the line above them that says why the card is still open come and go only once the hand has gone, and go at once after Undo', async () => {
    const kept = { messageId: 'message-1', quote: 'Move it to Tuesday.' };
    hand.here = true;
    await receive(rows(), kept);
    expect(waiting.kept).toBeUndefined();
    hand.here = false;
    await act(async () => hand.gone());
    expect(waiting.kept).toEqual(kept);

    hand.here = true;
    await receive(rows());
    expect(waiting.kept).toEqual(kept);
    await receive(rows(), kept);
    waiting.movesNow(null);
    await receive(rows());
    expect(waiting.kept).toBeUndefined();
  });

  it('keeps "Kept open" from coming or going under the hand after a refused Undo', async () => {
    const first = { messageId: 'message-1', quote: 'Move it to Tuesday.' };
    const second = { messageId: 'message-2', quote: 'Put it off until Friday.' };
    await receive(rows(), first);
    expect(waiting.kept).toEqual(first);

    // Undo is pressed while the hand is on the panel, then refused by the server.
    hand.here = true;
    const stop = waiting.movesNow(null);
    stop();

    // A later sync that clears or replaces "Kept open" must wait until the hand leaves.
    await receive(rows(), undefined);
    expect(waiting.kept).toEqual(first);
    await receive(rows(), second);
    expect(waiting.kept).toEqual(first);

    // Once the hand leaves it clears, and a later "Kept open" still waits when the hand is back.
    await receive(rows(), undefined);
    hand.here = false;
    await act(async () => hand.gone());
    expect(waiting.kept).toBeUndefined();

    hand.here = true;
    await receive(rows(), second);
    expect(waiting.kept).toBeUndefined();
    hand.here = false;
    await act(async () => hand.gone());
    expect(waiting.kept).toEqual(second);
  });

  it('never lets an Undo of "Kept open" bring a new one in under the hand when none was shown', async () => {
    const second = { messageId: 'message-2', quote: 'Put it off until Friday.' };
    hand.here = true;
    waiting.movesNow(null);
    await receive(rows(), second);
    expect(waiting.kept).toBeUndefined();
  });

  it('keeps a row day steady under the hand after a refused Undo, while a duplicate skip does not cancel an active one', async () => {
    const friday = { day: '2026-12-31', at: null, is: 'by', quote: 'Move to Friday.', messageId: 'message-2', saidBy: 'person' } as const;
    const now = rows({}, tuesday);
    await receive(now);
    expect(moved(now)).toBe('2026-12-29');

    hand.here = true;
    const stop = waiting.movesNow(1);
    stop();
    const later = rows({}, friday);
    await receive(later);
    expect(moved(later)).toBe('2026-12-29');
    expect(waiting.moves.has(1)).toBe(true);

    // A duplicate click that cancels itself does not drop the in-flight Undo.
    await receive(now);
    const active = waiting.movesNow(1);
    const duplicate = waiting.movesNow(1);
    duplicate();
    await receive(rows());
    expect(moved(rows())).toBeUndefined();
    expect(waiting.moves.size).toBe(0);
    active();
  });
});
