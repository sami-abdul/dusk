import { describe, expect, it } from 'vitest';
import { changesBetween, isStateChanges, keepUnchanged, stateName, withChanges } from '../state-changes.js';

interface State {
  serverBootId?: string;
  snapshotSeq?: number;
  cards: { id: string; title: string }[];
  counts: { open: number };
  waitingOn?: { host: string };
  names: string[];
}

const state = (snapshotSeq: number, cards: string[], more: Partial<State> = {}): State => ({
  serverBootId: 'boot',
  snapshotSeq,
  cards: cards.map((text) => ({ id: text[0], title: text })),
  counts: { open: cards.length },
  names: ['Studio', 'Laptop'],
  ...more,
});

/** What a page has after it was sent the changes from `before` to `after`, and those changes. */
function sent(before: State, after: State) {
  const settled = keepUnchanged(before, after);
  const changes = changesBetween(before, settled);
  const read = JSON.parse(JSON.stringify(changes)) as NonNullable<typeof changes>;
  return { changes: read, page: withChanges(before, read), settled };
}

describe('what changed between two states', () => {
  it('names one card when one card changed, and leaves every other object as it is', () => {
    const before = state(1, ['a', 'b', 'c']);
    const after = state(2, ['a', 'b, changed', 'c']);
    const { changes, page, settled } = sent(before, after);
    expect(changes).toEqual({
      from: 'boot:1', to: 'boot:2', fields: { snapshotSeq: 2 }, lists: { cards: { put: [[1, { id: 'b', title: 'b, changed' }]] } },
    });
    expect(page).toEqual(after);
    expect(page.cards[0]).toBe(before.cards[0]);
    expect(page.cards[2]).toBe(before.cards[2]);
    expect(page.counts).toBe(before.counts);
    expect(settled.cards[0]).toBe(before.cards[0]);
  });

  it('keeps a list the same object when nothing in it changed', () => {
    const before = state(1, ['a', 'b']);
    const { changes, page } = sent(before, state(2, ['a', 'b']));
    expect(changes).toEqual({ from: 'boot:1', to: 'boot:2', fields: { snapshotSeq: 2 }, lists: {} });
    expect(page.cards).toBe(before.cards);
  });

  it.each([
    ['a new card in front', ['a', 'b'], ['x', 'a', 'b']],
    ['a new card in the middle and one gone', ['a', 'b', 'c'], ['a', 'x', 'c']],
    ['cards that changed places', ['a', 'b', 'c'], ['c', 'a', 'b']],
    ['a changed card that moved up', ['a', 'b', 'c'], ['c, changed', 'a', 'b']],
    ['a card that moved, one new and one gone', ['a', 'b', 'c', 'd'], ['d', 'x', 'b', 'a']],
    ['the first cards', [], ['a', 'b']],
    ['the last cards gone', ['a', 'b'], []],
  ])('leads to the same list with %s', (_what, before, after) => {
    const { page } = sent(state(1, before), state(2, after));
    expect(page).toEqual(state(2, after));
  });

  it('takes away a field that the new state does not have', () => {
    const { page } = sent(state(1, ['a'], { waitingOn: { host: 'Studio' } }), state(2, ['a']));
    expect(page).toEqual(state(2, ['a']));
    expect('waitingOn' in page).toBe(false);
  });

  it('sends a list whole when its rows have no IDs of their own', () => {
    const twice = [{ id: 'a', title: 'a' }, { id: 'a', title: 'also a' }];
    const { changes, page } = sent(state(1, ['a']), { ...state(2, []), cards: twice });
    expect(changes.fields?.cards).toEqual(twice);
    expect(page.cards).toEqual(twice);
    expect(sent(state(1, ['a']), state(2, ['a'], { names: ['Studio'] })).changes.fields?.names).toEqual(['Studio']);
  });

  it('leads to the new state from any other, whatever changed', () => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    let before = state(0, []);
    for (let n = 1; n <= 400; n++) {
      const cards = before.cards
        .filter(() => random(8) > 0)
        .map((card) => (random(6) === 0 ? `${card.id}${n}` : card.title));
      const open = [...'abcdefghijklmnopqrstuvwxyz'].filter((id) => !cards.some((text) => text[0] === id));
      for (let i = random(3); i > 0; i--) cards.splice(random(cards.length + 1), 0, open.splice(random(open.length), 1)[0]);
      if (random(4) === 0) cards.sort(() => random(3) - 1);
      const after = state(n, cards, random(3) === 0 ? { waitingOn: { host: `Laptop ${random(2)}` } } : {});
      const { page, settled } = sent(before, after);
      expect(page).toEqual(after);
      expect(settled).toEqual(after);
      before = page;
    }
  });

  it('has no changes for a state without a name', () => {
    const unnamed = { ...state(1, ['a']), serverBootId: undefined };
    expect(stateName(unnamed)).toBeNull();
    expect(changesBetween(unnamed, state(2, ['a']))).toBeNull();
    expect(changesBetween(state(1, ['a']), unnamed)).toBeNull();
  });

  it('tells changes from a whole state', () => {
    const { changes } = sent(state(1, ['a']), state(2, ['b']));
    expect(isStateChanges(changes)).toBe(true);
    for (const other of [state(1, ['a']), null, undefined, 'text', []]) expect(isStateChanges(other)).toBe(false);
  });
});
