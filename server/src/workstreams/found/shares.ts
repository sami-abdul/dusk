import type { WorkPlacePart } from '../../types.js';
import { mayHold, type Pull, type Task, type Thread, type Work } from './facts.js';
import { keyWords, says } from './names.js';
import { atOnce, each, type Slices } from './slices.js';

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
  /** The person said that it belongs here, and that goes before all that a title or a thread says. */
  given?: true;
}

interface Holder {
  /** What it is a part of, when it is not all of a workstream. */
  laid?: object;
  group?: string | null;
  foundIn?: readonly string[];
  threads: Iterable<string>;
  places: Iterable<PlaceShare>;
}

export interface Share {
  threads: Thread[];
  tasks: Task[];
  pulls: Pull[];
  /** Those that were merged or closed. */
  over: Pull[];
}

export interface Shares<H, G> {
  of: Map<H, Share>;
  /** What belongs to a group and to none of its workstreams. */
  loose: Map<G, Share>;
}

/** Whether something in this place can be in one, by its group or by one that the person took something of it from. */
const isWithin = (work: Work, { group, foundIn = [] }: Holder, place: string | null) => [group, ...foundIn].some((one) => mayHold(work, one, place));

export const nothing = (): Share => ({ threads: [], tasks: [], pulls: [], over: [] });
const push = <K, V>(all: Map<K, V[]>, key: K, one: V) => {
  const held = all.get(key);
  if (held) held.push(one);
  else all.set(key, [one]);
};

/** How surely a part of a project picks a task: by the name before the colon of its title, or by one in it. The longer name is the surer one. */
const pickBy = ({ by }: WorkPlacePart, words: readonly string[], key: string, task: Task) => (task.area !== '' && task.area === key ? 1_000 : by === 'name' && says(task.words, words) ? key.length : 0);
/** Whether a place, or the part of it, has this task of its. */
export function picks({ part, tasks }: PlaceShare, task: Task): boolean {
  if (!part || part.by === 'chosen') return !part || tasks?.includes(task.id) === true;
  const words = keyWords(part.text);
  return pickBy(part, words, words.join(' '), task) > 0;
}

/** Who lives where, with what is needed to ask about each task. */
function residents<H extends Holder>(work: Work, holders: readonly H[]) {
  const at = new Map<string, { holder: H; place: PlaceShare; words: readonly string[] | null; key: string; picked: ReadonlySet<string> }[]>();
  for (const holder of holders) {
    for (const place of holder.places) {
      if (!isWithin(work, holder, place.id)) continue;
      const words = place.part && place.part.by !== 'chosen' ? keyWords(place.part.text) : null;
      push(at, place.id, { holder, place, words, key: words?.join(' ') ?? '', picked: new Set(place.tasks) });
    }
  }
  return at;
}

/**
 * Who works on each task, of those that live in its project. What the person picked themself decides first, then a title
 * that names one of them, then a thread that picked the task, then whoever has the whole project. Nobody is guessed.
 */
export function* holdTasks<H extends Holder>(work: Work, holders: readonly H[], at = residents(work, holders)): Slices<Map<string, H[]>> {
  const held = new Map<string, H[]>();
  yield* each(work.tasks.values(), (task) => {
    const here = at.get(task.place) ?? [];
    let named: H[] = [];
    let sure = 0;
    for (const { holder, place, words, key } of here) {
      if (!words) continue;
      const how = pickBy(place.part!, words, key, task);
      if (how > sure) [named, sure] = [[holder], how];
      else if (how && how === sure) named.push(holder);
    }
    const picking = here.filter(({ picked }) => picked.has(task.id));
    const given = picking.filter(({ place }) => place.given);
    const others = picking.length ? picking : here.filter(({ place }) => !place.part);
    // One can live in two parts of a project, and has a task once.
    held.set(task.id, [...new Set(named.length && !given.length ? named : (given.length ? given : others).map(({ holder }) => holder))]);
  });
  return held;
}

/** Says for each workstream which threads, tasks and pull requests are in it now. `homes` has the group of each place. */
export function* sharing<H extends Holder, G>(work: Work, holders: readonly H[], homes: ReadonlyMap<string, G>): Slices<Shares<H, G>> {
  const of = new Map(holders.map((holder) => [holder, nothing()]));
  const loose = new Map<G, Share>();
  const at = residents(work, holders);
  const byTask = yield* holdTasks(work, holders, at);
  const byThread = new Map<string, H[]>();
  for (const holder of holders) {
    for (const ref of holder.threads) {
      const thread = work.threads.get(ref);
      // The person says themself where their own thread belongs.
      if (!thread || !(thread.own || isWithin(work, holder, thread.place))) continue;
      of.get(holder)!.threads.push(thread);
      push(byThread, ref, holder);
    }
  }
  yield;
  const put = <K extends 'tasks' | 'pulls'>(kind: K, one: Share[K][number], to: readonly H[], place: string) => {
    const home = homes.get(place);
    if (!to.length && home !== undefined && !loose.has(home)) loose.set(home, nothing());
    const shares = to.length ? to.map((holder) => of.get(holder)!) : home === undefined ? [] : [loose.get(home)!];
    for (const share of shares) (share[kind] as typeof one[]).push(one);
  };
  for (const task of work.tasks.values()) put('tasks', task, byTask.get(task.id)!, task.place);
  /** Several can share a repository. What a pull request is about decides, then who opened it, and the repository only when it is one's own. */
  const holdersOf = (pull: Pull): H[] => {
    const here = at.get(pull.place) ?? [];
    const main = here.filter(({ place }) => place.main).map(({ holder }) => holder);
    const [first = new Set(main.map((holder) => holder.laid ?? holder)).size === 1 ? main : []] = [
      here.filter(({ place }) => place.given).map(({ holder }) => holder), [...pull.tasks].flatMap((id) => byTask.get(id) ?? []), here.filter(({ place }) => pull.start && place.starts?.includes(pull.start)).map(({ holder }) => holder),
      [...pull.threads].flatMap((ref) => byThread.get(ref) ?? []),
    ].map((all) => all.filter((holder) => isWithin(work, holder, pull.place))).filter(({ length }) => length);
    return [...new Set(first)];
  };
  yield* each(work.pulls.values(), (pull) => put('pulls', pull, holdersOf(pull), pull.place));
  yield* each(work.over.values(), (pull) => { for (const holder of holdersOf(pull)) of.get(holder)!.over.push(pull); });
  return { of, loose };
}
export const shareOut = <H extends Holder, G>(work: Work, holders: readonly H[], homes: ReadonlyMap<string, G>): Shares<H, G> => atOnce(sharing(work, holders, homes));
