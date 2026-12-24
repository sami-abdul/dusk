import type { Thread, Work } from './facts.js';
import { isTracker, joinPlaces, keysOf, match, placeKey, signsOf, sumOf, type KeptWorkstream, type Things } from './kept.js';
import type { Mentions } from './mentions.js';
import { keyWords, nameKey, says } from './names.js';
import type { SortedWorkstream } from './rules.js';
import type { PlaceShare } from './shares.js';

/*
 * Lays what the person said over the rows of a look. Whoever sorted them, the rules or a plan, knows nothing of it, so
 * the same words have to come to the same list at every look: what the person moved, put together or took out of the list
 * is somebody's own, and every other row gives it up.
 */

/** Some of a workstream, as one row of the look had it. Nothing in it crosses the border of this group, unless the person put it there. */
export interface Part extends Things {
  group: string | null;
}

export interface Laid {
  /** The kept one that it is. Null for one that no look found before. */
  one: KeptWorkstream | null;
  /** The row that the look made of it. Null when the look has it nowhere, or only as part of others. */
  row: SortedWorkstream | null;
  parts: Part[];
}

export interface Overlay {
  /** What belongs in the list. */
  listed: Laid[];
  /** What the person dismissed as out of date. It counts nowhere. */
  hidden: Laid[];
  /** The rows that the person called wrong. What is in them stands under its group. */
  apart: { row: SortedWorkstream; of: KeptWorkstream }[];
  /** Those that come back, with the moment when the person wrote there again. */
  back: ReadonlyMap<KeptWorkstream, number>;
}

interface Laying {
  rows: readonly SortedWorkstream[];
  kept: readonly KeptWorkstream[];
  /** The person's open threads that are in no row. */
  loose: readonly string[];
  /** The ID of the group that a row was found in. */
  groupOf: (row: SortedWorkstream) => string | undefined;
  /** What the person's own words about a workstream name. */
  mentioned: ReadonlyMap<KeptWorkstream, Mentions>;
}

/** Somebody's place by the person's word. */
interface Claim {
  one: KeptWorkstream;
  place: PlaceShare;
  /** Nobody else works there: the person moved it, or wrote that it belongs to this one. */
  isAlone: boolean;
}

/** When the person wrote in a thread, or made it, after that moment. */
const laterIn = ({ own, handed, wroteAt, madeAt }: Thread, until: number) => {
  const at = Math.max(wroteAt, own && !handed ? madeAt : 0);
  return at > until ? at : 0;
};

class Overlaying {
  private readonly byId: ReadonlyMap<string, KeptWorkstream>;
  private readonly threads = new Map<string, KeptWorkstream>();
  private readonly tasks = new Map<string, KeptWorkstream>();
  private readonly places = new Map<string, Claim>();
  private readonly back = new Map<KeptWorkstream, number>();
  private readonly laid = new Map<KeptWorkstream, Laid>();
  private readonly fresh: Laid[] = [];

  constructor(private readonly work: Work, private readonly given: Laying) {
    this.byId = new Map(given.kept.map((one) => [one.id, one]));
    this.claim();
    this.wake();
  }

  lay(): Overlay {
    const { work, given: { rows, kept, groupOf } } = this;
    const wrong = kept.filter((one) => one.given?.dismissed?.why === 'wrong').map((one) => ({ one, ...this.madeOf(one) }));
    const apart = rows.flatMap((row) => {
      const again = wrong.find((one) => this.isAgain(row, one));
      return again ? [{ row, of: again.one }] : [];
    });
    const left = rows.filter((row) => !apart.some((one) => one.row === row));
    const matched = match(work, left, kept.filter((one) => !this.isWrong(this.endOf(one))), { groupOf, may: (row, one) => this.may(row, this.endOf(one)) });
    // Where the look sees the person at work again, it is no longer out of date.
    for (const [row, one] of matched) for (const ref of row.threads) this.notice(this.endOf(one), work.threads.get(ref)!);
    for (const row of left) this.divide(row, matched.get(row));
    this.addClaims();
    for (const one of kept) if (this.stays(one)) this.at(one);
    const all = [...this.laid.values()];
    const listed = all.filter((laid) => !this.isHidden(laid.one!) && (laid.row || this.stays(laid.one!) || this.isAlive(laid)));
    for (const laid of listed) if (!laid.row) this.remember(laid, all);
    return { listed: [...listed, ...this.fresh], hidden: all.filter(({ one }) => this.isHidden(one!)), apart, back: this.back };
  }

  /** What a duplicate went into, and that one after it. */
  private endOf(one: KeptWorkstream): KeptWorkstream {
    let at = one;
    for (const seen = new Set<string>(); at.given?.dismissed?.of && !seen.has(at.id);) {
      seen.add(at.id);
      at = this.byId.get(at.given.dismissed.of) ?? at;
    }
    return at;
  }

  private isWrong({ given }: KeptWorkstream) {
    return given?.dismissed?.why === 'wrong';
  }

  private isHidden(one: KeptWorkstream) {
    return one.given?.dismissed !== undefined && !this.back.has(one);
  }

  /** Whether it is in the list also when a look finds nothing of it. One that has just come back is. */
  private stays(one: KeptWorkstream) {
    const { dismissed, stays, pinned, context, brought } = one.given ?? {};
    return dismissed ? this.back.has(one) : Boolean(stays || pinned || context || brought);
  }

  /** Says whose each thread and place is by the person's word. What they moved by hand goes first, then what they wrote, then what one had when it left the list. */
  private claim() {
    const { work, given: { kept, mentioned } } = this;
    const holding = kept.filter((one) => !this.isWrong(this.endOf(one)));
    const claim = (one: KeptWorkstream, place: PlaceShare, isAlone: boolean) => {
      if (work.places.has(place.id) && !this.places.has(placeKey(place))) this.places.set(placeKey(place), { one, place, isAlone });
    };
    for (const one of holding) {
      for (const place of one.given?.brought ?? []) {
        if (place.part?.by !== 'chosen') claim(one, place, true);
        else for (const id of place.tasks ?? []) if (work.tasks.has(id)) this.tasks.set(id, one);
      }
    }
    const naming = Map.groupBy([...mentioned].flatMap(([one, { places, tasks }]) => [...places, ...tasks.map(({ id }) => id)].map((id) => ({ id, one }))), ({ id }) => id);
    for (const [id, [{ one }, another]] of naming) {
      // Two that name the same place share it, as without these words.
      if (another) continue;
      if (work.places.has(id)) claim(one, { id, part: null, main: true }, true);
      else if (!this.tasks.has(id)) this.tasks.set(id, one);
    }
    for (const one of holding) {
      for (const ref of one.given?.own?.threads ?? []) if (work.threads.has(ref) && !this.threads.has(ref)) this.threads.set(ref, one);
      for (const place of one.given?.own?.places ?? []) claim(one, place, false);
    }
  }

  /** Brings back what is out of date when the person wrote in one of its threads since, or made a new one where nobody else works. */
  private wake() {
    const watched = new Map<string, KeptWorkstream>();
    for (const one of this.given.kept) {
      const end = this.endOf(one);
      if (end.given?.dismissed?.why !== 'out_of_date') continue;
      const { own, brought = [] } = one.given!;
      for (const key of [...own?.threads ?? [], ...[...own?.places ?? [], ...brought].filter((place) => !isTracker(place)).map(({ id }) => id)]) watched.set(key, end);
    }
    if (!watched.size) return;
    for (const thread of this.work.threads.values()) {
      const [its, there] = [watched.get(thread.ref) ?? watched.get(thread.leader ?? ''), watched.get(thread.place ?? '')];
      // An older one of the person's that only lies there is another piece of work.
      const isIts = !thread.own || thread.handed || thread.madeAt > (there?.given?.dismissed?.until ?? 0);
      if (its) this.notice(its, thread);
      else if (there && isIts) this.notice(there, thread);
    }
  }

  private notice(one: KeptWorkstream, thread: Thread) {
    const { dismissed } = one.given ?? {};
    const at = dismissed?.why === 'out_of_date' ? laterIn(thread, dismissed.until) : 0;
    if (at) this.back.set(one, Math.max(at, this.back.get(one) ?? 0));
  }

  /** What a wrong one was made of, with what the person had put into it. */
  private madeOf(one: KeptWorkstream) {
    const its = this.given.kept.filter((other) => this.endOf(other) === one);
    const { until } = one.given!.dismissed!;
    return {
      things: new Set(its.flatMap((other) => [other, ...(other.given?.own ? [other.given.own] : [])]).flatMap(keysOf)), until,
      names: new Set(its.flatMap(({ name, given }) => [name, given?.name ?? name]).map(nameKey)),
    };
  }

  /** Whether a row is what the person called wrong: mostly the same things, or the same name for some of them. */
  private isAgain(row: SortedWorkstream, { things, names, until }: { things: ReadonlySet<string>; names: ReadonlySet<string>; until: number }): boolean {
    const signs = signsOf(this.work, row);
    const same = [...signs.keys()].filter((key) => things.has(key));
    if (!same.length) return false;
    const [isMost, isCalled] = [sumOf(signs, (key) => things.has(key)) * 2 >= sumOf(signs), names.has(nameKey(row.name))];
    const isNew = row.threads.some((ref) => !things.has(ref) && this.work.threads.get(ref)!.own && laterIn(this.work.threads.get(ref)!, until) > 0);
    return (isMost && (isCalled || same.length > 1 || things.size === 1)) || (isCalled && !isNew);
  }

  /** Whether a row can be that one. No open thread of the person's leaves the list with a dismissed one that never had it. */
  private may({ threads }: SortedWorkstream, end: KeptWorkstream): boolean {
    if (!this.isHidden(end)) return true;
    const others = threads.map((ref) => this.work.threads.get(ref)!).filter(({ ref, own, settled }) => own && !settled && this.claimerOf(ref) !== end);
    return !others.length || others.some((thread) => laterIn(thread, end.given!.dismissed!.until) > 0);
  }

  private claimerOf(ref: string): KeptWorkstream | undefined {
    const one = this.threads.get(ref);
    return one && this.endOf(one);
  }

  private at(one: KeptWorkstream): Laid {
    const laid = this.laid.get(one) ?? { one, row: null, parts: [] };
    this.laid.set(one, laid);
    return laid;
  }

  /** Puts something into one by the person's word. */
  private put(one: KeptWorkstream, { threads = [], places = [] }: Partial<Things>) {
    const { parts } = this.at(this.endOf(one));
    let part = parts.find(({ group }) => group === null);
    if (!part) parts.push((part = { group: null, threads: [], places: [] }));
    part.threads.push(...threads);
    part.places.push(...places);
  }

  /** Gives a row to the one that it is, without what is somebody else's by the person's word. */
  private divide(row: SortedWorkstream, one: KeptWorkstream | undefined) {
    const { work } = this;
    const end = one && this.endOf(one);
    const takers = new Map<KeptWorkstream, number>();
    const signs = signsOf(work, row);
    const take = (claimer: KeptWorkstream, key: string) => takers.set(claimer, (takers.get(claimer) ?? 0) + (signs.get(key) ?? 0));
    const other = (claimer: KeptWorkstream | undefined) => (claimer && this.endOf(claimer) !== end ? this.endOf(claimer) : undefined);

    const givenTo = new Map<string, KeptWorkstream>();
    const places = row.places.flatMap((place): PlaceShare[] => {
      const claim = this.places.get(placeKey(place));
      const claimer = other(claim?.one);
      if (claimer && (claim!.isAlone || isTracker(place))) {
        take(claimer, placeKey(place));
        if (claim!.isAlone) givenTo.set(place.id, claimer);
        return [];
      }
      const { main, tasks: picked, ...rest } = place;
      if (claimer && main) take(claimer, placeKey(place));
      const tasks = picked?.filter((id) => !other(this.tasks.get(id)));
      if (place.part?.by === 'chosen' && !tasks?.length) {
        for (const id of picked ?? []) take(other(this.tasks.get(id))!, placeKey(place));
        return [];
      }
      // Several can work in a repository that is one's own.
      return [{ ...rest, ...(tasks?.length ? { tasks } : {}), ...(main && !claimer ? { main } : {}) }];
    });

    const along = new Map<string, KeptWorkstream>();
    const words = keyWords(row.name);
    const goesWithPlace = (thread: Thread) => {
      const taker = givenTo.get(thread.place ?? '');
      if (!taker || !thread.own) return taker;
      const isNamed = says(keyWords(thread.title), words) || [...thread.tasks].some((id) => places.some((place) => place.id === work.tasks.get(id)!.place));
      return isNamed ? undefined : taker;
    };
    // The person's own come first, and whatever works for one of them goes where that goes.
    const threads = row.threads.filter((ref) => {
      const thread = work.threads.get(ref)!;
      const isLed = !thread.own && row.threads.includes(thread.leader ?? '');
      const claimer = other(this.threads.get(ref)) ?? (isLed ? along.get(thread.leader!) : goesWithPlace(thread));
      if (claimer) along.set(ref, claimer);
      return !claimer;
    });
    for (const [ref, claimer] of along) {
      take(claimer, ref);
      this.put(claimer, { threads: [ref] });
    }

    const makesRow = places.some((place) => (place.part ? place.part.by !== 'chosen' : isTracker(place) || place.main || place.starts?.length))
      || threads.some((ref) => work.threads.get(ref)!.own && !work.threads.get(ref)!.settled);
    const part = { group: row.group, threads, places };
    if (takers.size && !makesRow) {
      const [[most]] = [...takers].sort((a, b) => b[1] - a[1]);
      this.at(most).parts.push(part);
    } else if (end) {
      const laid = this.at(end);
      if (end === one) laid.row = row;
      laid.parts.push(part);
    } else this.fresh.push({ one: null, row, parts: [part] });
  }

  /** Adds what is somebody's by the person's word, whatever row it was in. */
  private addClaims() {
    const { work, given: { loose } } = this;
    for (const [ref, one] of this.threads) this.put(one, { threads: [ref] });
    for (const { one, place, isAlone } of this.places.values()) this.put(one, { places: [isAlone ? { ...place, given: true } : place] });
    for (const [id, one] of this.tasks) this.put(one, { places: [{ id: work.tasks.get(id)!.place, part: { by: 'chosen', text: null }, tasks: [id], given: true }] });
    // A thread that names nothing is with the work of its repository.
    for (const ref of loose) {
      const claim = this.places.get(work.threads.get(ref)?.place ?? '');
      if (claim && !this.threads.has(ref) && !this.isHidden(this.endOf(claim.one))) this.put(claim.one, { threads: [ref] });
    }
  }

  /** Whether something in it is open. What only the person's word holds together is over with its last thread. */
  private isAlive({ parts }: Laid): boolean {
    return parts.some(({ group, threads }) => group !== null || threads.some((ref) => this.work.threads.get(ref)!.own && !this.work.threads.get(ref)!.settled));
  }

  /** One that the look has nowhere, and that stays in the list, has what it had and nobody else has now. */
  private remember(laid: Laid, all: readonly Laid[]) {
    const { work } = this;
    const taken = new Set([...all, ...this.fresh].filter((other) => other !== laid).flatMap(({ parts }) => parts.flatMap(keysOf)));
    const { threads, places } = laid.one!;
    this.put(laid.one!, {
      threads: threads.filter((ref) => work.threads.has(ref) && !taken.has(ref)),
      places: places.filter((place) => work.places.has(place.id) && !taken.has(placeKey(place)) && (isTracker(place) || place.main)),
    });
  }
}

export const lay = (work: Work, given: Laying): Overlay => new Overlaying(work, given).lay();

/** All that is in one, each thing once. */
export const thingsOf = ({ parts }: Pick<Laid, 'parts'>): Things => ({
  threads: [...new Set(parts.flatMap(({ threads }) => threads))], places: joinPlaces(parts.flatMap(({ places }) => places)),
});
