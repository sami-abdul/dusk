import { expect } from 'vitest';
import { extractDecisionProgress } from '../../services/decisions.js';
import type { Store } from '../../db.js';
import type { InboxCard } from '../../types.js';
import { dayIn } from './answers.js';

export const original = ['Answer the offer of the printer', 'Sign the lease', 'Book the stand at the fair'];
const [offer, lease, stand] = original;
export const movedTo = dayIn(9);
export const queuedReply = `1. Done.\n2. Move to ${movedTo}.`;
export const changedLists = [
  { name: 'changed order', second: [...original].reverse() },
  { name: 'one fewer item', second: original.slice(1) },
];

export function checkLater(store: Store, repeat: InboxCard, status: 'snoozed' | 'open') {
  const cards = [...store.listCards('open'), ...store.listCards('snoozed')].filter((card) => card.threadId === repeat.threadId);
  expect.soft(cards.map((card) => [card.id, card.askMessageId, card.status])).toEqual([[repeat.id, repeat.askMessageId, status]]);
  expect.soft(cards[0]?.items.find((item) => item.ask === lease)?.needed?.day).toBe(movedTo);
}

const order = [lease, offer, stand];
const more = [...original, 'Pick a colour'];
const changes = [
  { name: 'same', second: original }, { name: 'order', second: order },
  { name: 'one more', second: more }, { name: 'one fewer', second: [lease, stand] },
  { name: 'approval', second: original },
  { name: 'another turn while queued', second: order, only: true },
  { name: 'new item', second: more, only: true },
  { name: 'changed after closing', second: order, state: 'done', only: true },
  ...['done', 'hidden', 'snoozed'].flatMap((state) => [
    { name: state, state, second: original },
    { name: state + ' with a new item', state, second: more, only: true },
  ]),
];
export const repeats = changes.flatMap(({ name, second, state, only }) =>
  ['steps', 'together', 'restart'].map((when) => ({
    name, when, second, state, third: only ? [] : second.length === 2 ? [stand] : [offer, stand],
    // As before, a repeat read on its own can open a card that was marked done.
    reopened: state === 'done' && second === original && when === 'steps',
  })));

/** Check the whole list, including the day and the answer against the item they belong to. */
export function checkRepeat({ state, when, second, third, reopened }: typeof repeats[number], cards: InboxCard[],
  reader: 'local' | 'linked', alerts: readonly (string | null)[], repeatId: string, latest: string) {
  const rows = (card: InboxCard) => {
    const { items } = extractDecisionProgress(card);
    return card.items.map(({ ask, needed }, i) => [ask, items[i]?.text, needed?.day]);
  };
  const open = cards.filter((card) => card.status === 'open').sort((a, b) => a.askCreatedAt!.localeCompare(b.askCreatedAt!));
  const answered = (list: string[]) => list.map((ask) => [ask, ask === offer ? 'Done.' : undefined, ask === lease ? movedTo : undefined]);
  const changesCard = state && second !== original;
  const showRepeat = !state || reopened || changesCard;
  const expected = showRepeat ? [answered(second)] : [];
  if (third.length) expected.push(third.map((ask) => [ask, undefined, undefined]));
  expect(open.map(rows)).toEqual(expected);
  if (state && !reopened) {
    // On a linked thread a newer question can close a card in Later, as it did before.
    const closed = state === 'snoozed' && reader === 'linked' && (changesCard || when !== 'steps');
    expect(cards.filter((card) => card.status === (closed ? 'done' : state)).map(rows)).toEqual([answered(original)]);
  }
  const rings = reopened || changesCard || second === more;
  expect(alerts.filter((id) => id !== latest)).toEqual(rings ? [repeatId] : []);
  expect(alerts.filter((id) => id === latest)).toHaveLength(third.length ? 1 : 0);
}
