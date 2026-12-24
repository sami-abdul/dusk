import { Answering, type PlanAnswer } from './answer.js';
import type { Thread, Work, WorkFacts } from './facts.js';
import { likeness, type SortedGroup } from './groups.js';
import { keyWords, nameKey, partsOf } from './names.js';
import { isOpen, numbering, owning, type Asked, type AskedRow, type Settled } from './question.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';
import type { Slices } from './slices.js';

type LastRow = Pick<SortedWorkstream, 'name' | 'namedBy' | 'others' | 'group' | 'threads' | 'places'>;
/** What the plan made of the list the last time. */
export interface LastList {
  groups: readonly Pick<SortedGroup, 'key' | 'name'>[];
  workstreams: readonly LastRow[];
  /** What each open thread of the person's said of its group then. */
  said: Readonly<Record<string, readonly string[]>>;
}

/** What the person put before the title of a thread, and the group of T3 that they filed it in. */
const sayings = ({ title, group }: Pick<Thread, 'title' | 'group'>) => [partsOf(title).area, group].map((text) => nameKey(text ?? '')).filter(Boolean);

/** What to keep of a list for the next look. */
export const keeping = ({ groups, workstreams }: Sorted, work: Work): LastList => ({
  said: Object.fromEntries([...work.threads.values()].filter(isOpen).map((thread) => [thread.ref, sayings(thread)] as const).filter(([, said]) => said.length)),
  groups: groups.map(({ key, name }) => ({ key, name })),
  workstreams: workstreams.map(({ name, namedBy, others, group, threads, places }) => ({ name, namedBy, others, group, threads, places })),
});

/** How much each thing says that two rows are one. */
const THREAD = 3;
const PLACE = 2;
/** All threads of agents together, and what a row has to share at least. */
const AGENTS = 1;
const ENOUGH = 0.5;

const placeKey = ({ id, part }: PlaceShare) => (part ? `${id}\n${part.by}\n${part.text ?? ''}` : id);

/** Finds the row of the last list that a row of today was. */
class Matching {
  private readonly rowsOf = new Map<string, LastRow[]>();

  constructor(private readonly work: Work, private readonly last: LastList, private readonly groups: Sorted['groups']) {
    for (const row of last.workstreams) for (const key of [...row.threads, ...row.places.map(placeKey)]) this.rowsOf.set(key, [...(this.rowsOf.get(key) ?? []), row]);
  }

  /** The rows that had this. A repository that several of them shared says nothing. */
  of(key: string, isPlace: boolean): readonly LastRow[] {
    const rows = this.rowsOf.get(key) ?? [];
    return !isPlace || rows.length < 2 ? rows : rows.filter(({ places }) => places.some((one) => one.main && placeKey(one) === key));
  }

  /**
   * Whether the person says since then that these threads are of the group that the rules have them in, and not of the one
   * that the old row was in. What a thread of that row said already is nothing new.
   */
  isRefiled(threads: readonly string[], group: string, to: LastRow): boolean {
    if (group === to.group) return false;
    const { said } = this.last;
    const name = keyWords(this.groups.find(({ key }) => key === group)?.name ?? '');
    const known = new Set(to.threads.flatMap((ref) => said[ref] ?? []));
    return threads.flatMap((ref) => this.work.threads.get(ref) ?? []).filter(isOpen)
      .some((thread) => sayings(thread).some((text) => !known.has(text) && !said[thread.ref]?.includes(text) && likeness(name, text.split(' ')) > 0));
  }

  /**
   * The row that shares most with this one, and how much of this one that is. Where all open threads of the person's are
   * new, it is new work in an old place, unless it has a name that the old row had. What no answer can take out of a row,
   * a part of a project, says first where the rest of it was.
   */
  best({ name, others, threads, places }: Omit<LastRow, 'group' | 'namedBy'>, isOwn: (place: PlaceShare) => boolean): { row: LastRow; part: number } | null {
    const shared = new Map<LastRow, { sum: number; parts: number }>();
    let all = 0;
    const add = (rows: readonly LastRow[], weight: number, isPart = false) => {
      all += weight;
      for (const row of rows) { const { sum, parts } = shared.get(row) ?? { sum: 0, parts: 0 }; shared.set(row, { sum: sum + weight, parts: parts + Number(isPart) }); }
    };
    const open = threads.filter((ref) => isOpen(this.work.threads.get(ref)));
    for (const ref of threads) if (this.work.threads.has(ref)) add(this.of(ref, false), open.includes(ref) ? THREAD : AGENTS / threads.length);
    for (const place of places) {
      const rows = this.of(placeKey(place), true);
      if (isOwn(place) && (rows.length || !this.rowsOf.has(placeKey(place)))) add(rows, PLACE, place.part !== null);
    }
    const isNew = open.length > 0 && !open.some((ref) => this.rowsOf.has(ref));
    const names = new Set([name, ...others].map(nameKey));
    const [first] = [...shared].filter(([row, { sum }]) => sum >= ENOUGH && (!isNew || [row.name, ...row.others].some((one) => names.has(nameKey(one)))))
      .sort(([a, x], [b, y]) => y.parts - x.parts || y.sum - x.sum || Number(b.name === name) - Number(a.name === name));
    return first ? { row: first[0], part: first[1].sum / all } : null;
  }
}

/**
 * Lays the last answer over today's list, as if the plan had just given it again. So the same checks hold for it, what
 * is new stands where the rules have it, and the plan has to speak only of what is wrong now. Nothing goes out for this.
 */
export function* layOver(facts: WorkFacts, work: Work, { sorted, settled, hidden }: Pick<Asked, 'sorted' | 'settled' | 'hidden'>, last: LastList): Slices<Pick<Asked, 'sorted' | 'settled' | 'still'>> {
  const matching = new Matching(work, last, sorted.groups);
  const asked = yield* numbering(work, { sorted, settled, hidden: new Set() });
  const has = new Map<LastRow, string[]>();
  const give = (row: LastRow, id: string) => has.set(row, [...(has.get(row) ?? []), id]);
  const was = new Map<AskedRow, LastRow>();
  const refiled = new Set<AskedRow>();
  const isOwn = owning(sorted.workstreams);
  for (const row of asked.rows.values()) {
    yield;
    const best = matching.best(row.stream, isOwn);
    if (!best) continue;
    if (matching.isRefiled(row.stream.threads, row.stream.group, best.row)) {
      refiled.add(row);
      continue;
    }
    was.set(row, best.row);
    give(best.row, row.id);
  }
  // A thread that names two rows is in both, with an ID in each.
  const holders = Map.groupBy(asked.things.values(), ({ ref }) => ref);
  for (const kind of ['thread', 'place'] as const) {
    for (const { id, kind: its, ref, row, group } of asked.things.values()) {
      if (row && refiled.has(row)) continue;
      const rows = its === kind ? matching.of(ref, kind === 'place') : [];
      const old = row && was.get(row);
      if (!rows.length || (old && rows.includes(old))) continue;
      const others = new Set(holders.get(ref)!.map((one) => one.row && was.get(one.row)));
      const to = rows.find((one) => !others.has(one)) ?? rows[0];
      if (kind === 'thread' && matching.isRefiled([ref], group, to)) continue;
      // The place of new work stays with it, when nothing else is left of the row that had it.
      if (kind === 'thread' || old || has.has(to)) give(to, id);
    }
  }
  const ids = new Map([...asked.groups].map(([id, key]) => [key, id]));
  const idOf = (key: string) => ids.get(key) ?? `new ${key}`;
  /** One that has its name from the rules follows them, unless several rows are one now, or none of them is in it. */
  const nameOf = (row: LastRow) => {
    const names = [...was].filter(([, one]) => one === row).map(([{ stream }]) => nameKey(stream.name));
    return row.namedBy === 'plan' || !names.length || (names.length > 1 && names.includes(nameKey(row.name))) ? row.name : '';
  };
  const answer: PlanAnswer = {
    groups: last.groups.map(({ key, name }) => ({ id: idOf(key), name })),
    workstreams: [...has].map(([row, its]) => ({ name: nameOf(row), group: idOf(row.group), has: its })),
  };
  const stood = new Map(last.groups.map(({ key }) => [idOf(key), key]));
  const { sorted: laid, from } = yield* new Answering(facts, work, sorted, asked, answer, { groups: last.groups, stood, hidden }).result();
  const changed = new Map([...from].map(([row, rows]) => [row, rows.reduce<Settled>((all, one) => {
    const { name, group, parts } = settled(one) ?? {};
    return { name: all.name || name, group: all.group || group, parts: all.parts || parts };
  }, {})]));
  const isOwnNow = owning(laid.workstreams);
  const still = new Set(laid.workstreams.filter((row) => {
    const best = row.namedBy === 'plan' ? matching.best(row, isOwnNow) : null;
    return best !== null && best.row.name === row.name && best.part >= 0.5;
  }));
  return { sorted: laid, settled: (row) => changed.get(row), still };
}
