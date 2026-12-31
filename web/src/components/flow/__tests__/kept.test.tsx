import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowPoint } from '@dusk/shared';
import { placeList, questionOf } from '@dusk/shared/flow';
import { flowShop } from '../../../../../packages/shared/src/__tests__/fixtures/flow-shop';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { fieldOf, noteNow, useNotesOn, writeNote } from '@/lib/flow-sending';
import { useKept, type Kept } from '../FlowCard';

const NOW = Date.parse('2027-03-02T10:00:00Z');
const ID = 'cart-12';
/** The shop, in which one point changed or went. */
const listWith = (change: (point: FlowPoint) => FlowPoint | null = (point) => point) => {
  const shop = flowShop(NOW);
  return placeList({ ...shop, points: shop.points.flatMap((point) => (point.id === ID ? change(point) ?? [] : point)) });
};
const other = (id: string, question: string) => listWith((point) => ({ ...point, ask: { ...point.ask!, id, question } }));
const red = listWith(({ ask: _, ...point }) => point);
const late = listWith(({ ask: _, ...point }) => ({ ...point, why: { reason: 'Waits for another change' } }));

const RED = `entry:${ID}?Tests%20are%20red`;
let root: Root;
let kept: Kept | null;
let notes: ReturnType<typeof useNotesOn>;
function Card({ list, chosen }: { list: ReturnType<typeof listWith>; chosen: string | null }) {
  kept = useKept(chosen, chosen === null ? undefined : list.entries.get(chosen), list);
  notes = useNotesOn(ID);
  return null;
}
const show = (list = listWith(), chosen: string | null = ID) => act(async () => root.render(<Card list={list} chosen={chosen} />));
const type = (key: string, words: string, entry?: string) => act(async () => writeNote(key, words, entry));
const asks = () => (kept ? questionOf(kept.entry, kept.list)?.question : undefined);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('the question of an open card', () => {
  it('is the new one at once while nothing is typed', async () => {
    await show();
    await show(other('ask-50', 'Who gets the bill?'));
    expect([kept!.held, asks()]).toEqual([null, 'Who gets the bill?']);
    await show(listWith(() => null));
    expect(kept).toBeNull();
  });

  it.each([
    ['another question', other('ask-50', 'Who gets the bill?'), 'ask:ask-50?'],
    ['the same question in other words', other('ask-12', 'Who gets the bill?'), 'ask:ask-12?'],
    ['no question of an agent any more', red, RED],
  ])('stays while something is typed for it, and the list brings %s', async (_, next, place) => {
    await show();
    await type('ask:ask-12?', 'Send a co');
    await show(next);
    expect([kept!.held, asks()]).toEqual(['changed', 'Whose address is on the bill?']);
    await type('ask:ask-12?', 'Send a copy.');
    expect(kept!.held).toBe('changed');
    // It shows the question as it is now, with the words in its field
    await act(async () => kept!.showNow());
    expect([kept!.held, asks()]).toEqual([null, questionOf(next.entries.get(ID)!, next)!.question]);
    expect(noteNow(place)).toBe('Send a copy.');
    expect(place === 'ask:ask-12?' ? '' : noteNow('ask:ask-12?')).toBe('');
  });

  it('stays also when only the reason is another one', async () => {
    await show(red);
    await type(RED, 'Wait.');
    await show(late);
    expect([kept!.held, kept!.entry.why!.reason]).toEqual(['changed', 'Tests are red']);
    await act(async () => kept!.showNow());
    expect([kept!.held, kept!.entry.why!.reason, noteNow(RED), noteNow(fieldOf({ entry: ID, reason: 'Waits for another change' }))]).toEqual([null, 'Waits for another change', '', 'Wait.']);
  });

  it('gives way to the new one once nothing is typed any more', async () => {
    await show();
    await type('ask:ask-12?', 'Send');
    await show(other('ask-50', 'Who gets the bill?'));
    await type('ask:ask-12?', '');
    expect([kept!.held, asks()]).toEqual([null, 'Who gets the bill?']);
  });

  it('stays with its field when its entry goes, also while all of it is typed anew', async () => {
    await show();
    await type('ask:ask-12?', 'Send');
    await show(listWith(() => null));
    expect(kept!.held).toBe('gone');
    await type('ask:ask-12?', '');
    await show(listWith(() => null));
    expect(kept!.held).toBe('gone');
    await show();
    expect(kept!.held).toBeNull();
  });

  it('leaves the words with the old question when the card closes, and shows them beside the new one', async () => {
    await show();
    await type('ask:ask-12?', 'Send a copy.', ID);
    const next = other('ask-50', 'Who gets the bill?');
    await show(next);
    await show(next, null);
    expect([noteNow('ask:ask-12?'), noteNow('ask:ask-50?')]).toEqual(['Send a copy.', '']);
    expect(notes).toEqual([{ field: 'ask:ask-12?', note: 'Send a copy.' }]);
  });

  it('is the same when only the thread behind the name is another one', async () => {
    const [before, after] = ['one', 'two'].map((id) => placeList({ ...flowShop(NOW), threads: [{ name: 'lead', id }] }));
    await show(before);
    await type('ask:ask-12?', 'Send');
    await show(after);
    expect(kept!.held).toBeNull();
    // Nor when the list names nobody for a while. The card says so by itself
    await show(placeList({ ...flowShop(NOW), threads: [] }));
    expect(kept!.held).toBeNull();
    await show(after);
    expect(kept!.held).toBeNull();
    await show(placeList({ ...flowShop(NOW), threads: [{ name: 'night', id: 'two' }] }));
    expect(kept!.held).toBe('changed');
  });

  it('is another one when a new list names somebody else, also after one that named nobody', async () => {
    const to = (...names: string[]) => placeList({ ...flowShop(NOW), threads: names.map((name) => ({ name, id: name })) });
    await show(to('lead'));
    await type('ask:ask-12?', 'Send');
    await show(to());
    expect(kept!.held).toBeNull();
    await show(to('night'));
    expect(kept!.held).toBe('changed');
    await act(async () => kept!.showNow());
    expect(kept!.held).toBeNull();
  });
});
