import type { Thread } from './facts.js';
import { Votes } from './groups.js';
import { says } from './names.js';
import type { PlaceShare } from './shares.js';

const list = (words: string) => new Set(words.split(/\s+/));
/** Says what kind of part a repository or a project is, as `keyWords` writes it. Two that differ in nothing else are one piece of work. */
export const PARTS = list(`web webapp app apps api ios android mobile native server backend frontend client ui site website doc docs infra sdk cli admin worker
  service services core db database shared common config deploy landing marketing www desktop extension bot monorepo platform repo main dev`);
/** Teams and folders that every company has, as `keyWords` writes them. */
export const PLAIN = list(`team engineering development product design marketing operation ops general backlog company internal all it main default workspace
  software tech eng dev sale support`);

/** "notes api" without the part of the notes that it is. */
export function withoutPart(words: readonly string[]): readonly string[] {
  let end = words.length;
  while (end > 1 && PARTS.has(words[end - 1])) end--;
  return words.slice(0, end);
}

/** Whether two names mean one piece of work: the same words, or one goes into detail about the other. */
export function oneWork(a: readonly string[], b: readonly string[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (!short.length) return false;
  if (short.join(' ') === long.join(' ')) return true;
  return short.length > 1 ? says(long, short) : long[0] === short[0] && !PARTS.has(short[0]) && !PLAIN.has(short[0]);
}

/** What a title is about, once the group in front of it is taken off. */
export interface About {
  group: string | null;
  text: string;
  /** With the group in front of it, for when there is no such group in the list. */
  full: string;
  words: readonly string[];
}

/** Where a name comes from, the best first. */
export const NAMED_BY = { thread: 0, given: 1, tracker: 2, slug: 3 } as const;
type NamedBy = (typeof NAMED_BY)[keyof typeof NAMED_BY];

/** One workstream while it is put together. */
export class Piece {
  readonly names: (Pick<About, 'text' | 'full'> & { by: NamedBy })[] = [];
  readonly threads = new Set<string>();
  /** The repositories and folders that its threads are in. */
  readonly worksAt = new Set<string | null>();
  readonly votes = new Votes();
  readonly key: string;
  private readonly held = new Map<string, PlaceShare>();

  constructor(readonly words: readonly string[]) {
    this.key = words.join(' ');
  }

  get group(): string | null {
    return this.votes.best;
  }

  get places(): PlaceShare[] {
    return [...this.held.values()];
  }

  at(place: string | null): PlaceShare | undefined {
    return this.held.get(place ?? '');
  }

  call({ text, full }: Pick<About, 'text' | 'full'>, by: NamedBy) {
    if (!this.names.some((name) => name.text === text)) this.names.push({ text, full, by });
    this.names.sort((a, b) => a.by - b.by);
  }

  join({ ref, place }: Pick<Thread, 'ref' | 'place'>) {
    this.threads.add(ref);
    this.worksAt.add(place);
  }

  /** Adds a place, or a part of it. All of it wins over a part. */
  live({ id, part, tasks = [], main, starts = [] }: PlaceShare) {
    const known = this.held.get(id);
    const held: PlaceShare = !known || (known.part && !part) ? { id, part } : known;
    if (known && held !== known) Object.assign(held, { main: known.main, starts: known.starts });
    this.held.set(id, held);
    if (held.part && tasks.length) held.tasks = [...new Set([...(held.tasks ?? []), ...tasks])];
    if (main) held.main = true;
    if (starts.length) held.starts = [...new Set([...(held.starts ?? []), ...starts])];
  }

  /** Gives up the places that this is said of. */
  leave(isGone: (place: PlaceShare) => boolean) {
    for (const place of this.places) if (isGone(place)) this.held.delete(place.id);
  }

  take(other: Piece) {
    for (const name of other.names) this.call(name, name.by);
    for (const thread of other.threads) this.threads.add(thread);
    for (const place of other.worksAt) this.worksAt.add(place);
    for (const place of other.places) this.live(place);
  }

  /** Whether nothing says that it is of another group. */
  fits(group: string | null): boolean {
    return !group || !this.group || this.group === group;
  }
}
