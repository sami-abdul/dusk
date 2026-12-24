import { isMe, type Place, type Thread, type Work, type WorkFacts } from './facts.js';
import { likeness, SUFFIX } from './groups.js';
import { isKind, isName, keyWords, nameKey, partsOf } from './names.js';
import type { PlaceShare } from './shares.js';

/*
 * Whose something is. Every client has a website, an API and agents, so a name alone never makes one thing of what two
 * owners have. A repository is its account's, and in the person's own account anybody's work can lie. A project is the
 * account's whose repositories name its tasks. A thread is whatever stands before its name. Two owners share a piece of
 * work only where a thread, a branch or a pull request works for both.
 */

type Words = readonly string[];

/** What can be one piece of work with something else. */
export interface Things {
  threads: Iterable<string>;
  places: Iterable<Pick<PlaceShare, 'id' | 'part'>>;
}

/** What is known of the owner of some things. */
interface Whose {
  /** The accounts, and what the person put before a title. */
  who: readonly Words[];
  /** Whether an account is among them. */
  hasAccount: boolean;
  /** The trackers with their workspace and team, and the groups of the settings file. */
  homes: ReadonlySet<string>;
  settings: ReadonlySet<string>;
  /** What the things stand under, and what they are called themselves. An owner of that name is no other one. */
  under: readonly Words[];
  called: readonly Words[];
}

/** So many times names no accident. */
const OFTEN = 3;
/** Most of what names the tasks of one project, and nearly all that names those of a team or a tracker. */
const MOST = 2 / 3;
const NEARLY_ALL = 0.75;
/** The person's own account. The projects that only its repositories name can be anybody's. */
const OWN = '';

type Counts = Map<string, Map<string, number>>;
const count = (counts: Counts, key: string, one: string, times: number) => {
  const held = counts.get(key) ?? new Map<string, number>();
  counts.set(key, held.set(one, (held.get(one) ?? 0) + times));
};
/** The one that has this part of all, and is there so many times. */
const sure = (counts: ReadonlyMap<string, number> | undefined, least: number, part: number): string | undefined => {
  const all = [...counts ?? []];
  const sum = all.reduce((held, [, times]) => held + times, 0);
  return all.find(([, times]) => times >= least && times >= sum * part)?.[0];
};
const only = <T>(all: Iterable<T>): T | undefined => { const [one, ...more] = new Set(all); return more.length ? undefined : one; };
const meet = (some: ReadonlySet<string>, others: ReadonlySet<string>) => [...some].some((one) => others.has(one));

/** Whether two names say one owner: "Northwind" and `northwind-labs`, "Acme" and `acme-health`, or "PCC" and `patient-care-centre`. */
export function isOneOwner(a: Words, b: Words): boolean {
  if (likeness(a, b) > 0) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length === long.length || short.join('').length < 3) return false;
  return short.every((word, i) => word === long[i]) || (short.length === 1 && short[0].length === long.length && long.every((word, i) => word[0] === short[0][i]));
}
/** Whether something is called after an owner, as the project "Boiler Shop" and the repository `boiler-shop-site` are after `boiler-shop`. */
function isCalledAfter(name: Words, owner: Words): boolean {
  let end = owner.length;
  while (end > 1 && SUFFIX.has(owner[end - 1])) end--;
  const words = owner.slice(0, end);
  return words.join('').length > 2 && (name.join('') === words.join('') || (name.length >= end && words.every((word, i) => word === name[i])));
}

/** What the person says of whose a thread is: what stands before its name, and the group of T3 that they filed it in. */
const labelsOf = ({ title, group }: Pick<Thread, 'title' | 'group'>): string[] => {
  const { area } = partsOf(title);
  return [...new Set([area && isName(area) ? area : '', group ?? ''].filter((text) => nameKey(text)))];
};

export class Owners {
  /** The account of each repository. The person's own is none. */
  private readonly accountAt = new Map<string, string>();
  private readonly accounts: ReadonlySet<string>;
  /** The workspace of the tracker that a project is in, as the addresses of its tasks have it. */
  private readonly workspaceAt = new Map<string, string>();
  /** Whose repositories name the tasks of a project, of a team's projects and of all in a tracker's workspace. */
  private readonly named: Counts = new Map();
  /** The one tracker that nothing says anything of, with the one account that has none. */
  private readonly left: { tracker: string; account: string } | null;
  /** The labels that name an owner, each with the accounts that its threads work in. */
  private readonly labels = new Map<string, Set<string>>();
  private readonly held = new Map<string, Whose>();

  constructor({ me }: Pick<WorkFacts, 'me'>, private readonly work: Work) {
    const repositories = [...work.places.values()].filter(({ kind }) => kind === 'repository');
    for (const { id, name } of repositories) {
      const [account, ...rest] = name.toLowerCase().split('/');
      if (rest.length && !isMe(account, me)) this.accountAt.set(id, account);
    }
    this.accounts = new Set(this.accountAt.values());
    for (const { place, issue: { url } } of work.tasks.values()) {
      if (this.workspaceAt.has(place) || !URL.canParse(url)) continue;
      const [workspace, ...rest] = new URL(url).pathname.split('/').filter(Boolean);
      this.workspaceAt.set(place, rest.length ? workspace.toLowerCase() : '');
    }
    for (const { id, serves } of repositories) {
      for (const [project, times] of serves) {
        const place = work.places.get(project)!;
        for (const key of [project, ...this.teamsOf(place), this.trackerOf(place)]) count(this.named, key, this.accountAt.get(id) ?? OWN, times);
      }
    }
    this.left = null;
    this.left = this.findLeft([...work.places.values()].filter(({ scope }) => scope !== null));

    const own = [...work.threads.values()].filter((thread) => thread.own);
    const names = Map.groupBy(own.flatMap((thread) => labelsOf(thread).map((label) => ({ label, thread }))), ({ label }) => nameKey(label));
    for (const [key, all] of names) {
      // "Launch: Orbit" alone says what kind of work it is. Beside a "Launch: Tally" it says where the person puts both.
      if (isKind(all[0].label) && new Set(all.map(({ thread }) => nameKey(partsOf(thread.title).name))).size < 2) continue;
      this.labels.set(key, new Set(all.flatMap(({ thread }) => this.accountsIn(thread))));
    }
  }

  /** Who these things are of: accounts, and what the person puts before their titles. Empty when nothing says it. */
  of(things: Things): ReadonlySet<string> {
    return new Set(this.whose(things).who.map((words) => words.join(' ')));
  }

  /** The account that a repository is in, or that works on the tasks of a project. Null when it is the person's own, or when nobody knows. */
  accountOf(id: string): string | null {
    const place = this.work.places.get(id);
    if (!place || place.scope === null) return this.accountAt.get(id) ?? null;
    const calls = [place.name, ...place.over].map(keyWords);
    const [its, tracker] = [this.named.get(id), this.trackerOf(place)];
    const found = sure(its, OFTEN, MOST) ?? [...this.accounts].find((account) => calls.some((name) => isCalledAfter(name, keyWords(account))))
      ?? only(this.teamsOf(place).map((team) => sure(this.named.get(team), OFTEN, NEARLY_ALL))) ?? sure(this.named.get(tracker), OFTEN, NEARLY_ALL)
      ?? [...this.accounts].find((account) => isOneOwner(keyWords(account), keyWords(this.workspaceAt.get(id) ?? ''))) ?? sure(its, 1, 1) ?? (this.left?.tracker === tracker ? this.left.account : undefined);
    return found || null;
  }

  /**
   * Whether these are the things of two owners, and nothing works for both. One group of the settings file proves nothing,
   * since several clients can be in it.
   */
  areTwo(one: Things, other: Things): boolean {
    const [a, b] = [this.whose(one), this.whose(other)];
    const isSaid = ({ who }: Whose, { under, called }: Whose) => who.some((name) => under.some((its) => isOneOwner(name, its)) || called.some((its) => isCalledAfter(its, name)));
    return !isSaid(a, b) && !isSaid(b, a) && this.isApart(a, b) && !this.areTied(one, other);
  }

  /** Whether a thread, a branch or a pull request works in both. */
  areTied(one: Things, other: Things): boolean {
    const [here, there] = [one, other].map(({ places }) => new Set([...places].map(({ id }) => id)));
    const isTie = ({ threads }: Things, own: ReadonlySet<string>, others: ReadonlySet<string>) => [...threads].some((ref) => {
      const thread = this.work.threads.get(ref);
      const at = thread ? this.placesOf(thread) : [];
      return at.some((id) => others.has(id)) && (thread!.own || at.some((id) => own.has(id)));
    }) || [...own].some((id) => [...this.work.places.get(id)?.serves.keys() ?? []].some((project) => others.has(project)));
    return isTie(one, here, there) || isTie(other, there, here);
  }

  /** Whether what is known of both makes two of them, when no name of one is in the other. */
  private isApart(a: Whose, b: Whose): boolean {
    if ((a.who.length && b.who.length) || (a.settings.size && b.settings.size && !meet(a.settings, b.settings))) return true;
    // Of one at least nobody knows more than the tracker that it is in.
    const [unknown, known] = a.who.length ? [b, a] : [a, b];
    return unknown.homes.size > 0 && !meet(unknown.homes, known.homes) && (known.who.length ? known.hasAccount : known.homes.size > 0);
  }

  private trackerOf({ id, kind }: Place): string {
    return `${kind}/${this.workspaceAt.get(id) ?? ''}`;
  }

  /** The teams of a project in Linear, whose letters stand before the numbers of its tasks. Plane has none, so all of its workspace is one. */
  private teamsOf(place: Place): string[] {
    if (place.scope === null) return [];
    return place.kind === 'linear' && place.codes.size ? [...place.codes].map((code) => `${this.trackerOf(place)}/${code}`) : [this.trackerOf(place)];
  }

  /** Of one tracker and one account that are both left over, each belongs to the other. */
  private findLeft(projects: readonly Place[]): Owners['left'] {
    const known = new Set(projects.map(({ id }) => this.accountOf(id)));
    const silent = Map.groupBy(projects, (place) => this.trackerOf(place));
    const tracker = only([...silent].filter(([key, all]) => !this.named.has(key) && all.every(({ id }) => this.accountOf(id) === null)).map(([key]) => key));
    const account = only([...this.accounts].filter((one) => !known.has(one)));
    return tracker !== undefined && account !== undefined ? { tracker, account } : null;
  }

  /** Where a thread works: its own place, those of its pull requests and the projects whose tasks it names. */
  private placesOf({ place, pulls, tasks }: Thread): string[] {
    return [...(place ? [place] : []), ...[...pulls].flatMap((id) => this.work.pulls.get(id)?.place ?? []), ...[...tasks].flatMap((id) => this.work.tasks.get(id)?.place ?? [])];
  }

  private accountsIn(thread: Thread): string[] {
    return this.placesOf(thread).flatMap((id) => this.accountOf(id) ?? []);
  }

  private whose({ threads, places }: Things): Whose {
    const [own, at] = [[...threads].flatMap((ref) => this.work.threads.get(ref) ?? []).filter((thread) => thread.own && !thread.settled), [...places]];
    const key = JSON.stringify([own.map(({ ref }) => ref), at.map(({ id, part }) => [id, part])]);
    const known = this.held.get(key) ?? this.read(own, at);
    this.held.set(key, known);
    return known;
  }

  private read(threads: readonly Thread[], at: readonly Pick<PlaceShare, 'id' | 'part'>[]): Whose {
    const places = at.flatMap(({ id }) => this.work.places.get(id) ?? []);
    const labels = threads.flatMap(labelsOf).filter((label) => this.labels.has(nameKey(label)));
    // Of a row that has a little of another owner's, the most of it says whose it is.
    const weights = new Map<string, number>();
    for (const { id, part } of at) { const account = this.accountOf(id); if (account) weights.set(account, (weights.get(account) ?? 0) + (part ? 1 : 2)); }
    const most = Math.max(0, ...weights.values());
    const accounts = new Set([
      ...[...weights].filter(([, weight]) => weight * 2 >= most).map(([account]) => account), ...threads.flatMap((thread) => this.accountsIn(thread)), ...labels.flatMap((label) => [...this.labels.get(nameKey(label))!]),
    ]);
    // "Contoso" over a project is an owner when an account or a title says so too. "Autumn" is none.
    const over = places.flatMap((place) => [...place.over]);
    const owners = [...this.accounts, ...this.labels.keys()].map(keyWords);
    const words = (names: readonly string[]) => [...new Set(names)].map(keyWords).filter(({ length }) => length);
    const who = words([...accounts, ...labels, ...over.filter((name) => owners.some((owner) => isOneOwner(owner, keyWords(name))))]);
    return {
      who, hasAccount: accounts.size > 0, homes: new Set(places.flatMap((place) => this.teamsOf(place))), settings: new Set(places.flatMap(({ setting }) => setting ?? [])),
      under: [...who, ...words([...over, ...places.map(({ id }) => this.workspaceAt.get(id) ?? '')])],
      called: words([...threads.map(({ title }) => partsOf(title).name), ...places.flatMap(({ name, given }) => [name.split('/').at(-1)!, ...given])]),
    };
  }
}
