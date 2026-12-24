import { Answering, type PlanAnswer } from './answer.js';
import type { Work, WorkFacts } from './facts.js';
import type { SortedGroup } from './groups.js';
import { numbering, type Asked, type AskedRow, type Settled } from './question.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';
import type { Slices } from './slices.js';

type LastRow = Pick<SortedWorkstream, 'name' | 'namedBy' | 'group' | 'threads' | 'places'>;
/** What the plan made of the list the last time. */
export interface LastList {
  groups: readonly Pick<SortedGroup, 'key' | 'name'>[];
  workstreams: readonly LastRow[];
}

/** What to keep of a list for the next look. */
export const keeping = ({ groups, workstreams }: Sorted): LastList => ({
  groups: groups.map(({ key, name }) => ({ key, name })),
  workstreams: workstreams.map(({ name, namedBy, group, threads, places }) => ({ name, namedBy, group, threads, places })),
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

  constructor(private readonly work: Work, last: LastList) {
    for (const row of last.workstreams) for (const key of [...row.threads, ...row.places.map(placeKey)]) this.rowsOf.set(key, [...(this.rowsOf.get(key) ?? []), row]);
  }

  /** The rows that had this. A repository that several of them shared says nothing. */
  of(key: string, isPlace: boolean): readonly LastRow[] {
    const rows = this.rowsOf.get(key) ?? [];
    return !isPlace || rows.length < 2 ? rows : rows.filter(({ places }) => places.some((one) => one.main && placeKey(one) === key));
  }

  /** The row that shares most with this one, and how much of this one that is. */
  best({ name, threads, places }: Pick<SortedWorkstream, 'name' | 'threads' | 'places'>): { row: LastRow; part: number } | null {
    const shared = new Map<LastRow, number>();
    let all = 0;
    const add = (rows: readonly LastRow[], weight: number) => {
      all += weight;
      for (const row of rows) shared.set(row, (shared.get(row) ?? 0) + weight);
    };
    for (const ref of threads) {
      const thread = this.work.threads.get(ref);
      if (thread) add(this.of(ref, false), thread.own && !thread.settled ? THREAD : AGENTS / threads.length);
    }
    for (const place of places) {
      const rows = this.of(placeKey(place), true);
      if (rows.length || !this.rowsOf.has(placeKey(place))) add(rows, PLACE);
    }
    const [first] = [...shared].sort(([a, x], [b, y]) => y - x || Number(b.name === name) - Number(a.name === name));
    return first && first[1] >= ENOUGH ? { row: first[0], part: first[1] / all } : null;
  }
}

/**
 * Lays the last answer over today's list, as if the plan had just given it again. So the same checks hold for it, what
 * is new stands where the rules have it, and the plan has to speak only of what is wrong now. Nothing goes out for this.
 */
export function* layOver(facts: WorkFacts, work: Work, { sorted, settled }: Pick<Asked, 'sorted' | 'settled'>, last: LastList): Slices<Pick<Asked, 'sorted' | 'settled' | 'still'>> {
  const matching = new Matching(work, last);
  const asked = yield* numbering(work, { sorted, settled: (row) => ({ ...settled(row), hidden: false }), hidden: new Set() });
  const has = new Map<LastRow, string[]>();
  const give = (row: LastRow, id: string) => has.set(row, [...(has.get(row) ?? []), id]);
  const was = new Map<AskedRow, LastRow>();
  for (const row of asked.rows.values()) {
    yield;
    const best = matching.best(row.stream);
    if (!best) continue;
    was.set(row, best.row);
    give(best.row, row.id);
  }
  for (const { id, kind, ref, row } of asked.things.values()) {
    const rows = matching.of(ref, kind === 'place');
    const its = row && was.get(row);
    if (rows.length && !(its && rows.includes(its))) give(rows[0], id);
  }
  const ids = new Map([...asked.groups].map(([id, key]) => [key, id]));
  const idOf = (key: string) => ids.get(key) ?? `new ${key}`;
  const answer: PlanAnswer = {
    groups: last.groups.map(({ key, name }) => ({ id: idOf(key), name })),
    workstreams: [...has].map(([{ name, namedBy, group }, its]) => ({ name: namedBy === 'plan' ? name : '', group: idOf(group), has: its })),
  };
  const { sorted: laid, from } = yield* new Answering(facts, work, sorted, asked, answer).result();
  const changed = new Map([...from].map(([row, rows]) => [row, rows.reduce<Settled>((all, one) => {
    const { name, group, parts, hidden } = settled(one) ?? {};
    return { name: all.name || name, group: all.group || group, parts: all.parts || parts, hidden: all.hidden || hidden };
  }, {})]));
  const still = new Set(laid.workstreams.filter((row) => {
    const best = row.namedBy === 'plan' ? matching.best(row) : null;
    return best !== null && best.row.name === row.name && best.part >= 0.5;
  }));
  return { sorted: laid, settled: (row) => changed.get(row), still };
}
