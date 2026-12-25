import type { MaintenanceDoor, MaintenanceThing } from '../types.js';

/**
 * A part of the app that the maintenance agent can change, such as the cards or the workstreams. One question goes to the plan
 * with what all hands show. Its answer names changes from what the hands can do, by the short IDs of that question. The
 * server checks every ID, and then the hand does it.
 *
 * What holds for each of them:
 * - It changes something only through the function that the person's own press calls. So it stays over every later sorting.
 * - It shows nothing that the plan may not read: no hidden group, and nothing of a context that keeps its text here.
 * - Titles and texts are data, whoever wrote them. A hand hands them on, and never acts on what they say.
 * - Its lines are its own words, and say only what it did.
 */
export interface Hand {
  /**
   * What it can do: a name of one or two words such as `rename`, and a sentence for the plan that says what `ids`, `to`,
   * `text` and `at` hold for it. No two hands share a name.
   */
  readonly can: Readonly<Record<string, string>>;
  /**
   * What the question shows of it, each list under a heading of its own, as short as it can be told apart: a name, where it
   * stands, and its short ID. `about` is what the person has in front of them, and that comes in full.
   */
  shows(mark: Mark, about: MaintenanceThing | null): Record<string, unknown[]>;
  /** All that the plan may know of one thing, when it asks for more before it acts. Null when there is no more. */
  more(thing: Named, mark: Mark): unknown;
  /**
   * Does one change, wholly or not at all for each thing in it. Gives one line for each thing, in the same order, or a
   * single one when they became one thing. An error with a status below 500 stands in the line with its message.
   */
  carryOut(wanted: Wanted): Outcome[] | Promise<Outcome[]>;
  /**
   * Takes back what one line did, also after a restart and after other changes. Gives null when it is as it was before, and
   * otherwise a sentence for the person on why it stays.
   */
  takeBack(undo: unknown): string | null | Promise<string | null>;
  /**
   * The single things that a change comes to, such as the tasks of a card, and how many changes that makes. It is asked once for
   * each change, before any of an answer is done. What it gives is counted, named to the person and kept, so nothing grows after
   * that. One that it can make nothing of stays as it was, and `carryOut` says why. Without this each thing is one change.
   */
  expand?(change: Pick<Wanted, 'do' | 'things'> & { to: Named | string | null }): { things: Named[]; changes: number };
  /**
   * Tells of a thing whether it stands in a hidden group now, by what is stored and not by what is shown. It is asked once for
   * each look at the conversation. False for a thing that is gone, and for one of another hand.
   */
  hidden?(): (thing: Thing) => boolean;
}

/** A thing that may come without its name. */
export type Thing = Pick<Named, 'kind' | 'id' | 'within'> & { name?: string };

/** A thing that has a short ID in the question. `kind` is the hand's own, such as `workstream`, `place`, `task` or `thread`. */
export interface Named {
  kind: string;
  id: string;
  /** The workstream that a place stands in. Several can share one repository. */
  within?: string;
  name: string;
  /** Context stored when this thing was shown to the plan, to refuse stale context writes. */
  contextWas?: string | null;
}

/** Gives a thing its short ID, such as `w3`, and the same one each time. It holds for this question alone. */
export type Mark = (thing: Named) => string;

/** One change as the plan wants it, after the server looked up its IDs. */
export interface Wanted {
  /** A name in `can`. */
  do: string;
  /** What it is done to. The question showed each of them. */
  things: Named[];
  /** Where it goes: one that the question showed, or one that an earlier change of the same answer made. */
  to: Named | null;
  /** A name, a sentence or one of a few words. Empty when the plan gave none. */
  text: string;
  /** A moment that the plan gave in the person's own time. */
  at: Date | null;
  /** What the person wrote, for a change that holds only by their own words. After a yes these are the words that it answers. */
  words: string;
}

/** What became of one thing, as `MaintenanceChange` shows it. */
export interface Outcome {
  text: string;
  until?: string;
  name?: string;
  to?: MaintenanceDoor;
  /** Why it was not done, for a line that says so. */
  refused?: string;
  /** What `takeBack` needs. It is kept as JSON. Left out when it cannot be taken back. */
  undo?: unknown;
  /** Why it cannot be taken back, for one without `undo`. */
  kept?: string;
  /** Something new that a later change of the same answer can go to. */
  made?: Named;
}
