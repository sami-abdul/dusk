/** What the server and the page both have to know of the drafts that agents write for people. */

/**
 * A draft in an agent's message: the person, the channel and the words. The channel starts at its first
 * letter, so a space has one place only.
 */
export const DRAFT_BLOCK =
  /\*\*Draft for ([^,\n*]+),\s*([^*\s][^*\n]*)?\*\*\s*\n+([\s\S]*?)(?=\n(?:Used:|Assumed:|(?:\*\*)?(?:NEEDS YOU|DONE)|\*\*Draft for)|$)/g;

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
