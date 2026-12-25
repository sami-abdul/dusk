import type { Thread, Work } from './facts.js';
import { changedOf, isTracker, joinPlaces, keysOf, match, placeKey, signsOf, sumOf, without, type KeptWorkstream, type Things } from './kept.js';
import type { Mentions } from './mentions.js';
import { keyWords, nameKey, says } from './names.js';
import type { Sorted, SortedWorkstream } from './rules.js';
import { picks, type PlaceShare } from './shares.js';

/*
 * Lays what the person said over the rows of a look. Whoever sorted them, the rules or a plan, knows nothing of it, so
 * the same words have to come to the same list at every look: what the person moved, put together or took out of the list
 * is somebody's own, and every other row gives it up.
 */

/** Some of a workstream, as one row of the look had it. Nothing in it crosses the border of this group, unless the person put it there. */
export interface Part extends Things {
  group: string | null;
  foundIn?: readonly string[];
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
  /** What the person called wrong. What is in it stands under its group. */
  apart: Laid[];
  /** Those that come back, with the moment when the person wrote there again. */
  back: ReadonlyMap<KeptWorkstream, number>;
}

interface Laying {
  sorted: Sorted;
  kept: readonly KeptWorkstream[];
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

/** What the person called wrong. */
interface Wrong {
  one: KeptWorkstream;
  /** What nobody else in the list had then, and with it what it shared with others. */
  own: ReadonlySet<string>;
  had: ReadonlySet<string>;
  names: ReadonlySet<string>;
}

/** What each one went into when the person called it a duplicate, and that one after it. One that is no duplicate is itself. */
export function endsOf(kept: readonly KeptWorkstream[]): (one: KeptWorkstream) => KeptWorkstream {
  const byId = new Map(kept.map((one) => [one.id, one]));
  return (one) => {
    let at = one;
    for (const seen = new Set<string>(); at.given?.dismissed?.of && !seen.has(at.id);) {
      seen.add(at.id);
      at = byId.get(at.given.dismissed.of) ?? at;
    }
    return at;
  };
}

/** When the person wrote in a thread, or made it, after that moment. */
const laterIn = ({ own, handed, wroteAt, madeAt }: Thread, until: number) => {
  const at = Math.max(wroteAt, own && !handed ? madeAt : 0);
  return at > until ? at : 0;
};

class Overlaying {
  private readonly endOf: ReturnType<typeof endsOf>;
  private readonly threads = new Map<string, KeptWorkstream>();
  /** `isGiven` is said of what the person picked themself. */
  private readonly tasks = new Map<string, { one: KeptWorkstream; isGiven: boolean }>();
  private readonly places = new Map<string, Claim>();
  private readonly back = new Map<KeptWorkstream, number>();
  private readonly held = new Set<KeptWorkstream>();
  private readonly laid = new Map<KeptWorkstream, Laid>();
  private readonly fresh: Laid[] = [];

  constructor(private readonly work: Work, private readonly given: Laying) {
    this.endOf = endsOf(given.kept);
    this.claim();
    this.wake();
  }

  lay(): Overlay {
    const { work, given: { sorted: { workstreams: rows }, kept, groupOf } } = this;
    let left: readonly SortedWorkstream[] = rows;
    const again: [SortedWorkstream, KeptWorkstream][] = [];
    for (const wrong of kept.filter((one) => this.isWrong(one)).map((one) => this.madeOf(one))) {
      const all = left;
      left = all.flatMap((row) => {
        if (!this.isAgain(row, wrong)) return [row];
        const rest = this.besides(row, wrong, all);
        const stay = new Set(rest.flatMap(({ threads }) => threads));
        again.push([{ ...row, threads: row.threads.filter((ref) => !stay.has(ref)) }, wrong.one]);
        return rest;
      });
    }
    const matched = match(work, left, kept.filter((one) => !this.isWrong(this.endOf(one))), { groupOf, may: (row, one) => this.may(row, one) });
    // Where the look sees the person at work again, it is no longer out of date.
    for (const [row, one] of matched) for (const ref of row.threads) this.notice(this.endOf(one), work.threads.get(ref)!);
    this.hold(matched);
    const found = new Set(matched.values());
    // What the person gave to somebody goes there also from a row that is wrong.
    for (const [row, one] of [...left.map((row) => [row, matched.get(row)] as const), ...again]) this.divide(row, one, found);
    this.addClaims();
    for (const one of kept) if (this.stays(one)) this.at(one);
    const [apart, laid] = [true, false].map((isWrong) => [...this.laid.values()].filter(({ one }) => this.isWrong(one!) === isWrong));
    const listed = laid.filter((its) => !this.isHidden(its.one!) && (its.row || this.stays(its.one!) || this.isAlive(its)));
    for (const its of listed) if (!its.row) this.remember(its, laid);
    return { listed: [...listed, ...this.fresh], hidden: laid.filter(({ one }) => this.isHidden(one!)), apart, back: this.back };
  }

  private isWrong({ given }: KeptWorkstream) {
    return given?.dismissed?.why === 'wrong';
  }

  private isHidden(one: KeptWorkstream) {
    return one.given?.dismissed !== undefined && !this.back.has(one);
  }

  /** Whether it is in the list also when a look finds nothing of it. One that has just come back is. */
  private stays(one: KeptWorkstream) {
    const { dismissed, stays, pinned, context, brought, broughtThreads } = one.given ?? {};
    return dismissed ? this.back.has(one) : Boolean(stays || pinned || context || brought || broughtThreads || this.held.has(one));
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
        else for (const id of place.tasks ?? []) if (work.tasks.has(id)) this.tasks.set(id, { one, isGiven: true });
      }
      for (const { ref } of one.given?.broughtThreads ?? []) if (work.threads.has(ref) && !this.threads.has(ref)) this.threads.set(ref, one);
    }
    const naming = Map.groupBy([...mentioned].flatMap(([one, { places, tasks }]) => [...places, ...tasks.map(({ id }) => id)].map((id) => ({ id, one }))), ({ id }) => id);
    for (const [id, [{ one }, another]] of naming) {
      // Two that name the same place share it, as without these words.
      if (another) continue;
      if (work.places.has(id)) claim(one, { id, part: null, main: true }, true);
      else if (!this.tasks.has(id)) this.tasks.set(id, { one, isGiven: true });
    }
    for (const one of holding) {
      for (const ref of one.given?.own?.threads ?? []) if (work.threads.has(ref) && !this.threads.has(ref)) this.threads.set(ref, one);
      for (const place of one.given?.own?.places ?? []) {
        // What came to it by the person's word goes by that word again once it is back, and they can take it away.
        if (place.given && !one.given!.dismissed) continue;
        if (place.part?.by !== 'chosen') claim(one, place, false);
        // The tasks that its threads name go where these go. Those that the person named for a duplicate go into the other one.
        else if (place.given && this.endOf(one) !== one) for (const id of place.tasks ?? []) if (work.tasks.has(id) && !this.tasks.has(id)) this.tasks.set(id, { one, isGiven: true });
      }
    }
  }

  /** Brings back what is out of date when the person wrote in one of its threads since, or made a new one where nobody else works. */
  private wake() {
    const watched = new Map<string, KeptWorkstream>();
    for (const one of this.given.kept) {
      const end = this.endOf(one);
      if (end.given?.dismissed?.why !== 'out_of_date') continue;
      const { own, brought = [], broughtThreads = [] } = one.given!;
      for (const key of [...own?.threads ?? [], ...broughtThreads.map(({ ref }) => ref), ...[...own?.places ?? [], ...brought].filter((place) => !isTracker(place)).map(({ id }) => id)]) watched.set(key, end);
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
  private madeOf(one: KeptWorkstream): Wrong {
    const its = this.given.kept.filter((other) => this.endOf(other) === one);
    const own = its.flatMap(({ given }) => given?.own ?? []);
    return { one, own: new Set(own.flatMap(keysOf)), had: new Set([...its, ...own].flatMap(keysOf)), names: new Set(its.flatMap(({ name, given }) => [name, given?.name ?? name]).map(nameKey)) };
  }

  /** Whether a row is what the person called wrong: mostly things that only that one had, or its name for some of them. What it shared with others says nothing. */
  private isAgain(row: SortedWorkstream, { own, had, names }: Wrong): boolean {
    const signs = signsOf(this.work, row);
    const same = [...signs.keys()].filter((key) => had.has(key));
    if (names.has(nameKey(row.name))) return same.some((key) => !own.size || own.has(key) || this.work.threads.has(key));
    const its = sumOf(signs, (key) => own.has(key));
    return its > 0 && its * 2 >= sumOf(signs, (key) => own.has(key) || !had.has(key)) && (same.length > 1 || had.size === 1);
  }

  /**
   * What else is in such a row, and in no other one: the work of somebody in the list, when this look made one row of the two,
   * or a new thread of the person's that has one of its names. All else in it stands under its group.
   */
  private besides(row: SortedWorkstream, { had }: Wrong, rows: readonly SortedWorkstream[]): SortedWorkstream[] {
    const { work, given: { kept } } = this;
    const elsewhere = new Set(rows.filter((other) => other !== row).flatMap(keysOf));
    const isNew = (key: string) => !had.has(key) && !elsewhere.has(key);
    const news = row.threads.filter((ref) => this.isOpenThread(ref) && isNew(ref));
    const places = row.places.filter((place) => place.part?.by !== 'chosen' && (isTracker(place) || place.main)).map(placeKey).filter(isNew);
    const others = kept.filter((one) => one.shown && !one.given?.dismissed && keysOf(one).some((key) => news.includes(key) || places.includes(key)));
    const titles = news.map((ref) => keyWords(work.threads.get(ref)!.title));
    const name = others[0]?.name ?? [row.name, ...row.others].find((one) => titles.some((title) => says(title, keyWords(one))));
    if (name === undefined) return [];
    // Somebody keeps what they had in common with it, and a new thread lives where it works.
    const stay = new Set(others.length ? others.flatMap(keysOf) : news.map((ref) => work.threads.get(ref)!.place ?? ''));
    const gone = new Set([...had].filter((key) => !stay.has(key)));
    const isGone = ({ ref, own, leader, place }: Thread) => gone.has(own ? ref : leader ?? place ?? '');
    return [{ ...row, name, others: [], places: without(row, gone).places, threads: row.threads.filter((ref) => !isGone(work.threads.get(ref)!)) }];
  }

  /** Whether a row can be that one. No open thread of the person's leaves the list with a dismissed one that never had it. */
  private may({ threads }: SortedWorkstream, one: KeptWorkstream): boolean {
    const end = this.endOf(one);
    if (!this.isHidden(end)) return true;
    const others = threads.filter((ref) => this.isOpenThread(ref) && !one.threads.includes(ref) && this.claimerOf(ref) !== end);
    return !others.length || others.some((ref) => laterIn(this.work.threads.get(ref)!, end.given!.dismissed!.until) > 0);
  }

  private claimerOf(ref: string): KeptWorkstream | undefined {
    const one = this.threads.get(ref);
    return one && this.endOf(one);
  }

  /**
   * What the person changed stays, also when a look has no row for it any more: it made one of it and another, shared it
   * out, or takes its thread for one about all of the group. What it had is its own then, unless another one had that too.
   */
  private hold(matched: ReadonlyMap<SortedWorkstream, KeptWorkstream>) {
    const { work, given: { kept } } = this;
    const found = new Set([...matched.values()].map((one) => this.endOf(one)));
    const lost = [...changedOf(kept)].filter((one) => !found.has(one));
    if (!lost.length) return;
    // What a look gives to one, and the person's word takes out of it again, that one did not have.
    const taken = new Set([...[...found].flatMap((one) => keysOf(one.had ?? one)), ...this.threads.keys(), ...this.places.keys(), ...this.tasks.keys()]);
    for (const one of lost) {
      const its = this.leftOf(one, taken);
      if (!this.isOpen(its)) continue;
      for (const ref of its.threads) this.threads.set(ref, one);
      for (const place of its.places) {
        if (place.part?.by !== 'chosen') this.places.set(placeKey(place), { one, place, isAlone: false });
        else for (const id of place.tasks!) if (work.tasks.has(id)) this.tasks.set(id, { one, isGiven: false });
      }
      this.held.add(one);
    }
  }

  /** What is still there of all that one had, and that nobody else has. */
  private leftOf(one: KeptWorkstream, taken: ReadonlySet<string>): Things {
    const { work } = this;
    const { threads, places } = without(one, taken);
    /** Whether a thread left it with a repository that the person gave to another one. */
    const wentAlong = (ref: string) => {
      const claim = this.places.get(work.threads.get(ref)!.place ?? '');
      return claim?.isAlone === true && this.endOf(claim.one) !== one && one.had?.threads.includes(ref) === false;
    };
    return {
      threads: threads.filter((ref) => work.threads.has(ref) && !wentAlong(ref)),
      places: places.filter((place) => work.places.has(place.id) && (isTracker(place) || place.main)),
    };
  }

  /** Whether something in these is open. */
  private isOpen({ threads, places }: Things): boolean {
    const { tasks, pulls } = this.work;
    return threads.some((ref) => this.isOpenThread(ref)) || places.some((place) => (isTracker(place)
      ? [...tasks.values()].some((task) => task.open && task.place === place.id && picks(place, task)) : [...pulls.values()].some((pull) => pull.place === place.id)));
  }

  private isOpenThread(ref: string) {
    const { own, settled } = this.work.threads.get(ref)!;
    return own && !settled;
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
  private divide(row: SortedWorkstream, one: KeptWorkstream | undefined, found: ReadonlySet<KeptWorkstream>) {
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
      const tasks = picked?.filter((id) => !other(this.tasks.get(id)?.one));
      if (place.part?.by === 'chosen' && !tasks?.length) {
        for (const id of picked ?? []) take(other(this.tasks.get(id)?.one)!, id);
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
      // A repository that others work in too shows beside each thread there, unless the person gave it to one alone.
      const shared = row.places.filter(({ id, part }) => !part && id === work.threads.get(ref)!.place && !givenTo.has(id) && !this.places.get(id)?.isAlone);
      this.put(claimer, { threads: [ref], places: shared.map(({ id }) => ({ id, part: null })) });
    }

    const makesRow = places.some((place) => (place.part ? place.part.by !== 'chosen' : isTracker(place) || place.main || place.starts?.length))
      || threads.some((ref) => this.isOpenThread(ref));
    const part = { group: row.group, foundIn: row.foundIn, threads, places };
    if (takers.size && !makesRow) {
      const [[most]] = [...takers].sort((a, b) => b[1] - a[1]);
      this.at(most).parts.push(part);
    } else if (end) {
      const laid = this.at(end);
      // A plan sees a duplicate as part of the one that it went into, so a row with something of both is that one.
      if (end === one || (!found.has(end) && !laid.row && [...keysOf(end), ...(end.given?.own ? keysOf(end.given.own) : [])].some((key) => signs.has(key)))) laid.row = row;
      laid.parts.push(part);
    } else this.fresh.push({ one: null, row, parts: [part] });
  }

  /** Adds what is somebody's by the person's word, whatever row it was in. */
  private addClaims() {
    const { work, given: { sorted } } = this;
    for (const [ref, one] of this.threads) this.put(one, { threads: [ref] });
    for (const { one, place, isAlone } of this.places.values()) this.put(one, { places: [isAlone ? { ...place, given: true } : place] });
    for (const [id, { one, isGiven }] of this.tasks) this.put(one, { places: [{ id: work.tasks.get(id)!.place, part: { by: 'chosen', text: null }, tasks: [id], ...(isGiven ? { given: true } : {}) }] });
    // A thread that names nothing is with the work of its repository.
    for (const ref of sorted.groups.flatMap(({ threads }) => threads)) {
      const claim = this.places.get(work.threads.get(ref)?.place ?? '');
      if (claim && !this.threads.has(ref) && !this.isHidden(this.endOf(claim.one))) this.put(claim.one, { threads: [ref] });
    }
  }

  /** Whether something in it is open. What only the person's word holds together is over with its last thread. */
  private isAlive({ parts }: Laid): boolean {
    return parts.some(({ group, threads }) => group !== null || threads.some((ref) => this.isOpenThread(ref)));
  }

  /** One that the look has nowhere, and that stays in the list, has what it had and nobody else has now. */
  private remember(laid: Laid, all: readonly Laid[]) {
    const others = [...all, ...this.fresh].filter((other) => other !== laid).flatMap(({ parts }) => parts);
    this.put(laid.one!, this.leftOf(laid.one!, new Set(others.flatMap(keysOf))));
  }
}

export const lay = (work: Work, given: Laying): Overlay => new Overlaying(work, given).lay();

/** All that is in one, each thing once. Where it has all of a project, a part of that says nothing more. */
export function thingsOf({ parts }: Pick<Laid, 'parts'>): Things {
  const places = joinPlaces(parts.flatMap((part) => part.places));
  const whole = new Set(places.filter(({ part }) => !part).map(({ id }) => id));
  return { threads: [...new Set(parts.flatMap(({ threads }) => threads))], places: places.filter(({ id, part }) => !part || !whole.has(id)) };
}
