/**
 * When the person is needed for something, as the words of a conversation say it. Whoever reads such words gives it in this
 * shape: the reading of an ask, and that of an answer which moves an ask to another day.
 */

export const NEEDED_IS = ['by', 'from'] as const;

export interface Needed {
  /** The day, such as "2026-12-29", on the person's clock when it was read. */
  day: string;
  /** The moment. Null when only the day is known, and then no page shows a time. */
  at: string | null;
  /** `by`: until then at the latest. `from`: not before it. */
  is: (typeof NEEDED_IS)[number];
  /** The words that say so, and the message they stand in. '' and null for a day that the person picked. */
  quote: string;
  messageId: string | null;
  /** Whose words they are. A day that the person gave stays until the agent asks anew. */
  saidBy: 'agent' | 'person';
}

/** The next time that an agent needs the person, also when it asks nothing now. */
export interface NextNeeded extends Needed {
  /** For what, in one short line. */
  what: string;
}
