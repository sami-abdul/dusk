/** What the server and the page both have to know of the drafts that a card shows. */

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/**
 * The drafts of the message that a card asks about, by their IDs in Comms and in the order they were
 * written. A card names them all only when there are several. The first is also in `draftId`.
 */
export function draftIdsOf(metadata: Readonly<Record<string, unknown>> | null | undefined): string[] {
  const { draftIds, draftId, commsId } = metadata ?? {};
  const all = Array.isArray(draftIds) ? draftIds.filter((id): id is string => text(id) !== null) : [];
  const one = text(draftId) ?? text(commsId);
  return all.length ? all : one ? [one] : [];
}
