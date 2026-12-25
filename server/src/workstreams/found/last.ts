import { Answering, follows, type PlanAnswer } from './answer.js';
import { mayHold, type Thread, type Work, type WorkFacts } from './facts.js';
import { Groups, likeness } from './groups.js';
import { keysOf, placeKey, without } from './kept.js';
import { thingsOf } from './lay.js';
import { areAlike, keyWords, nameKey, partsOf } from './names.js';
import { isOneOwner, Owners, type OwnerFacts, type Things } from './owners.js';
import { isOpen, numbering, overTwo, owning, singly, type Asked, type AskedRow, type Numbered } from './question.js';
import type { PlanAsked } from './plan.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';
import type { Slices } from './slices.js';

interface LastRow extends Pick<SortedWorkstream, 'name' | 'namedBy' | 'others' | 'group' | 'threads' | 'places'> {
  /** It has things of two owners in it. Something worked for both when they came together. */
  isOver?: true;
}
/** What the plan made of the list the last time. */
export interface LastList {
  groups: readonly Pick<Sorted['groups'][number], 'key' | 'name' | 'threads'>[];
  workstreams: readonly LastRow[];
  /** What each open thread of the person's said of its group then. */
  said: Readonly<Record<string, readonly string[]>>;
  /** The threads and places that no plan has got, since the person hid their group or a question had no room for their row. */
  unsent: readonly string[];
  /** Nothing in it is one with another owner's things without a tie. A list from before that was looked at does not have this. */
  byOwner?: true;
  /** Hidden groups remembered after their rows finished while the group stays hidden: key, name, and row counts per positive owner. */
  hiddenOwners?: readonly { key: string; name: string; owners: Readonly<Record<string, number>> }[];
}

/** What the person put before the title of a thread, and the group of T3 that they filed it in. */
const sayings = ({ title, group }: Pick<Thread, 'title' | 'group'>) => [partsOf(title).area, group].map((text) => nameKey(text ?? '')).filter(Boolean);

/** What the list shows of a row. Beside all of a project a part of it says nothing more. */
const inside = ({ threads, places }: Pick<LastRow, 'threads' | 'places'>) => thingsOf({ parts: [{ group: null, threads, places }] });

/** The list that a question is about, and the rows that it had before the person's words went over it. */
interface Unasked extends Pick<Asked, 'sorted' | 'fresh' | 'hidden'> { before: readonly SortedWorkstream[] }

/** What of the last list a plan has got, and what none has. Of a row that is the person's threads and its own places. */
class Placed {
  private readonly unsent: ReadonlySet<string>;
  private readonly known: ReadonlySet<string>;

  constructor(private readonly work: Work, last: LastList | null) {
    this.unsent = new Set(last?.unsent);
    this.known = new Set([...last?.groups.flatMap(({ threads }) => threads) ?? [], ...last?.workstreams.flatMap(keysOf) ?? []]);
  }

  private readonly isPlaced = (key: string) => this.known.has(key) && !this.unsent.has(key);
  private things({ threads, places }: Pick<LastRow, 'threads' | 'places'>, isOwn: (place: PlaceShare) => boolean): string[] {
    return keysOf({ threads: threads.filter((ref) => this.work.threads.get(ref)?.own), places: places.filter(isOwn) });
  }

  /** What of these loose threads no plan has got, or came `apart`. */
  loose(threads: readonly string[], apart?: Pick<ReadonlySet<string>, 'has'>): string[] {
    return threads.filter((ref) => apart?.has(ref) || !this.isPlaced(ref));
  }

  /**
   * What counts as new in a row: the open threads in it, or one place when it has none. What the rules put into a row that
   * the last answer spoke of is not new, unless no plan has got anything of that row. What came `apart` is.
   */
  fresh(row: LastRow, isSaid: boolean, isOwn: (place: PlaceShare) => boolean, apart: ReadonlySet<string>): string[] {
    const its = this.things(row, isOwn);
    const isUnsent = its.some((key) => this.unsent.has(key)) && !its.some(this.isPlaced);
    const isNew = (key: string) => isUnsent || apart.has(key) || this.unsent.has(key) || (!isSaid && !this.known.has(key));
    const open = row.threads.filter((ref) => isOpen(this.work.threads.get(ref)));
    return open.length ? open.filter(isNew) : keysOf({ ...inside(row), threads: [] }).filter(isNew).slice(0, 1);
  }

  /** What no plan has got either when this question is answered, and can get later: what the person hid or took out of the list, and rows without room. */
  left({ sorted: { groups, workstreams }, fresh, hidden, before }: Unasked, { rows, groups: shown }: Pick<Numbered, 'rows' | 'groups'>): string[] {
    const [sent, can, isOwn] = [new Set([...rows.values()].map(({ stream }) => stream)), new Set([...hidden, ...shown.values()]), owning(workstreams)];
    const wasOwn = owning(before);
    const listed = new Set([...groups.flatMap(({ threads }) => threads), ...workstreams.flatMap(keysOf)]);
    const isLeft = (row: SortedWorkstream) => !fresh || keysOf(row).some((key) => fresh.has(key));
    return [
      // A loose thread without room matters too little to be asked about again.
      ...groups.filter(({ key }) => hidden.has(key)).flatMap(({ threads }) => this.loose(threads, fresh)),
      ...workstreams.filter((row) => !sent.has(row) && can.has(row.group) && isLeft(row)).flatMap((row) => this.things(row, isOwn).filter((key) => fresh?.has(key) || !this.isPlaced(key))),
      ...before.flatMap((row) => this.things(row, wasOwn)).filter((key) => !listed.has(key) && (!fresh || fresh.has(key))),
    ];
  }
}

/** What to keep of what no plan has got, once this question about a list is answered. */
export const unsentOf = (first: Unasked, work: Work, question: Pick<Numbered, 'rows' | 'groups'>, last: LastList | null): string[] => new Placed(work, last).left(first, question);

/** What to keep of a list for the next look. Preserves hidden groups' owner counts across answers while the group stays hidden. */
export function keeping(
  facts: OwnerFacts, work: Work, { groups, workstreams }: Sorted, unsent: readonly string[],
  { last = null, hidden }: { last?: LastList | null; hidden?: ReadonlySet<string> } = {},
): LastList {
  const owners = new Owners(facts, work);
  const isOver = overTwo(owners, work, workstreams);
  const hiddenOwners = (() => {
    if (!hidden?.size || !last) return undefined;
    const nameOf = new Map([
      ...(last.hiddenOwners ?? []).map(({ key, name }) => [key, name] as const),
      ...last.groups.map(({ key, name }) => [key, name] as const),
      ...groups.map(({ key, name }) => [key, name] as const),
    ]);
    const nowByGroup = new Map<string, Set<string>>();
    for (const row of workstreams) {
      if (!hidden.has(row.group)) continue;
      const owner = owners.positiveOwnerOf(row);
      if (owner !== null) nowByGroup.set(row.group, (nowByGroup.get(row.group) ?? new Set()).add(owner));
    }
    const wasByGroup = new Map<string, Map<string, number>>();
    for (const row of last.workstreams) {
      if (!hidden.has(row.group)) continue;
      const owner = owners.positiveOwnerOf(row, true);
      if (owner === null) continue;
      const its = wasByGroup.get(row.group) ?? new Map<string, number>();
      wasByGroup.set(row.group, its.set(owner, (its.get(owner) ?? 0) + 1));
    }
    const keptByGroup = new Map((last.hiddenOwners ?? []).map(({ key, owners: held }) => [key, held]));
    const remembered: NonNullable<LastList['hiddenOwners']>[number][] = [];
    for (const key of hidden) {
      const name = nameOf.get(key);
      if (!name) continue;
      const active = nowByGroup.get(key);
      const was = wasByGroup.get(key);
      const prev = keptByGroup.get(key);
      const merged = new Map<string, number>();
      for (const [owner, count] of Object.entries(prev ?? {})) if (count > 0 && !active?.has(owner)) merged.set(owner, count);
      for (const [owner, count] of was ?? []) if (count > 0 && !active?.has(owner)) merged.set(owner, count);
      if (merged.size) remembered.push({ key, name, owners: Object.fromEntries(merged) });
    }
    return remembered.length ? remembered : undefined;
  })();
  return {
    unsent, byOwner: true,
    ...(hiddenOwners ? { hiddenOwners } : {}),
    said: Object.fromEntries([...work.threads.values()].filter(isOpen).map((thread) => [thread.ref, sayings(thread)] as const).filter(([, said]) => said.length)),
    groups: groups.map(({ key, name, threads }) => ({ key, name, threads })),
    workstreams: workstreams.map((row) => { const { name, namedBy, others, group, threads, places } = row; return { name, namedBy, others, group, threads, places, ...(isOver(row) ? { isOver: true } : {}) }; }),
  };
}

/** How much each thing says that two rows are one. */
const THREAD = 3;
const PLACE = 2;
/** All threads of agents together, and what a row has to share at least. */
const AGENTS = 1;
const ENOUGH = 0.5;

/** Finds the row of the last list that a row of today was. */
class Matching {
  private readonly rowsOf = new Map<string, LastRow[]>();

  constructor(private readonly work: Work, private readonly last: LastList, private readonly namesOf: (group: string) => readonly string[]) {
    for (const row of last.workstreams) for (const key of new Set(keysOf(row))) this.rowsOf.set(key, [...(this.rowsOf.get(key) ?? []), row]);
  }

  /** The words of every name that a group is known by. */
  names(group: string): readonly (readonly string[])[] {
    return this.namesOf(group).map(keyWords);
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
    const names = this.namesOf(group).map(keyWords);
    const known = new Set(to.threads.flatMap((ref) => said[ref] ?? []));
    return threads.flatMap((ref) => this.work.threads.get(ref) ?? []).filter(isOpen)
      .some((thread) => sayings(thread).some((text) => !known.has(text) && !said[thread.ref]?.includes(text) && names.some((name) => likeness(name, text.split(' ')) > 0)));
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
      for (const row of rows) { const { sum, parts } = shared.get(row) ?? { sum: 0, parts: 0 }; shared.set(row, { sum: sum + weight, parts: parts + (isPart ? weight : 0) }); }
    };
    const open = threads.filter((ref) => isOpen(this.work.threads.get(ref)));
    for (const ref of threads) if (this.work.threads.has(ref)) add(this.of(ref, false), open.includes(ref) ? THREAD : AGENTS / threads.length);
    for (const place of places.filter(isOwn)) {
      const keys = keysOf({ threads: [], places: [place] });
      for (const key of keys) {
        const rows = this.of(key, true);
        if (rows.length || !this.rowsOf.has(key)) add(rows, PLACE / keys.length, place.part !== null);
      }
    }
    const isNew = open.length > 0 && !open.some((ref) => this.rowsOf.has(ref));
    const names = new Set([name, ...others].map(nameKey));
    const [first] = [...shared].filter(([row, { sum }]) => sum >= ENOUGH && (!isNew || [row.name, ...row.others].some((one) => names.has(nameKey(one)))))
      .sort(([a, x], [b, y]) => y.parts - x.parts || y.sum - x.sum || Number(b.name === name) - Number(a.name === name));
    return first ? { row: first[0], part: first[1].sum / all } : null;
  }

  /** The row of the same group whose name the person gave a new thread, as they read it in the list. */
  called({ group, threads }: Pick<LastRow, 'group' | 'threads'>): LastRow | undefined {
    const titles = new Set(threads.flatMap((ref) => this.work.threads.get(ref) ?? []).filter(isOpen).map(({ title }) => nameKey(partsOf(title).name)));
    return titles.size ? this.last.workstreams.find((row) => row.group === group && [row.name, ...row.others].some((name) => titles.has(nameKey(name)))) : undefined;
  }
}

/**
 * The rules' list, with what they found under the name that a plan gave to another group in that group, since titles
 * say what the person reads. What the person hid stays apart from what they see, and so does a group that they named.
 * "Acme" does not go into an "Acme 2" of theirs either.
 */
function underOneName(sorted: Sorted, last: LastList, { hidden, called }: { hidden: ReadonlySet<string>; called: ReadonlyMap<string, string> }): Sorted {
  const [here, known] = [sorted, last].map(({ groups }) => new Set(groups.map(({ key }) => key)));
  const goesTo = new Map(sorted.groups.filter(({ key, configured }) => !configured && !known.has(key) && !called.has(key)).flatMap(({ key, name }) => {
    const its = last.groups.find((one) => here.has(one.key) && (called.has(one.key) ? areAlike(one.name, name) : nameKey(one.name) === nameKey(name)));
    return its && (!hidden.has(key) || hidden.has(its.key)) ? [[key, its.key] as const] : [];
  }));
  if (!goesTo.size) return sorted;
  const to = (key: string) => goesTo.get(key) ?? key;
  return {
    groups: sorted.groups.filter(({ key }) => !goesTo.has(key)).map((group) => ({ ...group, threads: sorted.groups.filter(({ key }) => to(key) === group.key).flatMap(({ threads }) => threads) })),
    workstreams: sorted.workstreams.map((row) => (goesTo.has(row.group) ? { ...row, group: to(row.group) } : row)), homes: new Map([...sorted.homes].map(([place, key]) => [place, to(key)])),
  };
}

/**
 * The rules' list, with what came since then to a part of a row over two owners in a row of its own when it is not the
 * other owner's. A tie let in only what was there, and nothing else that the rules have together with that by now.
 */
function besideTies(work: Work, sorted: Sorted, last: LastList, matching: Matching, owners: Owners): Sorted {
  if (!last.workstreams.some(({ isOver }) => isOver)) return sorted;
  const [isOwn, wasOwn] = [owning(sorted.workstreams), owning(last.workstreams)];
  return {
    ...sorted, workstreams: sorted.workstreams.flatMap((row) => {
      const old = matching.best(row, isOwn)?.row;
      if (!old?.isOver) return [row];
      const [letIn, was] = [new Set(keysOf(old)), singly(work, { threads: old.threads, places: old.places.filter(wasOwn) })];
      const came = singly(work, { threads: row.threads, places: row.places.filter(isOwn) }).filter((one) => !keysOf(one).some((key) => letIn.has(key)) && was.some((other) => owners.areOthers(one, other)));
      const at = new Set(came.flatMap(({ threads, places }) => [...threads, ...places.map(({ id }) => id)]));
      const gone = new Set([...came.flatMap(keysOf), ...row.threads.filter((ref) => { const thread = work.threads.get(ref); return thread && !letIn.has(ref) && at.has(follows(row, thread) ?? ''); })]);
      if (!gone.size) return [row];
      const left = without(row, gone);
      return [{ ...row, ...left }, { ...row, ...without(row, new Set(keysOf(left))) }];
    }),
  };
}

export interface LaidOver {
  sorted: Sorted;
  /** The rows that stand like that in the last answer. */
  still: ReadonlySet<SortedWorkstream>;
  /** What no plan has placed: open threads of the person's, and one place of a row that has none. What the rules put into a row of the last answer since then is not among them. */
  fresh: ReadonlySet<string>;
}

/**
 * Lays the last answer over today's list, as if the plan had just given it again. So the same checks hold for it, what
 * is new stands where the rules have it, and the plan has to speak only of what is wrong now. Nothing goes out for this.
 * Neither list has anything in it that the person said. That goes on top.
 */
export function* layOver(facts: WorkFacts, work: Work, { sorted: found, hidden, called = new Map() }: Pick<Asked, 'sorted' | 'hidden'> & Pick<PlanAsked, 'called'>, last: LastList): Slices<LaidOver> {
  const here = underOneName(found, last, { hidden, called });
  const given = [...called].map(([key, name]) => ({ key, name }));
  const remembered = (last.hiddenOwners ?? []).filter(({ key }) => hidden.has(key) && !last.groups.some((group) => group.key === key))
    .map(({ key, name }) => ({ key, name, threads: [] as string[] }));
  const lastGroups = [...last.groups, ...remembered];
  const matching = new Matching(work, last, (group) => [...here.groups, ...lastGroups, ...given].flatMap(({ key, name }) => (key === group ? name : [])));
  const owners = new Owners(facts, work);
  const sorted = besideTies(work, here, last, matching, owners);
  const asked = yield* numbering(work, { sorted, settled: () => undefined, hidden: new Set() });
  const has = new Map<LastRow, string[]>();
  const give = (row: LastRow, id: string) => has.set(row, [...(has.get(row) ?? []), id]);
  const was = new Map<AskedRow, LastRow>();
  const refiled = new Set<AskedRow>();
  const isOwn = owning(sorted.workstreams);
  for (const row of asked.rows.values()) {
    yield;
    const { stream } = row;
    const its = matching.best(stream, isOwn)?.row ?? matching.called(stream);
    if (!its) continue;
    if (matching.isRefiled(stream.threads, stream.group, its)) {
      refiled.add(row);
      continue;
    }
    was.set(row, its);
    give(its, row.id);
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
  // What the person filed under a group since then makes that the right one for the rest of it too.
  const not = new Set([...lastGroups.map(({ key }) => key), ...called.keys(), ...[...refiled].map(({ stream: { group } }) => group)]);
  const allGroups = new Groups(facts);
  const rests = [true, false].map((hasOthers) => allGroups.rest(hasOthers));
  const groupByKey = new Map(sorted.groups.map((group) => [group.key, group]));
  const eligible = new Set(sorted.groups.filter(({ key, configured }) => !configured && !not.has(key)).map(({ key }) => key));
  const byGroup = Map.groupBy([...was], ([{ stream }]) => stream.group);
  const now = Map.groupBy(was, ([, row]) => row);
  // Every old row from the last answer with its positive single owner (using current things if open, stored things if finished).
  const oldRows = last.workstreams.map((old) => {
    const matched = now.get(old)?.map(([{ stream }]) => stream) ?? [];
    const things: Things = {
      threads: [...old.threads, ...matched.flatMap(({ threads }) => threads)],
      places: [...old.places, ...matched.flatMap(({ places }) => places)],
    };
    return { old, owner: owners.positiveOwnerOf(things, true) };
  });
  /** Whether both things positively belong to the exact same single owner. */
  const sameOwner = (a: Things, b: Things) => {
    const owner = owners.positiveOwnerOf(a);
    return owner !== null && owners.positiveOwnerOf(b) === owner;
  };
  /** Whether the person (or their settings file) explicitly filed these things into `group` themselves (checked even for Personal/Work). */
  const isFiledIn = (threads: readonly string[], places: readonly PlaceShare[], group: string, owner: string, matchedOld: readonly LastRow[]) => {
    if (places.some(({ id }) => work.places.get(id)?.setting === group)) return true;
    const names = matching.names(group);
    const oldSaid = new Set(matchedOld.flatMap((old) => old.threads.flatMap((ref) => last.said[ref] ?? [])));
    const ownerNames = [...owners.namesOf(owner), ...owners.productsOf(owner)].map(keyWords);
    const open = threads.flatMap((ref) => work.threads.get(ref) ?? []).filter(isOpen);
    const matchesGroup = (text: string) => !oldSaid.has(text) && names.some((name) => likeness(name, text.split(' ')) > 0);
    if (open.some(({ title, group: t3 }) => {
      const filed = nameKey(t3 ?? '');
      if (filed && matchesGroup(filed)) return true;
      const area = nameKey(partsOf(title).area ?? '');
      return Boolean(area && !ownerNames.some((name) => isOneOwner(name, area.split(' '))) && matchesGroup(area));
    })) return true;
    if (facts.ownWorkspaces && open.some(({ title }) => allGroups.byPattern(title) === group)) return true;
    if (rests.includes(group)) return false;
    const target = groupByKey.get(group);
    return Boolean(facts.ownWorkspaces && target?.configured);
  };
  /**
   * One strict rule for hidden owners: a new row or loose thread positively belonging to a single owner whose old rows
   * all stand in hidden groups goes to the hidden group with most of them, unless explicitly filed or isolated.
   */
  const hiddenHome = (things: Pick<SortedWorkstream, 'threads' | 'places'>, group: string): string | undefined => {
    if (!hidden.size || work.apart.has(group)) return undefined;
    const owner = owners.positiveOwnerOf(things);
    if (owner === null) return undefined;
    const counts = new Map<string, number>();
    const mine: LastRow[] = [];
    for (const { old, owner: oldOwner } of oldRows) {
      if (oldOwner !== owner) continue;
      mine.push(old);
      counts.set(old.group, (counts.get(old.group) ?? 0) + 1);
    }
    for (const { key, owners: held } of last.hiddenOwners ?? []) {
      if (hidden.has(key) && !counts.has(key) && (held[owner] ?? 0) > 0) counts.set(key, held[owner]);
    }
    if (!counts.size || ![...counts.keys()].every((key) => hidden.has(key))) return undefined;
    if (isFiledIn(things.threads, things.places, group, owner, mine)) return undefined;
    const [most] = [...counts].sort(([a, its], [b, others]) => others - its || Number(b === group) - Number(a === group) || (a < b ? -1 : 1));
    const to = most?.[0];
    if (!to || to === group || work.apart.has(to)) return undefined;
    if (!things.places.every(({ id }) => mayHold(work, to, id))) return undefined;
    if (!things.threads.every((ref) => mayHold(work, to, work.threads.get(ref)?.place ?? null))) return undefined;
    return to;
  };
  const majorityOf = (key: string, entries: readonly [AskedRow, LastRow][]) => {
    const [most, its] = [...Map.groupBy(entries, ([, { group }]) => group)].find(([, { length }]) => length * 2 > entries.length) ?? [];
    if (most === undefined || most === key || rests.includes(most)) return undefined;
    // Never pull a row out of a hidden group into a visible one.
    if (hidden.has(key) && !hidden.has(most)) return undefined;
    return { to: most, was: its!.map(([row]) => row) };
  };
  const destination = (row: AskedRow): string | undefined => {
    const key = row.stream.group;
    const hiddenTo = hiddenHome(row.stream, key);
    if (hiddenTo) return hiddenTo;
    if (!eligible.has(key)) return undefined;
    const entries = byGroup.get(key) ?? [];
    if (!entries.length) return undefined;
    const own = entries.filter(([old]) => sameOwner(row.stream, old.stream));
    // Follow old rows of the same owner first; when those have no majority, fall back to all rows if that group is visible.
    const ownPlan = own.length ? majorityOf(key, own) : undefined;
    const allPlan = ownPlan ? undefined : majorityOf(key, entries);
    const fitsAll = allPlan && !hidden.has(allPlan.to) && !allPlan.was.some((old) => {
      if (sameOwner(row.stream, old.stream)) return false;
      const hasOwn = allPlan.was.some((one) => sameOwner(row.stream, one.stream));
      return (owners.of(old.stream).size > 0 || !hasOwn) && owners.areTwo(row.stream, old.stream);
    });
    const plan = ownPlan ?? (fitsAll ? allPlan : undefined);
    if (!plan) return undefined;
    // Never enter a hidden group through the visible-majority path; hiddenHome already handled owners whose old rows are all hidden.
    if (hidden.has(plan.to) && !hidden.has(key)) return undefined;
    return plan.to;
  };
  const came = [...asked.rows.values()].flatMap((row) => {
    if (was.has(row) || refiled.has(row)) return [];
    const to = destination(row);
    return to ? [{ row, to }] : [];
  });
  /** One that has its name from the rules follows them, unless several rows are one now, or none of them is in it. */
  const nameOf = (row: LastRow) => {
    const names = (now.get(row) ?? []).map(([{ stream }]) => nameKey(stream.name));
    return row.namedBy === 'plan' || !names.length || (names.length > 1 && names.includes(nameKey(row.name))) ? row.name : '';
  };
  const answer: PlanAnswer = {
    groups: lastGroups.map(({ key, name }) => ({ id: idOf(key), name })),
    // Of two that have one name the first keeps it, and what the person took out of the list stands last.
    workstreams: [
      ...last.workstreams.flatMap((row) => { const its = has.get(row); return its ? [{ name: nameOf(row), group: idOf(row.group), has: its, ...(row.isOver ? { letIn: new Set(keysOf(row)) } : {}) }] : []; }),
      ...came.map(({ row: { id }, to }) => ({ name: '', group: idOf(to), has: [id] })),
    ],
  };
  const stood = new Map(lastGroups.map(({ key }) => [idOf(key), key]));
  const { sorted: rawLaid, said, apart, from } = yield* new Answering(facts, work, sorted, asked, answer, { groups: [...lastGroups, ...given], stood, hidden, given: new Set(called.keys()) }).result();
  const laid = (() => {
    if (!hidden.size) return rawLaid;
    const movedThreads = new Map<string, string[]>();
    const groups = rawLaid.groups.map((group) => {
      const kept: string[] = [];
      for (const ref of group.threads) {
        const place = work.threads.get(ref)?.place ?? null;
        const to = hiddenHome({ threads: [ref], places: place ? [{ id: place, part: null }] : [] }, group.key);
        if (to) movedThreads.set(to, [...(movedThreads.get(to) ?? []), ref]);
        else kept.push(ref);
      }
      return { ...group, threads: kept };
    });
    const homes = new Map(rawLaid.homes);
    for (const [id, home] of homes) {
      const to = hiddenHome({ threads: [], places: [{ id, part: null }] }, home);
      if (to) homes.set(id, to);
    }
    if (!movedThreads.size && [...homes].every(([id, home]) => rawLaid.homes.get(id) === home)) return rawLaid;
    const byKey = new Map(groups.map((group) => [group.key, group]));
    const lastNames = new Map(lastGroups.map(({ key, name }) => [key, name]));
    for (const [to, refs] of movedThreads) {
      const existing = byKey.get(to);
      if (existing) existing.threads.push(...refs);
      else {
        const added = { key: to, name: lastNames.get(to) ?? to, configured: null, threads: [...refs] };
        groups.push(added);
        byKey.set(to, added);
      }
    }
    const used = new Set([...rawLaid.workstreams.map(({ group }) => group), ...homes.values()]);
    for (const to of used) {
      if (!byKey.has(to) && lastNames.has(to)) {
        const added = { key: to, name: lastNames.get(to)!, configured: null, threads: [] };
        groups.push(added);
        byKey.set(to, added);
      }
    }
    return { ...rawLaid, groups: groups.filter(({ key, configured, threads }) => configured || used.has(key) || threads.length > 0), homes };
  })();
  const isOwnNow = owning(laid.workstreams);
  const still = new Set(laid.workstreams.filter((row) => {
    const best = row.namedBy === 'plan' ? matching.best(row, isOwnNow) : null;
    return best !== null && best.row.name === row.name && best.part >= 0.5;
  }));
  const placed = new Placed(work, last);
  // A plan that was asked without a word about owners gets what it put together wrongly once more. After that it stays apart.
  const parted = last.byOwner ? new Set<string>() : apart;
  const isNew = new Set(came.map(({ row: { stream } }) => stream));
  const isSaid = (row: SortedWorkstream) => said.has(row) && !from.get(row)!.every((one) => isNew.has(one));
  const fresh = new Set([...laid.groups.flatMap(({ threads }) => placed.loose(threads, parted)), ...laid.workstreams.flatMap((row) => placed.fresh(row, isSaid(row), isOwnNow, parted))]);
  return { sorted: laid, still, fresh };
}
