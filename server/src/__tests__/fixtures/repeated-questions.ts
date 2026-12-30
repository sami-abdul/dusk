import { expect } from 'vitest';
import { extractDecisionProgress } from '../../services/decisions.js';
import type { InboxCard } from '../../types.js';
import { dayIn } from './answers.js';

export const original = ['Answer the offer of the printer', 'Sign the lease', 'Book the stand at the fair'];
const [offer, lease, stand] = original;
export const movedTo = dayIn(9);
export const queuedReply = `1. Done.\n2. Move to ${movedTo}.`;
const changes = {
  same: original, order: [lease, offer, stand], oneMore: [...original, 'Pick a colour'], oneFewer: [lease, stand],
  done: original, hidden: original, snoozed: original, approval: original,
};
export const repeats = Object.entries(changes).flatMap(([name, second]) =>
  ['steps', 'together', 'restart'].map((when) => ({
    name, when, second, third: name === 'oneFewer' ? [stand] : [offer, stand],
  })));

/** Check the whole list, including the day and the answer against the item they belong to. */
export function checkRepeat({ name, second, third }: typeof repeats[number], cards: InboxCard[]) {
  const rows = (card: InboxCard) => {
    const { items } = extractDecisionProgress(card);
    return card.items.map(({ ask, needed }, i) => [ask, items[i]?.text, needed?.day]);
  };
  const open = cards.filter((card) => card.status === 'open').sort((a, b) => a.askCreatedAt!.localeCompare(b.askCreatedAt!));
  const earlier = second.map((ask) => [ask, ask === offer ? 'Done.' : undefined, ask === lease ? movedTo : undefined]);
  const latest = third.map((ask) => [ask, undefined, undefined]);
  const putAway = ['done', 'hidden', 'snoozed'].includes(name);
  expect(open.map(rows)).toEqual(putAway ? [latest] : [earlier, latest]);
  if (putAway) expect(cards.filter((card) => card.status === name).map(rows)).toEqual([earlier]);
}
