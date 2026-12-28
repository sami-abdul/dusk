import type { ExpectedReplyItem } from './api';
import type { InboxCard } from './types';

/** The questions of a card that the rules found. What only a plan found is read anew any time. */
const ownItems = ({ items }: Pick<InboxCard, 'items'>) => (items ?? []).filter((item) => typeof item?.ask === 'string' && item.after === undefined);

/** The questions and defaults that a plain reply is for, so the server can tell whether they are still the same. */
export function buildExpectedReplyItems(card: Pick<InboxCard, 'items'>): ExpectedReplyItem[] | undefined {
  const expected = ownItems(card)
    .map(({ ask, context, defaultAction, deadlinePkt, mark }) => ({
      ask, context: context ?? null, defaultAction: defaultAction ?? '', deadlinePkt: deadlinePkt ?? null, ...(mark && { mark }),
    }));
  return expected.length > 0 ? expected : undefined;
}

/** The same as short as the server can take it. */
export const itemsSeen = (card: Pick<InboxCard, 'items'>) =>
  (ownItems(card).length > 0 && ownItems(card).every((it) => Boolean(it.sourceHash))
    ? { expectedItemHashes: ownItems(card).map((it) => it.mark ?? it.sourceHash!) }
    : { expectedItems: buildExpectedReplyItems(card) });
