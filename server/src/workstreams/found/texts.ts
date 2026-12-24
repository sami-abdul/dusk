import { createHash } from 'node:crypto';
import type { Known } from './said.js';

/*
 * Which of the person's own words a plan has read. A text that is new, or gone, makes it sort again, and what that text is
 * about can change then. Only a short sum of each is kept, so that what the person deletes is gone.
 */

/** A sum of each text by the ID of the workstream or the group that it is about. */
export type ReadTexts = Readonly<Record<string, string>>;
const sumOf = (text: string | null | undefined) => (text ? createHash('sha256').update(text).digest('base64url').slice(0, 12) : '');

/** The same of each workstream and group that a plan may hear of, with nothing for one without a text. */
const textsNow = ({ kept, groups }: Known, hidden: ReadonlySet<string>): [id: string, sum: string][] => [
  ...kept.filter(({ group, given }) => !given?.dismissed && !hidden.has(given?.group ?? group)).map(({ id, given }): [string, string] => [id, sumOf(given?.context)]),
  ...groups.filter(({ id }) => !hidden.has(id)).map(({ id, context }): [string, string] => [id, sumOf(context)]),
];

/** The IDs of those that the person wrote something else about since a plan has read it, or whose text they deleted. */
export const unreadIn = (known: Known, hidden: ReadonlySet<string>, read: ReadTexts): ReadonlySet<string> =>
  new Set(textsNow(known, hidden).filter(([id, sum]) => sum !== (read[id] ?? '')).map(([id]) => id));

/** What a plan has read once it had all of these. */
export const readIn = (known: Known, hidden: ReadonlySet<string>, read: ReadTexts): ReadTexts =>
  Object.fromEntries(Object.entries({ ...read, ...Object.fromEntries(textsNow(known, hidden)) }).filter(([, sum]) => sum));
