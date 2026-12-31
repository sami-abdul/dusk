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
  /** The place cannot search by itself and is still being read back. After this time the same search brings more. */
  againMs?: number;
  /** What of this search the place could not read, in words for the person. Then "nothing there" is not sure. */
  incomplete?: string;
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
  /** What of this entry the place could not read, in words for the person, such as "12 older comments". It is no text of the entry. */
  incomplete?: string;
}

/** Somewhere a look can search and read. It never writes and never marks anything as seen. */
export interface LookPlace {
  /** 'thread', or the connector's ID such as 'linear'. */
  id: string;
  /** As the person knows it: "Linear". */
  name: string;
  /** What one entry is, for the plan: "tasks with their text and comments". */
  holds: string;
  /** Take one copy for this run. Give it back when the look ends or waits. */
  prepare?(signal: AbortSignal): Promise<(finished: boolean) => void>;
  /** Entries that hold these words, of any age, the best first. Throws `PlaceUnread` when it cannot say, and never answers "none" then. */
  search(words: string, signal: AbortSignal): Promise<LookHits>;
  /** One entry whole, in the order in which it was written, with what stands next to it. [] when there is no such entry. */
  open(key: string, signal: AbortSignal): Promise<LookMessage[]>;
  /** The keys of the entries that these words name, such as WEB-63 or a link. Dusk opens them before the plan's first step. */
  named?(words: string): string[];
  /** Whether an entry that it brought may still be shown, by what is chosen and named now. It asks no service. A place without it always says yes. */
  mayShow?(key: string): boolean;
}

/** A place that cannot be read now. `why` is for the person, `againMs` when it says so itself. */
export class PlaceUnread extends Error {
  constructor(readonly why: string, readonly againMs?: number) {
    super(why);
    this.name = 'PlaceUnread';
  }
}

/** The link is away or the next part has to wait. Neither uses up a retry. */
export class ThreadWaits extends PlaceUnread {
  constructor(ms: number, readonly advanced = false) {
    super('The conversation is still being read.', Math.max(1, Math.ceil(ms)));
  }
}

/** The places for one card, without those of another client and of a hidden group. */
export interface PlacesFor {
  /** `isAgreed` is asked before each question to a service, since reading one back can go on for minutes. */
  (card: InboxCard, isAgreed?: () => boolean): LookPlace[];
  /** Whether a tool is connected that it could search for any card. Only then is the person asked to agree to that. */
  isConnected?(): boolean;
}

/** The person took back that their connected tools are searched. The look that did so ends, and what it brought from them goes to no plan any more. */
export class NoLongerAgreed extends Error {}

/**
 * The connected tools for a card, as long as `isAgreed`. That is asked again before and after each search and each opened entry. One of
 * the tools that fails takes only itself out.
 */
export function agreedPlaces(all: readonly PlacesFor[], isAgreed: () => boolean): (card: InboxCard) => LookPlace[] {
  const agreed = async <T>(read: () => Promise<T>): Promise<T> => {
    if (isAgreed()) {
      try {
        const answer = await read();
        if (isAgreed()) return answer;
      } catch (error) {
        if (isAgreed()) throw error;
      }
    }
    throw new NoLongerAgreed('The connected tools are not searched any more.');
  };
  return (card) => (!isAgreed() ? [] : all.flatMap((placesFor) => {
    try {
      return placesFor(card, isAgreed);
    } catch (error) {
      console.warn('[look] A connected tool could not be asked for its places:', error instanceof Error ? error.message : error);
      return [];
    }
  })).map((place): LookPlace => ({
    id: place.id, name: place.name, holds: place.holds,
    search: (words, signal) => agreed(() => place.search(words, signal)),
    open: (key, signal) => agreed(() => place.open(key, signal)),
    ...(place.named && { named: (words: string) => place.named!(words) }),
    ...(place.mayShow && { mayShow: (key: string) => isAgreed() && place.mayShow!(key) }),
  }));
}

/** So many entries of one search go to the plan. */
export const MOST_HITS = 30;
