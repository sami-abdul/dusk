import { listContexts } from '../../contexts/service.js';
import { isMe, type Place, type Thread, type Work, type WorkFacts } from './facts.js';
import { likeness, SUFFIX } from './groups.js';
import { isKind, isName, isPeriod, keyWords, nameKey, partsOf, saysWhen, shown, slugWords, spell } from './names.js';
export { saysWhen };
import type { PlaceShare } from './shares.js';

/*
 * Whose something is. Every client has a website, an API and agents, so a name alone never makes one thing of what two
 * owners have. A repository is its account's, and in the person's own account anybody's work can lie. A project is the
 * account's whose repositories name its tasks. A thread is whatever stands before its name, and the account's that it
 * works in. Two owners share a piece of work only where a thread, a branch or a pull request works for both.
 */

type Words = readonly string[];
/** What tells who owns something, beside the work itself. */
export type OwnerFacts = Pick<WorkFacts, 'me' | 'workspaces' | 'ownWorkspaces'>;

/** What can be one piece of work with something else. */
export interface Things {
  threads: Iterable<string>;
  places: Iterable<Pick<PlaceShare, 'id' | 'part'>>;
}

/** What the person puts before their titles, or a group of T3 that they file threads in, with the accounts that are the same owner's. */
interface Label {
  text: string;
  words: Words;
  accounts: readonly string[];
  /**
   * Whether it can be the person's word for an account that is called otherwise: `all` when it stands before the work in
   * several places there, and `part` when that is one place, which a product of theirs can have too. A kind of work is
   * nobody, and a group of T3 can have a part of the work only.
   */
  means: 'all' | 'part' | null;
  /** Only one title says it. */
  isOnce: boolean;
}

/** What is known of the owner of some things. */
interface Whose {
  accounts: readonly Words[];
  labels: readonly Words[];
  /** The best name of the owner. */
  name: string | null;
  /** The trackers with their workspace, the same with their teams, and the groups of the settings file. */
  trackers: ReadonlySet<string>;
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
const NOBODY = '?';
/** How much a thread, a place and a part of one say of whose a row is. */
const WEIGHS = { thread: 3, place: 2, part: 1 } as const;

type Counts = Map<string, Map<string, number>>;
const count = (counts: Counts, key: string, one: string, times = 1) => {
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
  return [...new Set([area && isName(area) ? area : '', !group || saysWhen(group) ? '' : group].filter((text) => nameKey(text)))];
};

export class Owners {
  /** The account of each repository. The person's own is none. */
  private readonly accountAt = new Map<string, string>();
  private readonly accounts: readonly string[];
  /** The workspace of the tracker that a project is in, as the addresses of its tasks have it. */
  private readonly workspaceAt = new Map<string, string>();
  /** Whose repositories name the tasks of a project, of a team's projects and of all in a tracker's workspace. */
  private readonly named: Counts = new Map();
  /** The accounts of trackers that no branch speaks for. */
  private readonly left: ReadonlyMap<string, string>;
  /** What the settings file calls the groups that it has. */
  private readonly groupNames: ReadonlyMap<string, Words>;
  private readonly labels = new Map<string, Label>();
  /** Nobody knows the person's own account, so it can be any of these. */
  private readonly isUnsure: boolean;
  private readonly me: OwnerFacts['me'];
  private readonly found = new Map<string, string | null>();
  private readonly held = new Map<string, Whose>();

  constructor({ me, workspaces, ownWorkspaces }: OwnerFacts, private readonly work: Work) {
    this.me = me;
    this.isUnsure = me.isUnsure === true;
    this.groupNames = new Map(ownWorkspaces ? listContexts(workspaces).map(({ id, label }) => [id, keyWords(label)]) : []);
    const places = [...work.places.values()];
    const repositories = places.filter(({ kind }) => kind === 'repository');
    const projects = places.filter(({ scope }) => scope !== null);
    for (const { id, name } of repositories) {
      const [account, ...rest] = name.toLowerCase().split('/');
      if (rest.length && !isMe(account, me)) this.accountAt.set(id, account);
    }
    this.accounts = [...new Set(this.accountAt.values())].sort();
    for (const { place, issue: { url } } of work.tasks.values()) {
      if (this.workspaceAt.has(place) || !URL.canParse(url)) continue;
      const [workspace, ...rest] = new URL(url).pathname.split('/').filter(Boolean);
      this.workspaceAt.set(place, rest.length ? workspace.toLowerCase() : '');
    }
    for (const { id, serves } of repositories) {
      for (const [project, times] of serves) {
        const place = work.places.get(project)!;
        for (const key of new Set([project, ...this.teamsOf(place), this.trackerOf(place)])) count(this.named, key, this.accountAt.get(id) ?? OWN, times);
      }
    }
    const own = [...work.threads.values()].filter((thread) => thread.own);
    const used = [...new Set(own.flatMap(({ place }) => this.accountAt.get(place ?? '') ?? []))];
    this.left = this.findLeft(projects, used.length ? used : this.accounts);
    this.readLabels(own, new Set([...projects.map(({ name }) => nameKey(name)), ...repositories.map(({ name }) => nameKey(name.split('/').at(-1)!))]));
  }

  /** Who these things are of: accounts, and what the person puts before their titles. Empty when nothing says it. */
  of(things: Things): ReadonlySet<string> {
    const { accounts, labels } = this.whose(things);
    return new Set([...labels, ...accounts].map((words) => words.join(' ')));
  }

  /** What to call their owner: as the person writes it before their titles, or as its account. */
  nameOf(things: Things): string | null {
    return this.whose(things).name;
  }

  /**
   * The one owner that all of this is surely of: an account, or what the person puts before their titles where no account
   * goes with it. Null when it has a project that nobody is known for, or when a part of it is somebody else's.
   */
  ownerOf({ threads, places }: Things): string | null {
    const surely = (id: string): string[] => {
      const place = this.work.places.get(id);
      if (!place || place.scope === null) return [this.accountAt.get(id) ?? OWN].filter(Boolean);
      return [this.surelyOn(place) || NOBODY];
    };
    const own = [...threads].flatMap((ref) => this.work.threads.get(ref) ?? []).filter((thread) => thread.own && !thread.settled);
    const owner = only([...[...places].flatMap(({ id }) => surely(id)), ...own.flatMap((thread) => {
      const at = this.placesOf(thread).flat().flatMap(surely);
      // A word before one title alone is nobody else where the thread works for somebody, and a kind of work or unrelated T3 group is no owner.
      const labels = labelsOf(thread).flatMap((text) => this.labels.get(nameKey(text)) ?? [])
        .filter((label) => this.labelOwners(label).length && (label.accounts.length || !label.isOnce || !at.length));
      return labels.length ? labels.flatMap((label) => this.labelOwners(label)) : at;
    })]);
    return owner === NOBODY ? null : owner ?? null;
  }

  /** The owners that a label establishes. A kind of work or T3-group-only label counts only for accounts whose name it matches. */
  private labelOwners({ means, words, accounts }: Label): readonly string[] {
    if (means !== null) return accounts.length ? accounts : [words.join(' ')];
    return accounts.filter((one) => isOneOwner(words, keyWords(one)));
  }

  /** The external account of a repository ID, even if that repository is no longer in `work.places`. */
  private repoAccount(id: string): string | undefined {
    const known = this.accountAt.get(id);
    if (known) return known;
    if (this.work.places.has(id) || !id.startsWith('repository:')) return undefined;
    const parts = id.slice('repository:'.length).toLowerCase().split('/');
    const account = parts.length >= 3 ? parts[1] : undefined;
    return account && !isMe(account, this.me) ? account : undefined;
  }

  /**
   * The single owner positively established for these things, without elimination guesses (`findLeft`) or title-slug
   * matching. Checks all distinct accounts inside each thread (including its pull requests and tasks). Returns null
   * when nothing positively establishes an owner or more than one distinct owner appears.
   */
  positiveOwnerOf({ threads, places }: Things, includeSettled = false): string | null {
    const byName = (words: Words) => this.accounts.find((account) => isOneOwner(keyWords(account), words));
    const list = [...places];
    const own = [...threads].flatMap((ref) => this.work.threads.get(ref) ?? []).filter((thread) => thread.own && (includeSettled || !thread.settled));
    const rowAccounts = new Set<string>([
      ...list.flatMap(({ id }) => this.repoAccount(id) ?? []),
      ...own.flatMap((thread) => [
        ...(thread.place ? [thread.place] : []),
        ...[...thread.pulls].flatMap((id) => this.work.pulls.get(id)?.place ?? []),
      ].flatMap((id) => this.repoAccount(id) ?? [])),
    ]);
    const positiveAt = (id: string): string[] => {
      const place = this.work.places.get(id);
      if (!place) return [this.repoAccount(id) ?? OWN].filter(Boolean);
      if (place.scope === null) return [this.accountAt.get(id) ?? OWN].filter(Boolean);
      const direct = sure(this.named.get(place.id), OFTEN, MOST) ?? this.calledAfter(place) ?? byName(this.groupNames.get(place.setting ?? '') ?? []);
      if (direct !== undefined) return direct ? [direct] : [];
      const solo = sure(this.named.get(place.id), 1, 1);
      if (solo === OWN) return [];
      const inherited = only(this.teamsOf(place).map((team) => this.workingIn(team))) ?? this.workingIn(this.trackerOf(place)) ?? byName(keyWords(this.workspaceAt.get(place.id) ?? ''));
      if (solo && (!inherited || solo === inherited || rowAccounts.has(solo))) return [solo];
      if (solo && inherited) return [solo, inherited];
      if (inherited) return [inherited];
      const over = [...place.over, partsOf(place.name).area ?? ''].map(keyWords).filter(({ length }) => length);
      const labels = [...this.labels.values()].filter((label) => (!label.isOnce || label.accounts.length > 0) && over.some((name) => isOneOwner(label.words, name)));
      return labels.flatMap((label) => this.labelOwners(label));
    };
    const all: string[] = [];
    for (const { id } of list) all.push(...positiveAt(id));
    for (const thread of own) {
      const at = this.placesOf(thread).flat().flatMap(positiveAt);
      const labels = labelsOf(thread).flatMap((text) => this.labels.get(nameKey(text)) ?? [])
        .filter((label) => this.labelOwners(label).length && (label.accounts.length || !label.isOnce || !at.length));
      all.push(...at, ...labels.flatMap((label) => this.labelOwners(label)));
    }
    return only(all) ?? null;
  }

  /**
   * What an owner of `ownerOf` is called, the best first: as the person writes it before their titles, and as its account.
   * A word that is not like the account comes after one that is, and is no name when others have it too.
   */
  namesOf(owner: string): string[] {
    const its = [...this.labels.values()].filter(({ words, accounts }) => accounts.includes(owner) || words.join(' ') === owner);
    const like = its.filter(({ words }) => isOneOwner(words, keyWords(owner)));
    return [...[...like, ...this.wordsFor(owner, 'all').filter((label) => !like.includes(label))].map(({ text }) => text), owner];
  }

  /** What can be a name of an owner, or only of a product of theirs. */
  productsOf(owner: string): string[] {
    return this.wordsFor(owner, 'part').filter(({ words }) => !isOneOwner(words, keyWords(owner))).map(({ text }) => text);
  }

  private wordsFor(owner: string, means: Label['means']): Label[] {
    return this.isUnsure ? [] : [...this.labels.values()].filter((label) => label.means === means && label.accounts.length === 1 && label.accounts[0] === owner);
  }

  /** Whether an owner of `ownerOf` is an account, and not only a word before a title. */
  isAccount(owner: string): boolean {
    return this.accounts.includes(owner);
  }

  /** The same for all things of which the same is known, so that none of them is another owner's than the others. */
  signOf(things: Things): string {
    const { accounts, labels, trackers, homes, settings, under, called } = this.whose(things);
    return JSON.stringify([accounts, labels, [...trackers], [...homes], [...settings], under, called]);
  }

  /** The account that a repository is in, or that works on the tasks of a project. Null when it is the person's own, or when nobody knows. */
  accountOf(id: string): string | null {
    if (!this.found.has(id)) {
      const place = this.work.places.get(id);
      this.found.set(id, (!place || place.scope === null ? this.accountAt.get(id) : this.workingOn(place) ?? this.left.get(this.trackerOf(place))) || null);
    }
    return this.found.get(id)!;
  }

  /** Whether these are the things of two owners, and nothing works for both. */
  areTwo(one: Things, other: Things): boolean {
    return this.areOthers(one, other) && !this.areTied(one, other);
  }

  /**
   * Whether these are the things of two owners, whatever works for both. One group of the settings file proves nothing,
   * since several clients can be in it.
   */
  areOthers(one: Things, other: Things): boolean {
    const [a, b] = [this.whose(one), this.whose(other)];
    if (this.isSaid(a, b) || this.isSaid(b, a)) return false;
    const [its, theirs] = [this.namesFor(a, b), this.namesFor(b, a)];
    if ((its.length && theirs.length) || (a.settings.size && b.settings.size && !meet(a.settings, b.settings))) return true;
    // Of one at least nobody knows more than the tracker that it is in. That is somebody else's than any repository in an account.
    const [unknown, known, names] = its.length ? [b, a, its] : [a, b, theirs];
    if (names.length) return unknown.homes.size > 0 && known.accounts.length > 0 && !meet(unknown.homes, known.homes);
    // Two teams of one tracker are two owners only where somebody is known.
    return unknown.trackers.size > 0 && known.trackers.size > 0 && !meet(unknown.trackers, known.trackers);
  }

  /** Whether nothing at all says whose these are, so that they can be anybody's. */
  areAnybodys(things: Things): boolean {
    const { accounts, labels, trackers, settings } = this.whose(things);
    return !accounts.length && !labels.length && !trackers.size && !settings.size;
  }

  /** Whether both are known to be one owner's. */
  areOne(one: Things, other: Things): boolean {
    const [a, b] = [this.whose(one), this.whose(other)];
    return this.namesFor(a, b).length > 0 && this.namesFor(b, a).length > 0 && (this.isSaid(a, b) || this.isSaid(b, a));
  }

  /** Whether a thread, a branch or a pull request works in both. A folder or the person's own repository ties nothing. */
  areTied(one: Things, other: Things): boolean {
    const isReal = (id: string) => { const place = this.work.places.get(id); return place !== undefined && (place.scope !== null || this.accountAt.has(id)); };
    const [here, there] = [one, other].map(({ places }) => new Set([...places].map(({ id }) => id)));
    const isTie = ({ threads }: Things, own: ReadonlySet<string>, others: ReadonlySet<string>) => [...threads].some((ref) => {
      const thread = this.work.threads.get(ref);
      const at = thread ? this.placesOf(thread).flat() : [];
      return at.some((id) => isReal(id) && others.has(id)) && (thread!.own || at.some((id) => own.has(id)));
    }) || [...own].some((id) => isReal(id) && [...this.work.places.get(id)?.serves.keys() ?? []].some((project) => others.has(project)));
    return isTie(one, here, there) || isTie(other, there, here);
  }

  /** The owners of one that speak against another. In "Kitchen: tiles" the kitchen is no owner beside a project "Kitchen tiles". */
  private namesFor({ accounts, labels }: Whose, { called }: Whose): Words[] {
    return [...accounts, ...labels.filter((label) => !called.some((name) => isCalledAfter(name, label)))];
  }

  /** Whether an owner of the one has the other too, or that one is called after it. A known account is never overridden by a title or slug. */
  private isSaid(one: Whose, other: Whose): boolean {
    const hasOtherAccount = one.accounts.length > 0 && other.accounts.length > 0 && !one.accounts.some((a) => other.accounts.some((b) => isOneOwner(a, b)));
    const theirs = [...this.namesFor(other, one), ...(hasOtherAccount ? [] : other.under)];
    return this.namesFor(one, other).some((name) => theirs.some((its) => isOneOwner(name, its)))
      || (!other.accounts.length && one.accounts.some((name) => other.called.some((its) => isCalledAfter(its, name))));
  }

  private trackerOf({ id, kind }: Place): string {
    return `${kind}/${this.workspaceAt.get(id) ?? ''}`;
  }

  /** The teams of a project in Linear, whose letters stand before the numbers of its tasks. Plane has none, so all of its workspace is one. */
  private teamsOf(place: Place): string[] {
    if (place.scope === null) return [];
    return place.kind === 'linear' && place.codes.size ? [...place.codes].map((code) => `${this.trackerOf(place)}/${code}`) : [this.trackerOf(place)];
  }

  /** The account that a project or its team is called after. */
  private calledAfter({ name, over }: Place): string | undefined {
    const calls = [name, ...over].map(keyWords);
    return this.accounts.find((account) => calls.some((words) => isCalledAfter(words, keyWords(account))));
  }

  /** Whose repositories work on a project, or whom it is called after. Undefined when nothing says it. */
  private workingOn(place: Place): string | undefined {
    return this.surelyOn(place) ?? sure(this.named.get(place.id), 1, 1);
  }

  /** The same, where more says it than one task that was named by the way. */
  private surelyOn(place: Place): string | undefined {
    const byName = (words: Words) => this.accounts.find((account) => isOneOwner(keyWords(account), words));
    return sure(this.named.get(place.id), OFTEN, MOST) ?? this.calledAfter(place) ?? byName(this.groupNames.get(place.setting ?? '') ?? []) ?? only(this.teamsOf(place).map((team) => this.workingIn(team)))
      ?? this.workingIn(this.trackerOf(place)) ?? byName(keyWords(this.workspaceAt.get(place.id) ?? ''));
  }

  /** The account that nearly all of a team or a tracker is of. The person's own says nothing there of a project that it never names. */
  private workingIn(key: string): string | undefined {
    return sure(this.named.get(key), OFTEN, NEARLY_ALL) || undefined;
  }

  /**
   * Where the person works for one account only, a tracker that nobody speaks for is of that one. Of one such tracker and
   * one account that has nothing in the other, each belongs to the other. One with a project or a team for an account is
   * none of these: it holds the work for several. As long as nobody knows the person's own account, it can be the one that is left.
   */
  private findLeft(projects: readonly Place[], accounts: readonly string[]): ReadonlyMap<string, string> {
    const trackers = [...Map.groupBy(projects, (place) => this.trackerOf(place))].map(([key, all]) => ({
      key, isCalled: all.some((place) => this.calledAfter(place)), isOwn: sure(this.named.get(key), OFTEN, NEARLY_ALL) === OWN,
      its: new Set(all.flatMap((place) => this.surelyOn(place) ?? [])),
    }));
    const open = trackers.filter(({ key }) => !this.workingIn(key));
    if (accounts.length === 1) return new Map(open.filter(({ its }) => [...its].every((name) => name === accounts[0] || name === OWN)).map(({ key }) => [key, accounts[0]]));
    const one = only(open.filter(({ isCalled, isOwn }) => !isCalled && !isOwn));
    if (!one || this.isUnsure) return new Map();
    const account = only(accounts.filter((name) => !trackers.some((other) => other !== one && other.its.has(name))));
    return new Map(account !== undefined && [...one.its].every((name) => name === account) ? [[one.key, account]] : []);
  }

  /** Learns which titles begin with an owner. `things` has the names of all projects and repositories. */
  private readLabels(own: readonly Thread[], things: ReadonlySet<string>) {
    const positiveAccount = (id: string) => {
      const place = this.work.places.get(id);
      return (!place || place.scope === null ? this.accountAt.get(id) : this.workingOn(place)) || null;
    };
    const accountsAt = (thread: Thread) => this.placesOf(thread).map((places) => [...new Set(places.flatMap((id) => positiveAccount(id) ?? []))]).find(({ length }) => length) ?? [];
    const lines = own.flatMap((thread) => labelsOf(thread).map((text) => ({ key: nameKey(text), text, thread, accounts: accountsAt(thread) })));
    const labelled = new Map<string, number>();
    for (const { accounts } of lines) for (const one of accounts) labelled.set(one, (labelled.get(one) ?? 0) + 1);
    const often = (texts: readonly string[]) => [...Map.groupBy(texts, (text) => text)].sort(([a, its], [b, others]) => others.length - its.length || (a < b ? -1 : 1));
    for (const [key] of often(lines.map((line) => line.key))) {
      const all = lines.filter((line) => line.key === key);
      const [[text]] = often(all.map((line) => line.text));
      const words = keyWords(text);
      const isLike = (account: string) => isOneOwner(words, keyWords(account));
      const isFiled = all.some(({ thread }) => thread.group !== null && nameKey(thread.group) === key);
      // "Website: fix the login" is about the website, and says nothing of whose that is.
      if (things.has(key) && !isFiled && !this.accounts.some(isLike)) continue;
      const isPlain = isKind(text) || saysWhen(text);
      const kind = isPlain && !isFiled;
      // "Launch: Orbit" alone says what kind of work it is. Beside a "Launch: Tally" it says where the person puts both.
      if (kind && new Set(all.map(({ thread }) => nameKey(partsOf(thread.title).name))).size < 2) continue;
      const at = new Map<string, number>();
      for (const { accounts } of all) for (const one of accounts) at.set(one, (at.get(one) ?? 0) + 1);
      // An account is the one's that nearly all titles there begin with. A kind of work can be done for many.
      const accounts = this.accounts.filter((one) => isLike(one) || ((at.get(one) ?? 0) > 1 && at.get(one)! >= labelled.get(one)! * NEARLY_ALL && (!kind || at.get(one)! * 2 > all.length)));
      if (kind && !accounts.length && all.filter(({ accounts: its }) => its.length).length * 2 > all.length) continue;
      const isWord = !isPlain && all.some(({ thread }) => nameKey(partsOf(thread.title).area ?? '') === key);
      this.labels.set(key, {
        text: shown(text), words, accounts, means: isWord ? (this.worksInSeveral(all.map(({ thread }) => thread), accounts) ? 'all' : 'part') : null,
        isOnce: new Set(all.map(({ thread }) => nameKey(partsOf(thread.title).name))).size < 2,
      });
    }
  }

  /** Whether threads work in more than one repository of these accounts, or on more than one of their projects. */
  private worksInSeveral(threads: readonly Thread[], accounts: readonly string[]): boolean {
    const at = [...new Set(threads.flatMap((thread) => this.placesOf(thread).flat()))].filter((id) => accounts.includes(this.accountOf(id) ?? ''));
    return [...Map.groupBy(at, (id) => this.work.places.get(id)!.scope === null).values()].some(({ length }) => length > 1);
  }

  /** Where a thread works: its own place, then those of its pull requests, and then the projects whose tasks it names. */
  private placesOf({ place, pulls, tasks }: Thread): string[][] {
    return [place ? [place] : [], [...pulls].flatMap((id) => this.work.pulls.get(id)?.place ?? []), [...tasks].flatMap((id) => this.work.tasks.get(id)?.place ?? [])];
  }

  /** The account that a thread works for: that of its repository, or else of its pull requests, or else of its tasks. */
  private accountsOf(thread: Thread): string[] {
    return this.placesOf(thread).map((places) => [...new Set(places.flatMap((id) => this.accountOf(id) ?? []))]).find(({ length }) => length) ?? [];
  }

  /** The owner of a place. "Contoso" over a project is one when the person puts it before their titles too, and "Autumn" is none. */
  private ownersAt(place: Place): { accounts: readonly string[]; labels: readonly Label[] } {
    const account = this.accountOf(place.id);
    if (account || place.scope === null) return { accounts: account ? [account] : [], labels: [] };
    const over = [...place.over, partsOf(place.name).area ?? ''].map(keyWords).filter(({ length }) => length);
    return { accounts: [], labels: [...this.labels.values()].filter(({ words }) => over.some((name) => isOneOwner(words, name))) };
  }

  private whose({ threads, places }: Things): Whose {
    const [own, at] = [[...threads].flatMap((ref) => this.work.threads.get(ref) ?? []).filter((thread) => thread.own && !thread.settled), [...places]];
    const key = JSON.stringify([own.map(({ ref }) => ref), at.map(({ id, part }) => [id, part !== null])]);
    const known = this.held.get(key) ?? this.read(own, at);
    this.held.set(key, known);
    return known;
  }

  private read(threads: readonly Thread[], at: readonly Pick<PlaceShare, 'id' | 'part'>[]): Whose {
    const places = at.flatMap(({ id, part }) => { const place = this.work.places.get(id); return place ? [{ place, part }] : []; });
    const [accounts, labels] = [new Map<string, number>(), new Map<Label, number>()];
    const weigh = (its: { accounts: readonly string[]; labels: readonly Label[] }, weight: number) => {
      for (const one of new Set([...its.accounts, ...its.labels.flatMap((label) => label.accounts)])) accounts.set(one, (accounts.get(one) ?? 0) + weight);
      for (const one of its.labels) labels.set(one, (labels.get(one) ?? 0) + weight);
    };
    for (const thread of threads) weigh({ accounts: this.accountsOf(thread), labels: labelsOf(thread).flatMap((text) => this.labels.get(nameKey(text)) ?? []) }, WEIGHS.thread);
    for (const { place, part } of places) weigh(this.ownersAt(place), part ? WEIGHS.part : WEIGHS.place);
    // Of a row that has a little of another owner's, the most of it says whose it is.
    const most = Math.max(0, ...accounts.values(), ...labels.values());
    const best = <T>(weights: ReadonlyMap<T, number>, textOf: (one: T) => string) => [...weights].filter(([, weight]) => weight * 2 >= most)
      .sort(([a, one], [b, other]) => other - one || (textOf(a) < textOf(b) ? -1 : 1)).map(([one]) => one);
    const [its, said] = [best(accounts, (one) => one), best(labels, ({ text }) => text)];
    // A task of somebody else's that a thread names by the way says nothing of whose the rest is.
    const isIts = (place: Place) => { const owners = this.ownersAt(place); return owners.accounts.some((one) => its.includes(one)) || owners.labels.some((one) => said.includes(one)); };
    const counted = places.filter(({ place, part }) => !part || !(its.length || said.length) || isIts(place)).map(({ place }) => place);
    const words = (names: readonly string[]) => [...new Set(names)].map(keyWords).filter(({ length }) => length);
    const [account] = its;
    return {
      accounts: words(its), labels: said.map((label) => label.words),
      name: said[0]?.text ?? (account ? this.namesOf(account).find((name) => name !== account) ?? spell(slugWords(account)) : null),
      trackers: new Set(counted.filter(({ scope }) => scope !== null).map((place) => this.trackerOf(place))), homes: new Set(counted.flatMap((place) => this.teamsOf(place))),
      settings: new Set(places.flatMap(({ place }) => place.setting ?? [])), under: words(counted.flatMap(({ id, over }) => [...over, this.workspaceAt.get(id) ?? ''])),
      called: words([...threads.map(({ title }) => partsOf(title).name), ...counted.flatMap(({ kind, name, given }) => [kind === 'repository' ? name.split('/').at(-1)! : name, ...given])]),
    };
  }
}
