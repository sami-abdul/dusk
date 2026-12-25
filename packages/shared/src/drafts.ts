/** What the server and the page both have to know of the drafts that agents write for people. */

/** So many characters of one draft are kept, and come along when its card confirms it. No app sends a longer message. */
export const MAX_DRAFT_WORDS = 100_000;

/** Prefix of Comms drafts created from a plan-read message to a person (without a `**Draft for**` header). */
export const READ_DRAFT_PREFIX = 'draft_read_';

const PERSON = String.raw`[^,\n*]+`;
/** It starts at its first letter, so a space has one place only. */
const CHANNEL = String.raw`[^*\s][^*\n]*`;
/** The line that begins the next draft. A number or other words can stand before the name. */
const NEXT = String.raw`[^\n]*\*\*Draft for ${PERSON},\s*(?:${CHANNEL})?\*\*\s*(?:\n|$)`;

/** A draft in an agent's message: the person, the channel and the words. It ends where the next one begins, also when it has no words. */
export const DRAFT_BLOCK = new RegExp(
  String.raw`\*\*Draft for (${PERSON}),\s*(${CHANNEL})?\*\*\s*\n+([\s\S]*?)` +
    String.raw`(?=\n(?:Used:|Assumed:|(?:\*\*)?(?:NEEDS YOU|DONE)|\*\*Draft for|${NEXT})|(?<=\n)${NEXT}|$)`,
  'g'
);

const NEXT_DRAFT = new RegExp(`(?<![^\\n])${NEXT}`);
/** What stands before the next draft, in words that an older version took for one. */
export function beforeNextDraft(words: string): string {
  const at = words.search(NEXT_DRAFT);
  return at < 0 ? words : words.slice(0, at);
}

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
