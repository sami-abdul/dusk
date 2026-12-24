import type { WorkPlacePart } from '../../types.js';
import type { Pull, Task, Thread, Work } from './facts.js';
import { keyWords, says } from './names.js';

/** Where a workstream lives, or the part of that place that is its own. */
export interface PlaceShare {
  id: string;
  /** Null when all of it belongs to the workstream. */
  part: WorkPlacePart | null;
  /** The tasks that were picked one by one. */
  tasks?: string[];
  /** Of a repository that others work in too, all that nobody else claims is this one's. */
  main?: true;
  /** Of a repository: the starts of the branches that are this one's, as in `boiler-shop/fix-the-cart`. */
  starts?: string[];
}

interface Holder {
  threads: Iterable<string>;
  places: Iterable<PlaceShare>;
}

export interface Share {
  threads: Thread[];
  tasks: Task[];
  pulls: Pull[];
}

export interface Shares<H, G> {
  of: Map<H, Share>;
  /** What belongs to a group and to none of its workstreams. */
  loose: Map<G, Share>;
  byTask: Map<string, H[]>;
}

const none = (): Share => ({ threads: [], tasks: [], pulls: [] });

/**
 * Who works on a task, of those that live in its project. A title that names one of them decides first, then a
 * thread or a person that picked the task, then whoever has the whole project. Nobody is guessed.
 */
export function holdersOf<H extends Holder>(task: Task, here: readonly { holder: H; place: PlaceShare }[]): H[] {
  if (here.length > 1 || here[0]?.place.part) {
    const named = here.flatMap(({ holder, place: { part } }) => {
      if (!part || part.by === 'chosen') return [];
      const words = keyWords(part.text);
      if (task.area && task.area === words.join(' ')) return [{ holder, sure: 1_000 }];
      return part.by === 'name' && says(task.words, words) ? [{ holder, sure: words.join('').length }] : [];
    }).sort((a, b) => b.sure - a.sure);
    if (named[0]) return named.filter(({ sure }) => sure === named[0].sure).map(({ holder }) => holder);
    const chosen = here.filter(({ place }) => place.tasks?.includes(task.id));
    if (chosen.length) return chosen.map(({ holder }) => holder);
  }
  return here.filter(({ place }) => !place.part).map(({ holder }) => holder);
}

/** Says for each workstream which threads, tasks and pull requests are in it now. `homes` has the group of each place. */
export function shareOut<H extends Holder, G>(work: Work, holders: readonly H[], homes: ReadonlyMap<string, G>): Shares<H, G> {
  const of = new Map(holders.map((holder) => [holder, none()]));
  const loose = new Map<G, Share>();
  const at = new Map<string, { holder: H; place: PlaceShare }[]>();
  const byThread = new Map<string, H[]>();
  for (const holder of holders) {
    for (const place of holder.places) at.set(place.id, [...(at.get(place.id) ?? []), { holder, place }]);
    for (const ref of holder.threads) {
      const thread = work.threads.get(ref);
      if (!thread) continue;
      of.get(holder)!.threads.push(thread);
      byThread.set(ref, [...(byThread.get(ref) ?? []), holder]);
    }
  }
  const put = <K extends 'tasks' | 'pulls'>(kind: K, one: Share[K][number], to: readonly H[], place: string) => {
    const home = homes.get(place);
    if (!to.length && home !== undefined && !loose.has(home)) loose.set(home, none());
    const shares = to.length ? to.map((holder) => of.get(holder)!) : home === undefined ? [] : [loose.get(home)!];
    for (const share of shares) (share[kind] as typeof one[]).push(one);
  };
  const byTask = new Map<string, H[]>();
  for (const task of work.tasks.values()) {
    const to = holdersOf(task, at.get(task.place) ?? []);
    byTask.set(task.id, to);
    put('tasks', task, to, task.place);
  }
  for (const pull of work.pulls.values()) {
    const here = at.get(pull.place) ?? [];
    // Several can share a repository. What it is about decides, then who opened it, and the repository only when it is one's own.
    const main = here.filter(({ place }) => place.main);
    const [first = main.length === 1 ? [main[0].holder] : []] = [
      [...pull.tasks].flatMap((id) => byTask.get(id) ?? []), here.filter(({ place }) => pull.start && place.starts?.includes(pull.start)).map(({ holder }) => holder),
      [...pull.threads].flatMap((ref) => byThread.get(ref) ?? []),
    ].filter(({ length }) => length);
    put('pulls', pull, [...new Set(first)], pull.place);
  }
  return { of, loose, byTask };
}
