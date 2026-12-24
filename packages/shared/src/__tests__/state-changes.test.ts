import { describe, expect, it } from 'vitest';
import { isStateChanges, StateLog, stateName, withChanges, type StateChanges } from '../state-changes.js';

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

/** What a page with the state of this name is sent, as it reads it. */
const read = (log: StateLog<State>, name: unknown) => JSON.parse(JSON.stringify(log.since(name))) as StateChanges;

/** What a page with the state `before` has after `later` came one after the other, and what it was sent for that. */
function sent(before: State, ...later: State[]) {
  const log = new StateLog<State>();
  log.settle(before);
  const settled = later.map((state) => log.settle(state)).at(-1)!;
  const changes = read(log, stateName(before));
  return { changes, page: withChanges(before, changes), settled };
}

describe('what changed since a state', () => {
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

  it('is only what the page still needs, however many states came between', () => {
    const states = Array.from({ length: 300 }, (_, i) => state(i + 2, ['a', `b, change ${i}`, 'c', ...(i === 100 ? ['x'] : [])]));
    const { changes, page } = sent(state(1, ['a', 'b', 'c']), ...states);
    expect(changes.lists).toEqual({ cards: { put: [[1, { id: 'b', title: 'b, change 299' }]], gone: ['x'] } });
    expect(page).toEqual(states.at(-1));
  });

  it.each([
    ['went and came back', [['a', 'c'], ['a', 'b', 'c']]],
    ['came back in another place', [['a', 'c'], ['b', 'a', 'c']]],
    ['changed and changed back', [['a', 'b, changed', 'c'], ['a', 'b', 'c']]],
    ['changed places twice', [['b', 'a', 'c'], ['a', 'b', 'c'], ['c', 'a', 'b']]],
    ['were all gone for a moment', [[], ['a', 'b', 'c']]],
  ])('leads every page to the same list when cards %s', (_what, later) => {
    const states = [['a', 'b', 'c'], ...later].map((cards, i) => state(i + 1, cards));
    for (let had = 0; had < states.length - 1; had++) {
      const log = new StateLog<State>();
      for (const one of states) log.settle(one);
      expect(withChanges(states[had], read(log, `boot:${had + 1}`))).toEqual(states.at(-1));
    }
  });

  it('leads to the newest state from any earlier one, whatever changed', () => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const log = new StateLog<State>();
    const pages = [state(1, [])];
    log.settle(pages[0]);
    for (let n = 2; n <= 400; n++) {
      const cards = pages.at(-1)!.cards
        .filter(() => random(8) > 0)
        .map((card) => (random(6) === 0 ? `${card.id}${n}` : card.title));
      const open = [...'abcdefghijklmnopqrstuvwxyz'].filter((id) => !cards.some((text) => text[0] === id));
      for (let i = random(3); i > 0; i--) cards.splice(random(cards.length + 1), 0, open.splice(random(open.length), 1)[0]);
      if (random(4) === 0) cards.sort(() => random(3) - 1);
      const after = state(n, random(40) === 0 ? [] : cards, random(3) === 0 ? { waitingOn: { host: `Laptop ${random(2)}` } } : {});
      // Now and then two cards of one ID, so the list goes whole
      if (random(30) === 0) after.cards.push(...after.cards.slice(0, 1));
      expect(log.settle(after)).toEqual(after);
      for (const page of [pages.at(-1)!, pages[random(pages.length)], pages[0]]) {
        expect(withChanges(page, read(log, stateName(page)))).toEqual(after);
      }
      pages.push(withChanges(pages.at(-1)!, read(log, stateName(pages.at(-1)!))));
    }
  });

  it('sends a list whole to a page from before the cards that went were let go', () => {
    const log = new StateLog<State>();
    const many = Array.from({ length: 900 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    const at = (n: number) => state(n, [...many.slice(n * 10), 'z']);
    for (let n = 1; n <= 70; n++) log.settle(at(n));
    const early = read(log, 'boot:5');
    expect(early.fields?.cards).toHaveLength(201);
    expect(withChanges(at(5), early)).toEqual(at(70));
    const late = read(log, 'boot:65');
    expect(late.lists?.cards).toEqual({ put: [], gone: many.slice(650, 700) });
    expect(withChanges(at(65), late)).toEqual(at(70));
  });

  it('gives the newest state for one that was made before it', () => {
    const log = new StateLog<State>();
    log.settle(state(1, ['a']));
    const newest = log.settle(state(3, ['a', 'b']));
    expect(log.settle(state(2, ['a', 'x']))).toBe(newest);
    expect(read(log, 'boot:1').lists?.cards).toEqual({ put: [[1, { id: 'b', title: 'b' }]] });
  });

  it.each(['boot:2', 'boot:6', 'other:4', 'boot:', 'boot:NaN', 'boot:4x', ' boot:4', '4', '', null, undefined, 4, ['boot:4']])(
    'knows nothing for a page that names %j', (name) => {
      const log = new StateLog<State>();
      for (const seq of [3, 4, 5]) log.settle(state(seq, ['a']));
      expect(log.since(name)).toBeNull();
      for (const known of ['boot:3', 'boot:4', 'boot:5']) expect(log.since(known)).toMatchObject({ from: known, to: 'boot:5' });
    }
  );

  it('starts anew with another start of the server, and once everything was forgotten', () => {
    const log = new StateLog<State>();
    log.settle(state(8, ['a']));
    log.settle(state(1, ['b'], { serverBootId: 'next' }));
    expect(log.since('boot:8')).toBeNull();
    expect(log.since('next:1')).toMatchObject({ fields: {}, lists: {} });
    log.forget();
    expect([log.latest, log.since('next:1')]).toEqual([null, null]);
    log.settle(state(5, ['b'], { serverBootId: 'next' }));
    expect(log.since('next:1')).toBeNull();
  });

  it('has no changes for a state without a name', () => {
    const log = new StateLog<State>();
    const unnamed = { ...state(1, ['a']), serverBootId: undefined };
    expect(stateName(unnamed)).toBeNull();
    expect(log.settle(unnamed)).toBe(unnamed);
    expect(log.since('undefined:1')).toBeNull();
    log.settle(state(2, ['a']));
    log.settle({ ...state(3, ['b']), snapshotSeq: undefined });
    expect(log.since('boot:2')).toBeNull();
  });

  it('tells changes from a whole state', () => {
    expect(isStateChanges(sent(state(1, ['a']), state(2, ['b'])).changes)).toBe(true);
    for (const other of [state(1, ['a']), null, undefined, 'text', []]) expect(isStateChanges(other)).toBe(false);
  });
});
