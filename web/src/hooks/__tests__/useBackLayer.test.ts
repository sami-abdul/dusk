import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackLayers } from '@/hooks/useBackLayer';

/** A browser history with entries that carry their number, and a page before the app. */
function browser(entries = [0]) {
  let at = entries.length - 1;
  const moves: number[] = [];
  const layers = createBackLayers({
    depth: () => entries[at] ?? 0,
    push: (depth) => {
      entries.splice(at + 1);
      entries.push(depth);
      at += 1;
    },
    go: (delta) => void moves.push(delta),
  });
  /** What the browser does later with a move that was asked for. */
  const travel = () => {
    for (const delta of moves.splice(0)) {
      at += delta;
      layers.moved(false);
    }
  };
  const swipe = (instant = false) => {
    at -= 1;
    layers.moved(instant);
  };
  return { layers, entries: () => entries.slice(0, at + 1), moves, travel, swipe };
}
const settled = async () => void (await Promise.resolve());

describe('the back gesture closes one layer at a time', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('closes the panel first, then the conversation, and then leaves the page alone', async () => {
    const page = browser();
    const closed: string[] = [];
    // The app closes a layer by taking it away, as an effect does
    const drop: Record<string, () => void> = {};
    drop.conversation = page.layers.add(1, () => closed.push('conversation'));
    drop.about = page.layers.add(2, () => closed.push('about'));
    await settled();
    expect(page.entries()).toEqual([0, 1, 2]);
    page.swipe();
    drop.about!();
    await settled();
    expect(closed).toEqual(['about']);
    page.swipe();
    drop.conversation!();
    await settled();
    expect(closed).toEqual(['about', 'conversation']);
    expect(page.entries()).toEqual([0]);
    expect(page.moves).toEqual([]);
  });

  it('keeps a layer that cannot close now, and what lies under it', async () => {
    const page = browser();
    const closed: string[] = [];
    let busy = true;
    page.layers.add(1, () => closed.push('conversation'));
    page.layers.add(2, () => (busy ? false : closed.push('window')));
    await settled();
    page.swipe();
    await settled();
    expect(closed).toEqual([]);
    expect(page.entries()).toEqual([0, 1, 2]);
    busy = false;
    page.swipe();
    await settled();
    expect(closed).toEqual(['window']);
    expect(page.entries()).toEqual([0, 1]);
  });

  it('takes the entry away when a layer closes on the page, without closing the one below', async () => {
    const page = browser();
    const onBack = vi.fn();
    page.layers.add(1, onBack);
    const closeAbout = page.layers.add(2, onBack);
    await settled();
    closeAbout();
    await settled();
    expect(page.moves).toEqual([-1]);
    page.travel();
    await settled();
    expect(page.entries()).toEqual([0, 1]);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('takes two layers away in one move', async () => {
    const page = browser();
    const drops = [1, 2].map((level) => page.layers.add(level, () => {}));
    await settled();
    drops.reverse().forEach((drop) => drop());
    await settled();
    expect(page.moves).toEqual([-2]);
    page.travel();
    expect(page.entries()).toEqual([0]);
  });

  it('keeps the entry when one layer takes the place of another', async () => {
    const page = browser();
    const drop = page.layers.add(1, () => {});
    await settled();
    drop();
    page.layers.add(1, () => {});
    await settled();
    expect(page.moves).toEqual([]);
    expect(page.entries()).toEqual([0, 1]);
  });

  it('puts a layer that opened later under a higher one', async () => {
    const page = browser();
    const closed: string[] = [];
    page.layers.add(2, () => closed.push('about'));
    page.layers.add(1, () => closed.push('conversation'));
    await settled();
    page.swipe();
    expect(closed).toEqual(['about']);
  });

  it('finds the entries that a reload left over', async () => {
    const page = browser([0, 1, 2]);
    page.layers.add(1, () => {});
    await settled();
    expect(page.moves).toEqual([-1]);
    page.travel();
    expect(page.entries()).toEqual([0, 1]);
  });

  it('goes on when a browser never reports a move', async () => {
    const page = browser();
    const drop = page.layers.add(1, () => {});
    await settled();
    drop();
    await settled();
    page.moves.splice(0);
    page.layers.add(1, () => {});
    await settled();
    expect(page.entries()).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(1_500);
    page.layers.add(2, () => {});
    await settled();
    expect(page.entries()).toEqual([0, 1, 2]);
  });

  it('says that the browser slid the page by itself', async () => {
    const page = browser();
    const onBack = vi.fn();
    page.layers.add(1, onBack);
    await settled();
    page.swipe(true);
    expect(onBack).toHaveBeenCalledWith(true);
  });
});
