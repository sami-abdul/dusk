import type { InboxCard } from '../types.js';

/**
 * Where Dusk can look for something that a request leaves out. The plan has no tool: it says what it wants to see, and
 * these places bring it. The thread is one of them, and each connected tool can be another.
 */

/** `person`: the one who uses this inbox. `agent`: their agent. `other`: anybody else, and also any program. When a place cannot tell, it is `other`. */
export type Writer = 'agent' | 'person' | 'other';

export interface LookHits {
  /** The best first, at most `MOST_HITS`. `around` holds some words before and behind the ones that were found, from `wordsAround`. */
  hits: { key: string; title: string | null; by: Writer; who: string | null; at: string | null; around: string }[];
  /** How many entries hold each word, where the place can say it. */
  heldBy: Record<string, number> | null;
  /** More entries hold these words than are listed. */
  more: boolean;
}

export interface LookMessage {
  /** Stays the same from one read to the next. What a look found is kept by it. */
  id: string;
  by: Writer;
  /** Who wrote it, by the name that the place has for them. */
  who: string | null;
  at: string | null;
  text: string;
  /** What the person calls the entry, short enough for "From WEB-63 in Linear": the number of a task, the subject of a mail. Null in a thread. */
  title: string | null;
  /** Where the person can open it. Only https, and never with a key in it. */
  url: string | null;
}

/** Somewhere a look can search and read. It never writes and never marks anything as seen. */
export interface LookPlace {
  /** 'thread', or the connector's ID such as 'linear'. */
  id: string;
  /** As the person knows it: "Linear". */
  name: string;
  /** What one entry is, for the plan: "tasks with their text and comments". */
  holds: string;
  /** Entries that hold these words, of any age, the best first. Throws `PlaceUnread` when it cannot say, and never answers "none" then. */
  search(words: string, signal: AbortSignal): Promise<LookHits>;
  /** One entry whole, in the order in which it was written, with what stands next to it. [] when there is no such entry. */
  open(key: string, signal: AbortSignal): Promise<LookMessage[]>;
  /** The keys of the entries that these words name, such as WEB-63 or a link. Dusk opens them before the plan's first step. */
  named?(words: string): string[];
}

/** A place that cannot be read now. `why` is for the person, `againMs` when it says so itself. */
export class PlaceUnread extends Error {
  constructor(readonly why: string, readonly againMs?: number) {
    super(why);
    this.name = 'PlaceUnread';
  }
}

/** The places for one card, without those of another client and of a hidden group. */
export type PlacesFor = (card: InboxCard) => LookPlace[];

/** So many entries of one search go to the plan. */
export const MOST_HITS = 30;
