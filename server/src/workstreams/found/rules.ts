import type { WorkPlacePart } from '../../types.js';
import { DAY, gather, GONE_MS, mayHold, ownerOf, type Place, type Pull, type Task, type Thread, type Work, type WorkFacts } from './facts.js';
import { Groups, likeness, withoutGroup, type SortedGroup, type Speaker, type Votes } from './groups.js';
import { groupNamed } from './named.js';
import { alikeKey, headOf, inside, isFolder, isHead, isKind, isName, isPeriod, keyWords, nameKey, partsOf, plainKey, says, shown, slugWords, spell, telling, unnumbered, withoutVerb } from './names.js';
import { isOneOwner, Owners, saysWhen, type Things } from './owners.js';
import { NAMED_BY, oneWork, PARTS, Piece, PLAIN, withoutPart, type About } from './piece.js';
import { holdTasks, sharing, type PlaceShare } from './shares.js';
import { atOnce, each, type Slices } from './slices.js';

/*
 * Sorts what the machines and tools say into what the person is working on, without a model. The person's
 * own open threads say what they call their work. Tracker projects and repositories join them by names, by
 * issue keys and by pull requests, and what is left stands for itself. Two rows for one thing are better than
 * one row for two, so whatever nothing tells apart stays under its group, and a name alone never joins what
 * two owners have.
 */

export interface SortedWorkstream {
  name: string;
  namedBy: 'rule' | 'plan';
  /** What else it is called, the best first. */
  others: string[];
  group: string;
  /** The other groups that something in it is of, by their keys, when the person put it there. It stays in there also when one of them is kept apart. */
  foundIn?: readonly string[];
  /** The person's threads in it, and then those that work for them. */
  threads: string[];
  places: PlaceShare[];
}

export interface Sorted {
  /** `threads` are those of the person's that are about all of the group, or that nothing places in it. */
  groups: (SortedGroup & { threads: string[] })[];
  workstreams: SortedWorkstream[];
  /** The group of each repository and project, for what belongs to none of its workstreams. */
  homes: Map<string, string>;
}

/** What has something open in it and did not move for this long is no work of now either, unless it is the person's own. */
const OLD_MS = 56 * DAY;
/** The person came back to a thread over this time, so it is about more than one task. */
const LASTING_MS = 3 * DAY;
/** The person still writes in it weeks after an agent started it. */
const LIVED_MS = 14 * DAY;
/** What only agents work on is no work of now when none of them moved for this long. */
const AT_WORK_MS = 14 * DAY;
/** With this many open threads in one repository most of them are tasks, whatever their titles say. */
const CROWD = 5;
/** All projects of a tracker are the person's when it has no more than this, or when most of them are nobody else's. */
const FEW_PROJECTS = 12;
/** A start that this many branches have names a piece of work, as in `boiler-shop/fix-the-cart`. */
const MANY_BRANCHES = 3;
/** Projects with one start are one row up to this many open tasks. Above it each one with enough of its own is a row. */
const BIG_FAMILY = 10;
const OWN_TASKS = 3;
/** An area that several titles of the person's begin with is a group with this many rows, and one that only a tool names with one more. */
const GROUP_SIZE = 2;

/** What the person says of a thread's group themself. All else is known from its place, or from nothing. */
const SAID: ReadonlySet<Speaker> = new Set(['area', 'filed', 't3Group', 'title']);

/** What the title of one of the person's threads says. */
interface Saying extends About {
  thread: Thread;
  by: Speaker;
  /** It reads like the name of something, and not like a task. */
  clear: boolean;
  /** The title has only the letters that the tracker puts before the numbers of this project's tasks. */
  coded: boolean;
  /** An agent started it, and the person writes in it for weeks. */
  lived: boolean;
  /** How sure it is that the person works on this for a while, and not on one task. */
  sure: number;
}

interface Here { threads: Thread[]; tasks: Task[]; pulls: Pull[] }

/** The part of a project that is only the tasks that somebody's threads name. */
const PICKED: WorkPlacePart = { by: 'chosen', text: null };

/** Places as things that somebody owns. */
const at = (...places: readonly Pick<Place, 'id'>[]): Things => ({ threads: [], places: places.map(({ id }) => ({ id, part: null })) });

/** Tracker projects that are one piece of work. */
interface Family extends About {
  places: Place[];
  tasks: Task[];
  /** What is left of a big family once its larger projects are rows of their own. It makes no row. */
  isRest: boolean;
  piece?: Piece;
}

/** What ties a piece of work to some of a project's tasks. */
interface Tie {
  piece: Piece;
  part: WorkPlacePart;
  /** The open tasks that its threads name, and how many are its own by name. */
  linked: Task[];
  named: number;
}

class Sorter {
  private readonly groups: Groups;
  private readonly owners: Owners;
  private readonly own: Thread[];
  private readonly projects: Place[];
  private readonly teams: Place[];
  private readonly repositories: Place[];
  private readonly here = new Map<string, Here>();
  /** The tasks that a thread or a pull request of the person's names. */
  private readonly touched = new Set<string>();
  /** How many tasks have a word in their title. */
  private readonly spoken = new Map<string, number>();
  /** What tracker projects are called, and those with repositories and the starts of tasks. */
  private readonly called: ReadonlySet<string>;
  private readonly known = new Set<string>();
  /** How many things a group is known to hold. */
  private readonly holding = new Map<string, Set<string>>();
  private readonly trackers = new Map<string, boolean>();
  private pieces: Piece[] = [];
  /** The names that two owners have something of. What can be anybody's is in nothing of theirs. */
  private torn: ReadonlySet<string> = new Set();
  /** The person's threads that name no piece of work, and those about all of a group. */
  private readonly unsure: Saying[] = [];
  private readonly heads = new Map<string, string[]>();
  private readonly groupOf = new Map<Piece, string>();
  /** The groups of each owner that was asked about, the best first. */
  private readonly groupsOf = new Map<string, readonly string[]>();
  private readonly naming = new Map<Piece, Map<string, string[]>>();
  private byTask = new Map<string, Piece[]>();
  /** What is read of a place stays the same once the groups are known. */
  private readonly aboutPlace = new Map<string, About>();
  private readonly groupAt = new Map<string, [string, Speaker] | null>();

  constructor(private readonly facts: WorkFacts, private readonly work: Work) {
    this.groups = new Groups(facts);
    this.owners = new Owners(facts, work);
    const places = [...work.places.values()];
    this.own = [...work.threads.values()].filter(({ own, settled }) => own && !settled);
    this.repositories = places.filter(({ kind }) => kind === 'repository');
    this.teams = places.filter(({ scope }) => scope === 'linearTeams');
    this.projects = places.filter(({ kind, scope }) => (kind === 'linear' || kind === 'plane') && scope !== 'linearTeams');
    this.called = new Set(this.projects.map(({ name }) => nameKey(name)));
    for (const { id } of places) this.here.set(id, { threads: [], tasks: [], pulls: [] });
    for (const thread of work.threads.values()) {
      this.here.get(thread.place ?? '')?.threads.push(thread);
      for (const id of thread.tasks) this.touched.add(id);
    }
    for (const task of work.tasks.values()) {
      this.here.get(task.place)!.tasks.push(task);
      for (const word of new Set(task.words)) this.spoken.set(word, (this.spoken.get(word) ?? 0) + 1);
    }
    for (const pull of work.pulls.values()) {
      this.here.get(pull.place)!.pulls.push(pull);
      if (pull.forMe) for (const id of pull.tasks) this.touched.add(id);
    }
  }

  *sort(): Slices<Sorted> {
    this.knowGroups();
    yield;
    this.takeThreads();
    yield* this.takeProjects();
    yield* this.takeRepositories();
    this.takeFolders();
    yield* this.placeThreads();
    yield* this.chooseGroups();
    yield;
    return this.result();
  }

  /** The areas that something besides one title speaks of: T3's own groups, owners of repositories, initiatives. */
  private knowGroups() {
    for (const { group } of this.own) if (group) this.groups.add(group, { firm: true, made: true });
    const hold = (key: string | null, name: string) => key && this.holding.set(key, (this.holding.get(key) ?? new Set()).add(name));
    const takeOwners = () => {
      for (const place of this.repositories) if (!place.setting && this.isUsed(place)) hold(this.groupOfOwner(place, true), nameKey(place.name.split('/').at(-1)!));
    };
    if (!this.facts.me.isUnsure) takeOwners();
    const over = new Map<string, Set<string>>();
    // "Acme - Website" beside "Globex - Website" says two clients. "Shop - Checkout" and "Shop - Returns" say one shop.
    const starts = new Map<string, Set<string>>();
    for (const place of this.projects) {
      const key = nameKey(place.name);
      this.known.add(key);
      if (place.setting) continue;
      for (const one of place.over) if (this.isArea(one, place.name)) over.set(one, (over.get(one) ?? new Set()).add(key));
      const { area, name } = partsOf(place.name);
      if (area) starts.set(area, (starts.get(area) ?? new Set()).add(nameKey(name)));
    }
    for (const place of this.repositories) this.known.add(this.aboutRepository(place).words.join(' '));
    const shared = new Map<string, Set<string>>();
    for (const { title } of this.own) {
      const { area, name } = partsOf(title);
      if (area && !isKind(area) && isName(area) && !this.known.has(nameKey(area))) shared.set(area, (shared.get(area) ?? new Set()).add(nameKey(name)));
    }
    // Of those that say one group the shortest is its name, and of two spellings the one that more titles have. Else it would hang on the order of the threads.
    // What the person writes comes before tracker initiatives, so "Fabrikam" renames `fabrikam-labs` before "Fabrikam Mobile" ties with it.
    const areas = [...shared].filter(([, names]) => names.size > 1);
    const best = [...areas].sort(([a, its], [b, others]) => keyWords(a).length - keyWords(b).length || others.size - its.size || (a < b ? -1 : 1)).map(([area]) => area);
    for (const [area, names] of areas) {
      const said = this.groups.named(area)?.made ? area : best.find((one) => likeness(keyWords(one), keyWords(area)))!;
      for (const name of names) hold(this.groups.add(said, { firm: true, said: true }), name);
    }
    for (const [one, names] of over) for (const name of names) hold(this.groups.add(one, { firm: names.size > 2 }), name);
    for (const [start, names] of starts) {
      if (![...starts].some(([other, its]) => other !== start && [...its].some((name) => names.has(name)))) continue;
      for (const name of names) hold(this.groups.add(start, { firm: true }), name);
    }
    // One that can be the person only counts for a group that something else speaks of.
    if (this.facts.me.isUnsure) takeOwners();
    this.aboutPlace.clear();
    this.groupAt.clear();
    for (const { area } of this.work.tasks.values()) if (area) this.known.add(area);
  }

  /** The group of a repository's owner. One that is called like a project is no group: its repositories are that project's. */
  private groupOfOwner(place: Place, firm = false): string | null {
    const { me } = this.facts;
    const owner = ownerOf(place, me);
    return !owner || ((me.isUnsure || this.called.has(nameKey(owner))) && !this.groups.named(owner)) ? null : this.groups.add(owner, { firm });
  }

  /** Whether the name over a project says an area of work. "Engineering" says none, and neither does its own name. */
  private isArea(over: string, name: string): boolean {
    return nameKey(over) !== nameKey(name) && !keyWords(over).every((word) => PLAIN.has(word));
  }

  /** Whether something is called like its group, and so is about all of it. A group that holds nothing else is no group. */
  private isWholeGroup(words: readonly string[], group: string | null): boolean {
    if (!group || !this.groups.isName(words, group)) return false;
    return this.groups.all.get(group)!.configured !== null || [...this.holding.get(group) ?? []].filter((name) => name !== words.join(' ')).length > 1;
  }

  private isRecent(at: number, within = GONE_MS): boolean {
    return at > this.facts.now - within;
  }

  /** Whether the person or their agents work in a repository now, or something in it waits on them. */
  private isUsed({ id, pulledAt }: Place): boolean {
    const { threads, pulls } = this.here.get(id)!;
    return this.isRecent(pulledAt) || threads.some(({ own, settled, movedAt }) => (own && !settled) || this.isRecent(movedAt)) || pulls.some(({ forMe }) => forMe);
  }

  private isRepository(place: string | null): boolean {
    return this.work.places.get(place ?? '')?.kind === 'repository';
  }

  /** Whether a name says one thing. A single word that stands in many titles could mean anything. */
  private isTelling(words: readonly string[]): boolean {
    if (words.length !== 1) return words.length > 1;
    return !PARTS.has(words[0]) && !PLAIN.has(words[0]) && (this.spoken.get(words[0]) ?? 0) <= Math.max(3, this.work.tasks.size / 100);
  }

  /** "acme-web-app" is about "web app" at Acme. */
  private aboutRepository(place: Place): About {
    const known = this.aboutPlace.get(place.id);
    if (known) return known;
    const slug = slugWords(place.name.split('/').at(-1) ?? place.name);
    const group = this.groups.before(slug.map(nameKey));
    const full = spell(slug);
    const text = group ? withoutGroup(full, group.name) : full;
    const about = { group: group?.key ?? null, text, full, words: group ? keyWords(text) : telling(slug).map(nameKey) };
    this.aboutPlace.set(place.id, about);
    return about;
  }

  /** "Acme: Patient app" and "Acme patient app" are about "Patient app", when Acme is known to be a group. */
  private about(title: string): About {
    // "Acme:Patient app" is divided too, since Acme is known. Another colon without a space can stand in a name.
    const [, start, rest] = /^([^:]{2,40}):(?=\p{L})(.+)$/u.exec(title) ?? [];
    const { area, name, detail } = partsOf(start && this.groups.named(start) ? `${start}: ${rest}` : title);
    const whole = area && this.groups.named(`${area} ${name}`);
    if (whole && this.groups.isName(keyWords(`${area} ${name}`), whole.key)) {
      if (!detail) return { group: whole.key, text: whole.name, full: whole.name, words: whole.words };
      const text = shown(detail);
      return { group: whole.key, text, full: `${whole.name} ${inside(text)}`, words: keyWords(text) };
    }
    const isGroup = area !== null && this.groups.knows(area);
    const owner = isGroup ? this.groups.named(area) : undefined;
    // One start alone is no group. "Kitchen: tiles" is about the kitchen tiles, and "Launch: Orbit" about Orbit.
    const said = shown(area && !isGroup && !isKind(area) ? `${area} ${inside(name)}` : name);
    // "Acme: Launch security" under "Acme: Launch" is about "Security", not "Launch security".
    const joined = owner ? `${shown(area!)}: ${said}` : '';
    const cut = owner ? withoutGroup(joined, owner.name) : said;
    const stripped = cut.length < said.length ? cut : said;
    const before = this.groups.before(stripped.split(' ').map(nameKey));
    const text = before ? withoutGroup(stripped, before.name) : stripped;
    const group = owner?.key ?? before?.key ?? null;
    return { group, text, full: isGroup ? `${shown(area)} ${inside(text)}` : stripped, words: keyWords(text) };
  }

  /** The group of one of the person's threads. What stands before its name decides, then where the person filed it. */
  private groupOfThread({ title, group, place }: Thread, said: string | null): [string | null, Speaker] {
    const { ownWorkspaces } = this.facts;
    const filed = group ? this.groups.named(group) : undefined;
    const pattern = this.groups.byPattern(title);
    const at = this.work.places.get(place ?? '');
    const home = at?.kind === 'repository' ? this.groupOfPlace(at) : null;
    const speaking: [string | null | undefined, Speaker][] = [
      [said, 'area'], [filed?.key, filed?.configured ? 'filed' : 't3Group'], [pattern, ownWorkspaces ? 'title' : 'pattern'], [home?.[0], home?.[1] ?? 'owner'],
    ];
    const [key = null, by] = speaking.find(([one]) => one) ?? [null, 'thread' as const];
    return [key, by];
  }

  /** The group of a project or a repository, and what says so. */
  private groupOfPlace(place: Place): [string, Speaker] | null {
    if (!this.groupAt.has(place.id)) this.groupAt.set(place.id, this.readGroup(place));
    return this.groupAt.get(place.id)!;
  }

  private readGroup(place: Place): [string, Speaker] | null {
    if (place.setting) return [place.setting, place.picked ? 'picked' : 'settings'];
    const isRepository = place.kind === 'repository';
    const { group, text, words } = isRepository ? this.aboutRepository(place) : this.about(place.name);
    if (group) return [group, isRepository ? 'start' : 'named'];
    // "Acme Command Centre" is in Acme, whatever stands over it.
    const whole = isHead(place.name) ? this.groups.named(text)?.key : undefined;
    if (whole && this.isWholeGroup(words, whole)) return [whole, 'named'];
    const over = [...place.over].find((one) => this.isArea(one, place.name));
    const held = isRepository ? this.groupOfOwner(place) : over ? this.groups.add(over) : null;
    if (held) return [held, isRepository ? 'owner' : 'over'];
    const hinted = this.facts.ownWorkspaces && (isRepository || place.kind === 't3_project') ? this.groups.byPattern(place.name) : null;
    return hinted ? [hinted, 'pattern'] : null;
  }

  /** Whether a text is a name: it reads like one, or a tracker's project has it, whatever it reads like. */
  private isCalled(text: string): boolean {
    return isName(text) || this.called.has(nameKey(text));
  }

  /** Whether something besides this thread's title has that name. */
  private isKnown(name: string, besides: Thread): boolean {
    const [key, words] = [nameKey(name), keyWords(name)];
    return this.known.has(key) || this.own.some((one) => one !== besides && nameKey(partsOf(one.title).name) === key)
      || this.projects.some((place) => oneWork(keyWords(place.name), words));
  }

  /** The project whose tasks begin with these letters, as in `KNOW-12`. */
  private projectOfCode(code: string): Place | undefined {
    const like = this.projects.filter(({ codes }) => codes.has(code.toLowerCase()));
    const whole = like.length > 1 ? like.filter(({ scope }) => scope === 'planeProjects') : like;
    return whole.length === 1 ? whole[0] : undefined;
  }

  /** Reads what a thread is about. A title can name two pieces of work at once. */
  private read(thread: Thread): Saying[] {
    const { area, name } = partsOf(thread.title);
    const lived = thread.handed && thread.spanMs >= LIVED_MS;
    // "Website: fix the login" is about the website, and so is "Shop: checkout" when there is a shop to work on.
    const isDetail = area !== null && !this.groups.knows(area)
      && ((this.isCalled(area) && (!isName(name) || this.known.has(nameKey(area)))) || (lived && !isKind(area)));
    const said = this.about(isDetail ? area : thread.title);
    const coded = /^\p{Lu}{2,10}$/u.test(name) ? this.projectOfCode(name) : undefined;
    const project = coded && this.owners.areTwo({ threads: [thread.ref], places: [] }, at(coded)) ? undefined : coded;
    const [group, by] = (project && !said.group && this.groupOfPlace(project)) || this.groupOfThread(thread, said.group);
    const halves = said.text.split(/\s+(?:&|\+|and|und|y|et)\s+/u);
    const several = halves.length === 2 && halves.every((half) => this.isCalled(half) && this.isKnown(half, thread));
    return (several ? halves : [said.text]).map((half) => {
      const clear = project !== undefined || this.isCalled(half) || (lived && isDetail);
      const { text, full, words } = project ? this.about(project.name) : clear ? { text: half, full: several ? half : said.full, words: keyWords(half) }
        : { text: withoutVerb(half), full: withoutVerb(half), words: keyWords(withoutVerb(half)) };
      const lasting = thread.spanMs >= LASTING_MS;
      const signs = [clear, clear, isHead(thread.title), isHead(thread.title), thread.pinned, by === 'area' || by === 'filed' || by === 't3Group', lasting,
        thread.followers > 1, thread.followers > 1, clear && this.known.has(nameKey(half)),
        // In a folder nothing else says what the work is, so a talk over days counts for more there.
        lasting && !this.isRepository(thread.place)];
      return { thread, group, by, clear, coded: project !== undefined, lived, text, full, words, sure: signs.filter(Boolean).length };
    });
  }

  /** Threads that name a piece of work, and those that go into detail about one. */
  private takeThreads() {
    const crowd = new Map<string | null, number>();
    for (const { place, handed } of this.own) if (!handed) crowd.set(place, (crowd.get(place) ?? 0) + 1);
    // The shortest name first, since the others go into detail about it, and what agents started last.
    const sayings = this.own.flatMap((thread) => this.read(thread))
      .sort((a, b) => Number(a.thread.handed) - Number(b.thread.handed) || a.words.length - b.words.length || b.sure - a.sure);
    this.torn = this.tornNames(sayings);
    const waiting: Saying[] = [];
    for (const saying of sayings) {
      const { thread, group, text, words, sure, clear, coded, lived } = saying;
      const own = group ?? this.groups.named(words.join(' '))?.key ?? null;
      if (this.isWholeGroup(words, own)) {
        this.heads.set(own!, [...(this.heads.get(own!) ?? []), thread.ref]);
        continue;
      }
      const held = this.heldBy(saying);
      const needed = !this.isRepository(thread.place) ? 2 : (crowd.get(thread.place) ?? 0) < CROWD ? 3 : 4;
      const isWork = thread.handed ? clear && (held !== undefined || lived) : held !== undefined || coded || ((clear || isName(text)) && sure >= needed);
      if (isWork) this.put(saying, held);
      else (thread.handed ? waiting : this.unsure).push(saying);
    }
    // Where the person has none of their own, the thread of an agent that they write in speaks for the work.
    for (const [place, its] of Map.groupBy(waiting, ({ thread }) => thread.place)) {
      const enough = this.isRepository(place) ? 2 : 3;
      const best = its.sort((a, b) => b.sure - a.sure || b.thread.movedAt - a.thread.movedAt).filter(({ clear, sure }) => clear && sure >= enough);
      this.unsure.push(...its);
      if (!crowd.has(place) || !this.isRepository(place)) this.putFirst(best);
    }
    this.takeFollowers();
  }

  /** The names that things of two owners have, whatever kind of thing they are. */
  private tornNames(sayings: readonly Saying[]): ReadonlySet<string> {
    const called = [
      ...sayings.map(({ words, thread }) => ({ words, its: { threads: [thread.ref], places: [] } })), ...this.families().map(({ words, places }) => ({ words, its: at(...places) })),
      // "Shop - Checkout" is in the shop, and a repository `shop-checkout` has its name too.
      ...[...this.projects, ...this.teams].map((place) => ({ words: this.about(place.name).words, its: at(place) })),
      ...this.repositories.flatMap((place) => { const { words } = this.aboutRepository(place); return [words, withoutPart(words)].map((name) => ({ words: name, its: at(place) })); }),
    ];
    return new Set([...Map.groupBy(called, ({ words }) => words.join(' '))].filter(([, all]) => this.areSeveral(all.map(({ its }) => its).filter((its) => !this.owners.areAnybodys(its)))).map(([key]) => key));
  }

  /** Makes a piece of work of the first saying, unless somebody works in that place already. */
  private putFirst([saying]: Saying[]) {
    if (!saying || this.isWholeGroup(saying.words, saying.group)) return;
    this.put(saying, this.heldBy(saying));
    this.unsure.splice(0, this.unsure.length, ...this.unsure.filter((one) => one !== saying));
  }

  private put(saying: Saying, held: Piece | undefined) {
    const piece = held ?? this.make(saying.words);
    piece.join(saying.thread);
    piece.votes.add(saying.group, saying.by, saying.thread.ref);
    // A thread that only goes into detail about this work never names it before the name that it has.
    const isDetail = held !== undefined && saying.words.join(' ') !== held.key;
    const by = saying.coded ? NAMED_BY.tracker : (isDetail ? held.names[0]?.by : undefined) ?? NAMED_BY.thread;
    if (saying.clear || isName(saying.text)) piece.call(saying, by);
    if (saying.coded) piece.call({ text: shown(partsOf(saying.thread.title).name), full: saying.full }, NAMED_BY.slug);
  }

  private make(words: readonly string[]): Piece {
    const piece = new Piece(words);
    this.pieces.push(piece);
    return piece;
  }

  /** The piece of work that a thread is about already. The same word in two groups, or of two owners, means two things. */
  private heldBy({ thread, group, words }: Saying): Piece | undefined {
    const key = words.join(' ');
    const its = { threads: [thread.ref], places: [] };
    const same = this.ownersOf(this.pieces.filter((piece) => piece.key === key), its, key);
    const [only] = same.filter((piece) => piece.fits(group) && (words.length > 1 || piece.worksAt.has(thread.place)));
    const exact = this.oneOf(same.filter((piece) => piece.group === group)) ?? (same.length === 1 ? only : undefined);
    if (exact || this.projects.some(({ name }) => nameKey(name) === key)) return exact;
    const like = this.ownersOf(this.pieces.filter((piece) => {
      const short = piece.words.length < words.length ? piece.words : words;
      return piece.group === group && oneWork(words, piece.words) && (short.length > 1 || piece.worksAt.has(thread.place) || this.isTelling(short));
    }), its, key);
    return like.find((piece) => piece.worksAt.has(thread.place)) ?? this.oneOf(like);
  }

  /** Of pieces of work with one name, or one like it, those that things called `key` can be of: the ones of their owner, or else the ones that are nobody else's. */
  private ownersOf(pieces: readonly Piece[], its: Things, key: string): Piece[] {
    const free = pieces.filter((piece) => !this.owners.areTwo(piece, its));
    const own = free.filter((piece) => this.owners.areOne(piece, its));
    if (own.length) return own;
    const isAnybodys = this.owners.areAnybodys(its);
    return free.filter((piece) => !(this.torn.has(key) || this.torn.has(piece.key)) || this.owners.areAnybodys(piece) === isAnybodys);
  }

  /** Whether some of these are of two owners. Hundreds of threads can have one title, and most of them have one owner. */
  private areSeveral(all: readonly Things[]): boolean {
    const alike = [...Map.groupBy(all, (its) => this.owners.signOf(its)).values()];
    return alike.some((ones, i) => alike.slice(i + 1).some((others) =>
      this.owners.areOthers(ones[0], others[0]) && ones.some((one) => others.some((other) => !this.owners.areTied(one, other)))));
  }

  /** The first of these, unless they are of two owners. */
  private oneOf(pieces: readonly Piece[]): Piece | undefined {
    return this.areSeveral(pieces) ? undefined : pieces[0];
  }

  /** Of those that one piece of work has the name of, the ones that can be in it. Where they are of two owners, only its own are: nobody can tell whose the others are. */
  private claims<T>(claims: readonly { piece: Piece; its: Things; one: T }[]): Map<T, Piece> {
    const by = Map.groupBy(claims, ({ piece }) => piece);
    return new Map(claims.filter(({ piece, its }) => {
      const others = by.get(piece)!;
      return others.length === 1 || this.owners.areOne(piece, its) || !others.some((other) => this.owners.areTwo(other.its, its));
    }).map(({ one, piece }) => [one, piece]));
  }

  /** Threads that work for one of the person's are in the same piece of work. Of two, in the one that they name. */
  private takeFollowers() {
    const led = this.byThread();
    for (const thread of this.work.threads.values()) {
      const pieces = led.get(thread.leader ?? '') ?? [];
      const named = pieces.length > 1 ? this.namedBy(thread, pieces) : [];
      for (const piece of named.length ? named : pieces) if (mayHold(this.work, piece.group, thread.place)) piece.join(thread);
    }
  }

  /** Of these, the ones that a thread names in its title, or by the project or repository that it works in. */
  private namedBy(thread: Thread, pieces: readonly Piece[]): Piece[] {
    const at = this.work.places.get(thread.place ?? '');
    const projects = [...thread.tasks].map((id) => keyWords(this.work.places.get(this.work.tasks.get(id)!.place)!.name));
    const about = [keyWords(thread.title), ...projects, ...(at?.kind === 'repository' ? [this.aboutRepository(at).words] : [])];
    return pieces.filter((piece) => about.some((words) => says(words, piece.words)));
  }

  /** Tracker projects that are one piece of work: the same name, or the same start, as in "Shop - Checkout" and "Shop - Returns". */
  private families(): Family[] {
    const openIn = ({ id }: Place) => this.here.get(id)!.tasks.filter(({ open }) => open).length;
    const begun = Map.groupBy(this.projects, ({ name }) => nameKey(partsOf(name).area ?? ''));
    /** The projects that begin with a name, when there are several of them or one of that name, and the open tasks of all. */
    const starts = new Map([...begun].flatMap(([key, places]) => {
      const { area } = partsOf(places[0].name);
      if (!area || this.groups.knows(area) || !(this.called.has(key) || places.length > 1)) return [];
      return [[key, [...places, ...this.projects.filter(({ name }) => nameKey(name) === key)].reduce((sum, place) => sum + openIn(place), 0)] as const];
    }));
    const families: Family[] = [];
    // Those that somebody is known to own come first, and one that can be of two of them is of neither.
    const isKnown = (place: Place) => Number(this.owners.accountOf(place.id) !== null);
    for (const place of [...this.projects].sort((a, b) => isKnown(b) - isKnown(a))) {
      const { area, name } = partsOf(place.name);
      const isPart = starts.has(nameKey(area ?? ''));
      const isBig = (starts.get(nameKey(isPart ? area! : place.name)) ?? 0) > BIG_FAMILY;
      const isRow = isBig && isPart && openIn(place) >= OWN_TASKS;
      const said = isRow ? { group: null, text: shown(name), full: `${shown(area!)} ${inside(name)}`, words: keyWords(name) } : this.about(isPart ? area! : place.name);
      const group = this.groupOfPlace(place)?.[0] ?? null;
      // "Acme Command Centre" is no name for all of Acme, but a project of its own there.
      const head = this.isWholeGroup(said.words, group) ? headOf(place.name) : null;
      const about = head ? { ...said, text: shown(head), full: shown(place.name), words: keyWords(head) } : said;
      const { tasks } = this.here.get(place.id)!;
      const isRest = isBig && !isRow;
      const like = families.filter((one) => one.words.join(' ') === about.words.join(' ') && one.isRest === isRest && (!group || !one.group || group === one.group) && !this.owners.areTwo(at(...one.places), at(place)));
      const family = this.areSeveral(like.map(({ places }) => at(...places))) ? undefined : like[0];
      if (!family) families.push({ ...about, group, places: [place], tasks: [...tasks], isRest });
      else {
        family.places.push(place);
        family.tasks.push(...tasks);
        family.group ??= group;
      }
    }
    const first = ({ places }: Family) => Math.min(...places.map((place) => this.projects.indexOf(place)));
    return families.sort((a, b) => first(a) - first(b));
  }

  /**
   * A project goes to the piece of work of its name, or to the one that alone works on it. When nobody has it, it is a
   * piece of work of its own, and keeps its tasks but for those that a thread elsewhere names: "Core: …" only says where
   * in the software the work happens. What is in a project without a row of its own is shared out by the titles too.
   */
  private *takeProjects(): Slices<void> {
    for (const piece of this.pieces) this.naming.set(piece, this.tasksOf(piece));
    yield;
    const families = this.families();
    const named = this.claims(families.flatMap((one) => {
      const its = at(...one.places);
      const piece = this.isNoWork(one) ? undefined : this.ofName(one, its);
      return piece ? [{ piece, its, one }] : [];
    }));
    // They have their projects before anything else is asked, so whose they are does not hang on what comes first.
    for (const [family, piece] of named) {
      family.piece = piece;
      for (const { id } of family.places) piece.live({ id, part: null });
    }
    const shared: Family[] = [];
    for (const family of families) {
      yield;
      const open = family.tasks.filter((task) => task.open);
      const ties = this.ties(family, open);
      const isOnly = ties.length === 1 && this.isOnly(ties[0], family, open.length) && !families.some(({ piece }) => piece === ties[0].piece);
      const isShared = ties.filter(({ named }) => named).length > 1 && ties.reduce((sum, { named }) => sum + named, 0) * 2 >= open.length;
      if (this.isNoWork(family) || (isShared && !family.piece && !family.isRest)) shared.push(family);
      else family.piece ??= isOnly ? ties[0].piece : !family.isRest && this.isAlive(family.places, family.tasks) ? this.make(family.words) : undefined;
      for (const { piece, part, linked } of ties) if (piece !== family.piece) this.livePartly(piece, family.places, family.piece ? PICKED : part, linked);
      if (!family.piece) continue;
      for (const { id } of family.places) family.piece.live({ id, part: null });
      family.piece.call(family, NAMED_BY.tracker);
      if (family.group) for (const place of family.places) this.speak(place, family.piece.votes);
    }
    for (const { places, tasks, group } of shared) this.takeStarts(places, tasks, group);
    this.takeTeams();
  }

  /** Whether a project is all of the one piece of work that has some of its tasks: enough of them, or its repository too. */
  private isOnly({ piece, linked, named }: Tie, { places, words, group }: Family, open: number): boolean {
    if (!piece.fits(group)) return false;
    // A task of another owner's that a thread names by the way does not bring all that they have there.
    if (this.owners.areOthers(piece, at(...places)) && (linked.length < 2 || linked.length * 2 < open)) return false;
    if (linked.length > 1 || (linked.length === 1 && linked.length + named >= open * 0.3)) return true;
    return named > 0 && named * 2 >= open && this.repositories.some((place) => {
      const [most] = [...place.serves].sort((a, b) => b[1] - a[1])[0] ?? [];
      if (!places.some(({ id }) => id === most) && this.aboutRepository(place).words.join(' ') !== words.join(' ')) return false;
      const own = this.here.get(place.id)!.threads.filter((thread) => thread.own && !thread.settled && !thread.handed);
      return own.length > 0 && own.every(({ ref }) => piece.threads.has(ref));
    });
  }

  /** A date says nothing of the work, and the name of a group means all of it. */
  private isNoWork({ text, words, group }: Family): boolean {
    return isPeriod(text) || this.isWholeGroup(words, group);
  }

  /** The piece of work that has a project's name, or that the project goes into detail about. */
  private ofName({ words, group }: Pick<Family, 'words' | 'group'>, its: Things): Piece | undefined {
    const key = words.join(' ');
    const same = this.ownersOf(this.pieces.filter((piece) => piece.key === key && piece.fits(group)), its, key);
    const exact = this.oneOf(same.filter((piece) => piece.group === group)) ?? (same.length === 1 ? same[0] : undefined);
    if (exact) return exact;
    return this.oneOf(this.ownersOf(this.pieces.filter((piece) => piece.group === group && oneWork(piece.words, words)
      && (piece.words.length < words.length ? piece.words.length > 1 || this.isTelling(piece.words) : words.length > 1)), its, key).sort((a, b) => b.words.length - a.words.length));
  }

  /** Issues without a project. Their team is a piece of work only when nothing else is known of it. */
  private takeTeams() {
    for (const team of this.teams) {
      const { tasks } = this.here.get(team.id)!;
      const group = this.groupOfPlace(team)?.[0] ?? null;
      const about = this.about(team.name);
      const ties = this.ties({ group, places: [team] }, tasks.filter(({ open }) => open));
      for (const { piece, part, linked } of ties) this.livePartly(piece, [team], part, linked);
      const isSplit = this.takeStarts([team], tasks, group) || ties.length > 0 || this.projects.some(({ over }) => over.has(team.name));
      if (isSplit || !about.words.length || !this.isAlive([team], tasks) || this.isWholeGroup(about.words, group ?? this.groups.named(team.name)?.key ?? null)) continue;
      const piece = this.ofName({ words: about.words, group }, at(team)) ?? this.make(about.words);
      piece.live({ id: team.id, part: null });
      piece.call(about, NAMED_BY.tracker);
    }
  }

  /** Where several share a project, tasks such as "Billing: send reminders" name the others too. */
  private takeStarts(places: Place[], tasks: readonly Task[], group: string | null): boolean {
    const isTheirs = this.isTheirTracker(places[0]);
    const starts = Map.groupBy(tasks.filter((task) => task.open && task.area && (isTheirs || task.mine || this.touched.has(task.id))), ({ area }) => area);
    let found = false;
    for (const [key, its] of starts) {
      const words = key.split(' ');
      const text = shown(partsOf(its[0].issue.title).area!);
      if (its.length < 2 || !isName(text) || isKind(text) || words.every((word) => PARTS.has(word) || PLAIN.has(word)) || this.isWholeGroup(words, group)) continue;
      const held = this.ownersOf(this.pieces.filter((piece) => piece.key === key && piece.fits(group)), at(...places), key);
      if (held.length > 1) continue;
      const piece = held[0] ?? this.make(words);
      piece.call({ text, full: text }, NAMED_BY.tracker);
      this.livePartly(piece, places, { by: 'start', text }, []);
      for (const place of places) this.speak(place, piece.votes);
      found = true;
    }
    return found;
  }

  /** The tasks that the threads of a piece of work name, and which threads do. */
  private tasksOf(piece: Piece): Map<string, string[]> {
    const named = new Map<string, string[]>();
    for (const ref of piece.threads) for (const id of this.work.threads.get(ref)!.tasks) named.set(id, [...(named.get(id) ?? []), ref]);
    return named;
  }

  /** Who works on some of these open tasks: by the start of a title, by its name in one, or by a thread that names the task. */
  private ties({ piece: whole, group, places }: Pick<Family, 'piece' | 'group' | 'places'>, open: readonly Task[]): Tie[] {
    return this.pieces.filter((piece) => piece !== whole).flatMap((piece) => {
      // A thread that works on two things names tasks of both.
      const linked = open.filter(({ id }) => this.naming.get(piece)?.get(id)?.some((ref) => !whole?.threads.has(ref)));
      const called = {
        starting: piece.fits(group) ? open.filter(({ area }) => area === piece.key) : [],
        saying: piece.group === group && this.isTelling(piece.words) ? open.filter(({ words }) => says(words, piece.words)) : [],
      };
      const isOthers = called.starting.length + called.saying.length > 0 && this.owners.areTwo(piece, at(...places));
      const { starting, saying } = isOthers ? { starting: [], saying: [] } : called;
      if (!linked.length && !starting.length && saying.length < 2) return [];
      const text = piece.names[0]?.text ?? '';
      const part: WorkPlacePart = saying.length > starting.length ? { by: 'name', text } : starting.length ? { by: 'start', text } : PICKED;
      return [{ piece, part, linked, named: part.by === 'chosen' ? 0 : new Set([...starting, ...saying]).size }];
    });
  }

  private livePartly(piece: Piece, places: readonly Place[], part: WorkPlacePart, linked: readonly Task[]) {
    for (const { id } of places) {
      const tasks = linked.filter((task) => task.place === id).map((task) => task.id);
      if (part.by !== 'chosen' || tasks.length) piece.live({ id, part, tasks });
    }
  }

  private isTheirs(tasks: readonly Task[]): boolean {
    return tasks.some(({ id, mine, open, issue }) => (mine && (open || this.isRecent(Date.parse(issue.updatedAt ?? '')))) || this.touched.has(id));
  }

  /** Whether all projects of a tracker are the person's to show. In a company's they work in a few, and the others are somebody else's. */
  private isTheirTracker({ kind }: Place): boolean {
    if (!this.trackers.has(kind)) {
      const live = this.projects.filter((place) => place.kind === kind).map(({ id }) => this.here.get(id)!.tasks.filter(({ open }) => open)).filter(({ length }) => length);
      const free = live.filter((tasks) => this.isTheirs(tasks) || tasks.every(({ issue }) => !issue.assigneeName));
      this.trackers.set(kind, live.length <= FEW_PROJECTS || free.length * 2 >= live.length);
    }
    return this.trackers.get(kind)!;
  }

  /** Whether a project belongs in the list: something is open in it or moved lately, and it is not somebody else's. */
  private isAlive(places: readonly Place[], tasks: readonly Task[]): boolean {
    return tasks.some(({ open, issue }) => open || this.isRecent(Date.parse(issue.updatedAt ?? ''))) && (this.isTheirs(tasks) || this.isTheirTracker(places[0]));
  }

  /** Several workstreams can live in one repository, and one in several. */
  private *takeRepositories(): Slices<void> {
    this.byTask = yield* holdTasks(this.work, this.pieces);
    const byThread = this.byThread();
    const likes = this.claims(this.repositories.flatMap((place) => {
      const piece = this.likeOf(place);
      return piece ? [{ piece, its: at(place), one: place }] : [];
    }));
    const alone: { place: Place; about: About }[] = [];
    for (const place of this.repositories) {
      yield;
      const about = this.aboutRepository(place);
      const group = this.groupOfPlace(place)?.[0] ?? null;
      const { threads, pulls } = this.here.get(place.id)!;
      const signs = new Map<Piece, { own: number; agents: number; opened: number; named: number }>();
      const count = (pieces: Iterable<Piece>, by: 'own' | 'agents' | 'opened' | 'named') => {
        for (const piece of new Set(pieces)) {
          const held = signs.get(piece) ?? { own: 0, agents: 0, opened: 0, named: 0 };
          held[by]++;
          signs.set(piece, held);
        }
      };
      for (const { ref, own } of threads) count(byThread.get(ref) ?? [], own ? 'own' : 'agents');
      for (const pull of pulls) {
        count([...pull.threads].flatMap((ref) => byThread.get(ref) ?? []), 'opened');
        count([...pull.tasks].flatMap((id) => this.byTask.get(id) ?? []), 'named');
      }
      const like = likes.get(place);
      if (like) count([like], 'named');
      // Who has to leave this repository again, since a border is between them, keeps nobody else out of it.
      const weights = [...signs].filter(([piece]) => mayHold(this.work, piece.group, place.id)).map(([piece, { own, agents, opened, named }]) =>
        ({ piece, own, weight: Math.min(6, own * 3) + Math.min(5, agents) + Math.min(6, opened * 2) + Math.min(6, named * 2) + (like === piece ? 3 : 0) }));
      const total = weights.reduce((sum, { weight }) => sum + weight, 0);
      // Whoever has a thread there works there, however much more another one does.
      const claims = weights.filter(({ own, weight }) => own || (weight > 1 && weight >= total * 0.15));
      const waiting = this.unsure.filter(({ thread }) => thread.place === place.id && !thread.handed).length;
      const isFree = !claims.length || (waiting > 0 && !like && !claims.some(({ own }) => own));
      for (const { piece } of claims) piece.live({ id: place.id, part: null, ...(like === piece || (claims.length === 1 && !isFree) ? { main: true } : {}) });
      const isSplit = this.takeBranches(place, group, claims.some(({ piece }) => piece.at(place.id)!.main));
      if (!isFree || this.isWholeGroup(about.words, group)) continue;
      if (!waiting && !threads.some(({ own, settled }) => own && !settled) && (isSplit || !this.isRecent(place.pulledAt))) continue;
      alone.push({ place, about: { ...about, group } });
    }
    // The shortest first, since the others only add a part to its name.
    const named = new Map<Piece, About[]>();
    /** Those that nobody can be named for, when two owners have a repository of the name. */
    const contested = new Set<Piece>();
    const nearTo = ({ place, about }: (typeof alone)[number]) => this.ofRepository(about.words, about.group, at(place));
    for (const one of alone.sort((a, b) => a.about.words.length - b.about.words.length)) {
      const { place, about } = one;
      let near = nearTo(one);
      if (near && this.owners.of(at(place)).size && !this.owners.areOne(near, at(place))) {
        if (alone.some((other) => this.owners.areTwo(at(other.place), at(place)) && nearTo(other) === near)) contested.add(near);
        if (contested.has(near)) near = undefined;
      }
      const piece = near ?? this.make(withoutPart(about.words));
      piece.live({ id: place.id, part: null, main: true });
      this.speak(place, piece.votes);
      // T3 names a project after its folder, and only what differs from that is a name of the person's.
      for (const given of place.given) {
        if (isFolder(given) || nameKey(given) === nameKey(about.full)) continue;
        const said = this.about(given);
        // Only a mark, a date or the name of the group is no name of a piece of work.
        if (said.words.length && !isPeriod(said.text) && !this.isWholeGroup(said.words, said.group ?? about.group)) piece.call(said, NAMED_BY.given);
      }
      named.set(piece, [...(named.get(piece) ?? []), about]);
    }
    // "notes-api" and "notes-web" are the notes.
    for (const [piece, [first, second]] of named) {
      const cut = (text: string, by: number) => (second ? text.split(' ').slice(0, text.split(' ').length - by).join(' ') : text);
      const less = first.words.length - piece.words.length;
      piece.call({ text: cut(first.text, less), full: cut(first.full, less) }, NAMED_BY.slug);
    }
    this.takeClosed();
  }

  /** The thread that the person steered the work from still names it once it is closed, when no open one does. */
  private takeClosed() {
    for (const piece of this.pieces) {
      if (piece.names.some(({ by }) => by === NAMED_BY.thread)) continue;
      const about = piece.places.filter(({ main }) => main).flatMap(({ id }) => this.here.get(id)!.threads)
        .filter(({ own, settled, title }) => own && settled && isHead(title)).sort((a, b) => b.movedAt - a.movedAt).map(({ title }) => this.about(title))
        .find(({ text, words, group }) => isName(text) && !this.isWholeGroup(words, group ?? piece.group) && !this.pieces.some(({ key }) => key === words.join(' ')));
      if (about) piece.call(about, NAMED_BY.thread);
    }
  }

  /** The piece of work that a repository is of by a name: by its own among the work of its owner, then by that of its account, and then by its own where nobody else has it. */
  private likeOf(place: Place): Piece | undefined {
    const named = this.ofRepository(this.aboutRepository(place).words, this.groupOfPlace(place)?.[0] ?? null, at(place));
    return named && this.owners.areOne(named, at(place)) ? named : this.ofOwner(place) ?? named;
  }

  /** The piece of work that has the project of the owner's name, since a product can have an account of its own. */
  private ofOwner(place: Place): Piece | undefined {
    const key = nameKey(ownerOf(place, this.facts.me) ?? '');
    const named = new Set(key ? this.projects.filter(({ name }) => nameKey(name) === key).map(({ id }) => id) : []);
    const like = this.pieces.filter((piece) => piece.fits(place.setting) && piece.places.some(({ id, part }) => named.has(id) && !part));
    return like.length === 1 ? like[0] : undefined;
  }

  /** The piece of work that a repository is called after: `shop-web` after the shop, and `patient-app-ios` after the patient app. */
  private ofRepository(words: readonly string[], group: string | null, its: Things): Piece | undefined {
    const [key, base] = [words, withoutPart(words)].map((all) => all.join(' '));
    const like = this.ownersOf(this.pieces.filter((piece) => piece.fits(group) && (piece.key === key || piece.key === base || (piece.words.length > 1 && says(words, piece.words)))), its, this.torn.has(key) ? key : base)
      .sort((a, b) => Number(b.key === key) - Number(a.key === key) || b.words.length - a.words.length);
    // The same name in two groups, or with two owners, and nothing says which one this is.
    return like.length > 1 && like[0].key === like[1].key ? this.oneOf(like.filter((piece) => piece.group === group)) : like[0];
  }

  /** Branches such as `boiler-shop/fix-the-cart` say what they are for. Whether some of them made pieces of work of their own. */
  private takeBranches(place: Place, group: string | null, isOwned: boolean): boolean {
    let found = false;
    for (const [key, { text, branches }] of place.starts) {
      const words = key.split(' ');
      const held = this.ownersOf(this.pieces.filter((piece) => piece.key === key && piece.fits(group)), at(place), key);
      const isNew = !held.length && !isOwned && branches.size >= MANY_BRANCHES && words.length > 1 && !this.isWholeGroup(words, group) && isName(spell(slugWords(text)));
      if (held.length !== 1 && !isNew) continue;
      const piece = held[0] ?? this.make(words);
      if (isNew) {
        const name = spell(slugWords(text));
        piece.call({ text: name, full: name }, NAMED_BY.slug);
        this.speak(place, piece.votes);
        found = true;
      }
      piece.live({ id: place.id, part: null, starts: [key] });
    }
    return found;
  }

  private byThread(): Map<string, Piece[]> {
    const byThread = new Map<string, Piece[]>();
    for (const piece of this.pieces) for (const ref of piece.threads) byThread.set(ref, [...(byThread.get(ref) ?? []), piece]);
    return byThread;
  }

  /** T3 projects without a repository. One that holds many things is a folder and says nothing of the work in it. */
  private takeFolders() {
    for (const place of [...this.work.places.values()].filter(({ kind }) => kind === 't3_project')) {
      const { threads } = this.here.get(place.id)!;
      const pieces = this.pieces.filter((piece) => threads.some(({ ref }) => piece.threads.has(ref)));
      for (const piece of pieces) piece.live({ id: place.id, part: null });
      const about = this.about(place.name);
      const group = this.groupOfPlace(place)?.[0] ?? about.group;
      const isMachine = this.facts.machines.some(({ label }) => nameKey(label) === nameKey(place.name));
      if (isFolder(place.name) || isMachine || this.isWholeGroup(about.words, group)) continue;
      if (pieces.length > 1) for (const piece of pieces) piece.votes.add(this.groups.add(place.name), 'folder', place.id);
      // A folder called "HQ" or "Todo" has only a mark for a name.
      if (pieces.length || !about.words.length || !threads.some((thread) => this.own.includes(thread))) continue;
      const its = { threads: threads.map(({ ref }) => ref), places: [{ id: place.id, part: null }] };
      const piece = this.ofName({ words: about.words, group }, its) ?? this.make(about.words);
      piece.live({ id: place.id, part: null, main: true });
      piece.call(about, NAMED_BY.given);
    }
  }

  /** Threads that name nothing go where their tasks and pull requests are, or into the only work of their repository. */
  private *placeThreads(): Slices<void> {
    const placed = this.byThread();
    const heads = new Set([...this.heads.values()].flat());
    /** The groups of the settings file that a title names, or that the person filed the thread in. Those outweigh the place. */
    const said = new Map(this.unsure.flatMap(({ thread, group, by }) =>
      (group && ['area', 'filed', 'title'].includes(by) && this.groups.all.get(group)!.configured !== null ? [[thread.ref, group] as const] : [])));
    const late = new Map<string, Piece>();
    const at = new Map<string, Piece[]>();
    for (const piece of this.pieces) for (const { id } of piece.places) at.set(id, [...(at.get(id) ?? []), piece]);
    yield* each(this.work.threads.values(), (thread) => {
      if (placed.has(thread.ref) || heads.has(thread.ref)) return;
      const tasks = [...thread.tasks, ...[...thread.pulls].flatMap((id) => [...this.work.pulls.get(id)!.tasks])];
      const here = at.get(thread.place ?? '') ?? [];
      const words = keyWords(thread.title);
      const found = [
        [...new Set(tasks.flatMap((id) => this.byTask.get(id) ?? []))],
        here.filter((piece) => thread.start && piece.at(thread.place)!.starts?.includes(thread.start)),
        here.filter((piece) => says(words, piece.words)),
        here.filter((piece) => piece.at(thread.place)!.main),
        // That two threads lie in one folder says nothing.
        this.isRepository(thread.place) ? here.filter((piece) => !piece.at(thread.place)!.starts) : [],
      ].map((all, i) => all.filter((piece) => mayHold(this.work, piece.group, thread.place) && piece.fits(said.get(thread.ref) ?? null)
        && (i === 0 || !this.owners.areTwo(piece, { threads: [thread.ref], places: [] })))).find(({ length }) => length);
      if (found?.length !== 1) return;
      found[0].join(thread);
      late.set(thread.ref, found[0]);
    });
    // What works for a thread that has its place only now goes with it, unless it has one of its own.
    yield* each(this.work.threads.values(), (thread) => {
      const piece = late.get(thread.leader ?? '');
      if (piece && !placed.has(thread.ref) && !late.has(thread.ref) && mayHold(this.work, piece.group, thread.place)) piece.join(thread);
    });
  }

  /** What is all of one owner and in no group is in theirs. Client-named tracker groups move later in `goingHome`, with its separation guards. */
  private gatherOwned() {
    const owned = [...Map.groupBy(this.pieces, (piece) => this.owners.ownerOf(piece))].flatMap(([owner, pieces]) => (owner === null ? [] : [{ owner, pieces }]));
    for (const { owner, pieces } of owned) this.groupsOf.set(owner, this.readGroupsOf(owner, pieces));
    for (const { owner, pieces } of owned) {
      const [home] = this.groupsFor(owner);
      for (const piece of pieces) if (home && piece.group === null && this.canStandIn(home, piece)) piece.votes.move(home);
    }
  }

  /**
   * The groups of an owner: those that are called like them, then those of a word that can be a product of theirs too, and
   * then the one that holds most of their work. As long as nobody knows the person's own account, it can be this one, and
   * their work has no group in common.
   */
  private readGroupsOf(owner: string, pieces: readonly Piece[]): string[] {
    const named = [...this.owners.namesOf(owner), ...this.owners.productsOf(owner)].flatMap((name) => this.groups.named(name)?.key ?? []);
    const [most] = this.facts.me.isUnsure ? [] : [...Map.groupBy(pieces, ({ group }) => group)]
      .find(([key, { length }]) => key !== null && length > 1 && length * 2 > pieces.length && !saysWhen(this.groups.all.get(key)!.name)) ?? [];
    return [...new Set([...named, ...(most ? [most] : [])])];
  }

  /** The same for one of whom no row is for sure too. */
  private groupsFor(owner: string): readonly string[] {
    if (!this.groupsOf.has(owner)) this.groupsOf.set(owner, this.readGroupsOf(owner, []));
    return this.groupsOf.get(owner)!;
  }

  /** Whether nothing among these is kept apart from a group. */
  private canStandIn(group: string, { places }: Things): boolean {
    return [...places].every(({ id }) => mayHold(this.work, group, id));
  }

  /** The group in the list that has the other work of the owner of these. */
  private homeOf(things: Things, isShown: (group: string) => boolean): string | undefined {
    const owner = this.owners.ownerOf(things);
    return owner === null ? undefined : this.groupsFor(owner).find((key) => isShown(key) && this.canStandIn(key, things));
  }

  /** Whether the person works for several of these. A word before one title, a folder or a single-row T3 group is no client yet, nor is an account that can be their own. Two with one group are one. */
  private areClients(owned: ReadonlyMap<string | null, readonly Piece[]>): boolean {
    const sizes = new Map<string | null, number>();
    for (const piece of this.pieces) sizes.set(piece.group, (sizes.get(piece.group) ?? 0) + 1);
    const realHomes = (owner: string) => this.groupsFor(owner).filter((key) => !isFolder(this.groups.all.get(key)!.name));
    const clients = [...owned].flatMap(([owner, pieces]) => {
      if (owner === null || isFolder(owner)) return [];
      const homes = realHomes(owner);
      const isAcc = !this.facts.me.isUnsure && this.owners.isAccount(owner);
      const isMulti = homes.some((key) => (sizes.get(key) ?? 0) >= GROUP_SIZE) || (homes.length > 0 && pieces.length >= GROUP_SIZE);
      return isAcc || isMulti ? [{ owner, home: homes[0] ?? owner }] : [];
    });
    return clients.some((one) => clients.some((other) => one.home !== other.home && !isOneOwner(keyWords(one.owner), keyWords(other.owner))));
  }

  /**
   * Whether the list has a group once these rows went to others, and maybe when it gets some more. One that Dusk found
   * holds several pieces of work, or stays listed while hidden with at least one owned row so a hidden client never leaks out.
   */
  private listing(going: ReadonlyMap<Piece, string>): (key: string | null, more?: number) => boolean {
    const sizes = new Map<string | null, number>();
    const hasOwned = new Set<string | null>();
    for (const piece of this.pieces) {
      const key = going.get(piece) ?? piece.group;
      sizes.set(key, (sizes.get(key) ?? 0) + 1);
      if (this.owners.ownerOf(piece) !== null) hasOwned.add(key);
    }
    return (key, more = 0) => {
      const group = this.groups.all.get(key ?? '');
      return group !== undefined && (group.made
        || (this.facts.hidden.has(group.key) && (hasOwned.has(key) || more > 0))
        || (sizes.get(key) ?? 0) + more >= GROUP_SIZE + (group.said ? 0 : 1));
    };
  }

  /**
   * Where the rows go that stand elsewhere than the rest of their owner's work, unless somebody filed them there. Where the
   * person works for one owner only, the groups that names of places made say more than that owner does. None goes where no
   * group comes of it, and none leaves others behind who have no group without it.
   */
  private goingHome(): Map<Piece, string> {
    const going = new Map<Piece, string>();
    const was = this.listing(going);
    const free = this.pieces.filter(({ places }) => !this.settingOf(places.map(({ id }) => id)));
    const owned = Map.groupBy(free, (piece) => this.owners.ownerOf(piece));
    const isSeveral = this.areClients(owned);
    const isFiled = ({ group: key, votes }: Piece) => { const { firm, made, said } = this.groups.all.get(key!)!; return votes.isFiled || (firm && (made || said)); };
    for (const [owner, pieces] of owned) {
      const leaving = pieces.filter((piece) => !was(piece.group) || (isSeveral && !isFiled(piece)));
      const to = (home: string) => leaving.filter((piece) => piece.group !== home && this.canStandIn(home, piece));
      const home = owner === null ? undefined : this.groupsFor(owner).find((key) => was(key, to(key).length));
      if (home) for (const piece of to(home)) going.set(piece, home);
    }
    // A tracker group named like a client joins that client's group here, after same-name joining, so two projects with one name stay two rows.
    for (const { key, words, made, said } of this.groups.all.values()) {
      if (made || said) continue;
      const theirs = new Map([...this.groupsOf.keys()].filter((owner) => this.owners.namesOf(owner).some((name) => isOneOwner(keyWords(name), words)))
        .map((owner) => [owner, this.groupsFor(owner)[0]] as const));
      const home = [...theirs.values()][0];
      if (!home || home === key || new Set(theirs.values()).size > 1) continue;
      const isTheirs = (piece: Piece) => { const owner = this.owners.ownerOf(piece); return owner === null || theirs.has(owner); };
      for (const piece of free) if (!going.has(piece) && piece.group === key && isTheirs(piece) && this.canStandIn(home, piece)) going.set(piece, home);
    }
    for (let before = -1; before !== going.size;) {
      before = going.size;
      const [is, left] = [this.listing(going), new Set(free.filter((piece) => !going.has(piece)).map(({ group }) => group))];
      for (const [piece, home] of [...going]) if (!is(home) || (was(piece.group) && !is(piece.group) && left.has(piece.group))) going.delete(piece);
    }
    // What is in none of these is with the rest of its owner's work, and never with the person's own while the owner has a group.
    const is = this.listing(going);
    for (const piece of free) {
      const home = going.has(piece) || is(piece.group) ? undefined : this.homeOf(piece, is);
      if (home) going.set(piece, home);
    }
    return going;
  }

  private *chooseGroups(): Slices<void> {
    for (const piece of this.pieces) for (const { id } of piece.places) this.speak(this.work.places.get(id)!, piece.votes);
    this.gatherOwned();
    this.join((piece) => piece.group ?? '');
    for (const piece of this.pieces) piece.leave(({ id }) => !mayHold(this.work, piece.group, id));
    yield;
    yield* this.leaveOutOld();
    const going = this.goingHome();
    const isShown = this.listing(going);
    const groupOf = (piece: Piece) => going.get(piece) ?? piece.group;
    const rest = this.groups.rest(this.pieces.some((piece) => isShown(groupOf(piece)) && this.groups.all.get(groupOf(piece)!)!.configured === null));
    this.join((piece) => (isShown(groupOf(piece)) ? groupOf(piece)! : this.settingOf(piece.places.map(({ id }) => id)) ?? rest),
      // Two owners can each have a "Website", and so can two products of one. They stay two rows, also when none of these is a group of the list.
      (piece, group) => (group === rest || going.has(piece) ? piece.group ?? rest : group));
  }

  /** Whether the person picked the group of a place, or the settings file names this very one. */
  private isNamed(id: string | null) {
    const place = this.work.places.get(id ?? '');
    return place !== undefined && groupNamed(this.facts, place) !== null;
  }

  /** The group that the settings file, or the person, gives the first of these places that has one. */
  private settingOf(places: readonly (string | null)[]): string | null {
    for (const id of places) {
      const setting = this.work.places.get(id ?? '')?.setting;
      if (setting) return setting;
    }
    return null;
  }

  /** One name in one group is one piece of work, unless two owners have it. `ownOf` is what else tells two of one name apart. */
  private join(groupOf: (piece: Piece) => string, ownOf = (_piece: Piece, group: string) => group) {
    for (const piece of this.pieces) this.groupOf.set(piece, groupOf(piece));
    const alike = Map.groupBy(this.pieces, (piece) => {
      const group = this.groupOf.get(piece)!;
      return `${group}\n${ownOf(piece, group)}\n${piece.key}`;
    });
    this.pieces = [...alike.values()].flatMap((pieces) => this.byOwner(pieces).map(([first, ...rest]) => {
      for (const one of rest) first.take(one);
      return first;
    }));
  }

  /** Pieces of work with one name, those of each owner together. Those that could be of any of the owners are of none of them. */
  private byOwner(pieces: Piece[]): Piece[][] {
    const [apart, free] = [true, false].map((isApart) => pieces.filter((one) => pieces.some((other) => other !== one && this.owners.areTwo(one, other)) === isApart));
    const isOwned = (piece: Piece) => this.owners.of(piece).size > 0;
    const parts: Piece[][] = [];
    for (const piece of apart.sort((a, b) => Number(isOwned(b)) - Number(isOwned(a)))) {
      const fitting = parts.filter((part) => !part.some((one) => this.owners.areTwo(one, piece)));
      const its = fitting.find((part) => (isOwned(piece) ? part.some((one) => this.owners.areOne(one, piece)) : !isOwned(part[0]))) ?? (fitting.length === 1 ? fitting[0] : undefined);
      if (its) its.push(piece);
      else parts.push([piece]);
    }
    const isTorn = this.torn.has(pieces[0].key);
    return [...parts, ...Map.groupBy(free, (piece) => isTorn && this.owners.areAnybodys(piece)).values()];
  }

  /** What a place says of the group of the work in it. */
  private speak(place: Place, votes: Votes) {
    const [group, by] = this.groupOfPlace(place) ?? [];
    if (group && by) votes.add(group, by, place.id);
    if (place.kind !== 'repository' && !place.setting) votes.add(this.groups.named(place.name)?.key, 'named', place.id);
  }

  /**
   * Leaves out what has nothing open in it, or nothing that moved for long, and the places that bring nothing.
   * Agents alone at work are a sign of a piece of work, but not in a repository that nothing else speaks for.
   */
  private *leaveOutOld(): Slices<void> {
    const { of } = yield* sharing(this.work, this.pieces, new Map<string, string>());
    const isTracker = (id: string) => ['linear', 'plane'].includes(this.work.places.get(id)!.kind);
    this.pieces = this.pieces.filter((piece) => {
      const { threads, tasks, pulls } = of.get(piece)!;
      const open = tasks.filter((task) => task.open);
      const brings = new Set(open.map(({ place }) => place));
      const isAlone = piece.places.every(({ id }) => this.isRepository(id));
      piece.leave(({ id, part }) => isTracker(id) && !brings.has(id) && (part !== null || piece.places.length > 1));
      return threads.some(({ own, settled }) => own && !settled) || pulls.length > 0 || open.some(({ mine, issue }) => mine || this.isRecent(Date.parse(issue.updatedAt ?? ''), OLD_MS))
        || (!isAlone && threads.some(({ running, movedAt }) => running || this.isRecent(movedAt, AT_WORK_MS)));
    });
  }

  /** The group of each place that somebody works in, for what none of its workstreams claims. */
  private homes(): Map<string, string> {
    const homes = new Map<string, string>();
    const listed = new Set(this.pieces.map((piece) => this.groupOf.get(piece)!));
    const rest = this.groups.rest([...listed].some((key) => this.groups.all.get(key)!.configured === null));
    const isShown = (key: string) => listed.has(key) || (this.facts.hidden.has(key) && this.groups.all.has(key));
    for (const place of this.work.places.values()) {
      const groups = this.pieces.filter((piece) => piece.at(place.id)).map((piece) => this.groupOf.get(piece)!);
      const { tasks } = this.here.get(place.id)!;
      const isTheirs = place.kind === 'repository' ? this.isUsed(place) : tasks.length > 0 && (this.isTheirs(tasks) || (place.scope !== 'linearTeams' && this.isTheirTracker(place)));
      if (!groups.length && !isTheirs) continue;
      const often = (group: string) => groups.filter((one) => one === group).length;
      const [most] = [...new Set(groups)].sort((a, b) => often(b) - often(a));
      const known = this.groupOfPlace(place)?.[0] ?? this.groups.named(place.name)?.key ?? null;
      const isKnown = known !== null && (isShown(known) || this.groups.all.get(known)!.configured !== null);
      homes.set(place.id, place.setting ?? most ?? (isKnown ? known : this.homeOf(at(place), isShown) ?? rest));
    }
    return homes;
  }

  /** Names that tell a workstream from another one of its name: by its owner, or by where it is when only a tracker has it. */
  private tellings({ piece, group, names: [name], whose }: { piece: Piece; group: SortedGroup; names: string[]; whose: string | null }): string[] {
    const places = piece.places.map(({ id }) => this.work.places.get(id)!);
    const isTracked = !piece.threads.size && places.every(({ scope }) => scope !== null);
    const areas = places.flatMap(({ over }) => [...over]).filter((one) => this.isArea(one, name)).map(shown);
    // "Fabrikam website" under "Fabrikam" would say it twice.
    return [whose, ...(isTracked ? areas : [])].flatMap((one) => (one && !this.groups.isName(keyWords(one), group.key) ? [withoutGroup(`${one} ${inside(name)}`, group.name)] : [])).concat(isTracked ? places.map(({ kind }) => `${name} in ${shown(kind)}`) : []);
  }

  private result(): Sorted {
    const rest = this.groups.rest(this.pieces.some((piece) => this.groups.all.get(this.groupOf.get(piece)!)!.configured === null));
    // The group of a client or a product says whose something is. That for the rest does not, so a name in it differs from those of the others too, where anything tells it from them.
    const isAnybodys = ({ key, name }: SortedGroup) => key === rest || saysWhen(name);
    // When a whole group joins another real one, the old group's name leaves its rows unless two rows of the new group would then share a name.
    const mergedInto = new Map<string, string>();
    for (const [old, its] of Map.groupBy(this.pieces.filter(({ group }) => group !== null), ({ group }) => group!)) {
      const to = this.groupOf.get(its[0])!;
      if (to !== old && !this.groups.all.get(old)!.configured && !isAnybodys(this.groups.all.get(to)!) && its.every((piece) => this.groupOf.get(piece) === to)) mergedInto.set(old, to);
    }
    const unique = (names: readonly string[]) => names.filter((name, i, all) => all.findIndex((one) => nameKey(one) === nameKey(name)) === i);
    const workstreams = this.pieces.map((piece) => {
      const group = this.groups.all.get(this.groupOf.get(piece)!)!;
      // Without its group in the list, the name has to say it. The one that is in the list says it for all of its names.
      const isAway = piece.group !== null && piece.group !== group.key;
      const old = isAway ? this.groups.all.get(piece.group!)! : null;
      const isMerged = isAway && mergedInto.get(piece.group!) === group.key;
      const fallback = [spell(piece.words)];
      const away = unique(piece.names.map(({ text, full }) => withoutGroup(shown(isAway ? full : text), group.name)));
      const short = isMerged ? unique(piece.names.map(({ text }) => withoutGroup(withoutGroup(shown(text), old!.name), group.name))) : away;
      return {
        piece, group, isMerged, away: away.length ? away : fallback, short: short.length ? short : fallback,
        names: [] as string[], name: '', whose: isAway ? old!.short : this.owners.nameOf(piece),
      };
    });
    for (const [, its] of Map.groupBy(workstreams, ({ group }) => group.key)) {
      const seen = new Map<string, number>();
      for (const one of its) {
        const key = alikeKey(one.short[0]);
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      for (const one of its) one.names = one.isMerged && (seen.get(alikeKey(one.short[0])) ?? 0) === 1 ? one.short : one.away;
    }
    // Where two in a group share a name, the one keeps it that the person calls so, then one under its own group, and then one that nobody can be named for. The other says whose it is, or has another name.
    const rank = ({ piece, group, whose }: (typeof workstreams)[number]) => (piece.names[0]?.by ?? 9) * 3 + (piece.group === group.key ? 0 : whose === null ? 1 : 2);
    const signOf = ({ piece, whose }: (typeof workstreams)[number]) => `${whose ?? ''}\n${[...piece.threads, ...piece.places.map(({ id }) => id)].sort()[0] ?? ''}`;
    const everywhere = new Set<string>();
    for (const [group, its] of [...Map.groupBy(workstreams, (one) => one.group)].sort(([a], [b]) => Number(isAnybodys(a)) - Number(isAnybodys(b)))) {
      const here = new Set<string>();
      const plain = new Set<string>();
      for (const one of its.sort((a, b) => rank(a) - rank(b) || (signOf(a) < signOf(b) ? -1 : 1))) {
        const free = [...one.names, ...this.tellings(one)].filter((name) => !here.has(alikeKey(name)) && !plain.has(plainKey(name)));
        let picked = (isAnybodys(group) ? free.find((name) => !everywhere.has(nameKey(name))) : undefined) ?? free[0];
        if (!picked) {
          const base = unnumbered(one.names[0]);
          for (let i = 2; !picked; i++) {
            const next = `${base} ${i}`;
            if (!here.has(alikeKey(next)) && !plain.has(plainKey(next))) picked = next;
          }
        }
        one.name = picked;
        here.add(alikeKey(one.name));
        plain.add(plainKey(one.name));
        everywhere.add(nameKey(one.name));
      }
    }
    const homes = this.homes();
    const { threads } = this.work;
    const placed = this.byThread();
    const held = new Set(workstreams.map(({ group }) => group.key));
    const holds = (key: string) => held.has(key) || (this.facts.hidden.has(key) && this.groups.all.has(key));
    const homeOf = (ref: string) => { const { place } = threads.get(ref)!; return this.settingOf([place]) === null ? this.homeOf({ threads: [ref], places: place ? [{ id: place, part: null }] : [] }, holds) : undefined; };
    // A group that only names speak of is none of the list without a workstream in it, so its main thread is with the rest too.
    for (const [key, refs] of [...this.heads]) {
      if (this.groups.all.get(key)!.made || holds(key)) continue;
      this.heads.delete(key);
      for (const ref of refs) {
        const to = this.settingOf([threads.get(ref)!.place]) ?? homeOf(ref) ?? rest;
        this.heads.set(to, [...(this.heads.get(to) ?? []), ref]);
      }
    }
    // No open thread of the person's is lost. What nothing places stands under its group, also when the person made that in T3.
    const groupsAt = Map.groupBy(workstreams.flatMap(({ piece, group }) => piece.places.map(({ id }) => ({ id, key: group.key, piece }))), ({ id }) => id);
    const inGroup = Map.groupBy(workstreams, ({ group }) => group.key);
    for (const { thread: { ref, place }, group, by } of this.unsure) {
      const known = this.groups.all.get(group ?? '');
      // Whose the place is, is a guess. When all work there is in one group, the thread is too.
      const isSaid = SAID.has(by) || (by === 'pattern' && !this.facts.ownWorkspaces) || this.isNamed(place);
      const [worked, another] = isSaid ? [] : new Set(groupsAt.get(place ?? '')?.map(({ key }) => key));
      const resolveWorked = () => {
        if (worked === rest) return homeOf(ref) ?? rest;
        const target = this.groups.all.get(worked!);
        if (this.owners.accountOf(place ?? '')) return worked!;
        const its = { threads: [ref], places: [] };
        const owner = this.owners.positiveOwnerOf(its);
        const inWorked = inGroup.get(worked!) ?? [];
        if (owner !== null && inWorked.some(({ piece }) => this.owners.positiveOwnerOf(piece) === owner)) return worked!;
        const isNamedHere = place !== null && this.groups.named(this.work.places.get(place)!.name)?.key === worked;
        if (this.facts.hidden.has(worked!) && !isNamedHere) return homeOf(ref) ?? rest;
        const isOthersOnly = inWorked.length > 0 && inWorked.every(({ piece }) => this.owners.areTwo(its, piece));
        const isNamedForOther = isOthersOnly && inWorked.some(({ piece }) => {
          const other = this.owners.positiveOwnerOf(piece);
          return other !== null && this.owners.namesOf(other).some((name) => isOneOwner(keyWords(name), target!.words));
        });
        if (target?.configured || target?.made) {
          if (isNamedForOther) return homeOf(ref) ?? rest;
          return isOthersOnly && target?.configured ? homeOf(ref) ?? worked! : worked!;
        }
        const isOther = (groupsAt.get(place ?? '') ?? []).some(({ piece }) => this.owners.areTwo(its, piece));
        return homeOf(ref) ?? (isOther ? rest : worked!);
      };
      // What stands with the rest, or in an unowned folder's group of another client, says nothing against a thread's own client.
      const key = worked && !another ? resolveWorked()
        : known && (known.configured !== null || holds(known.key)) ? known.key : this.settingOf([place]) ?? (known?.made ? known.key : homeOf(ref) ?? rest);
      if (!placed.has(ref) && !this.heads.get(key)?.includes(ref)) this.heads.set(key, [...(this.heads.get(key) ?? []), ref]);
    }
    const used = new Set([...workstreams.map(({ group }) => group.key), ...homes.values(), ...this.heads.keys()]);
    return {
      groups: [...this.groups.all.values()].filter(({ key, configured }) => configured || used.has(key))
        .map(({ key, name, configured }) => ({ key, name, configured, threads: this.heads.get(key) ?? [] })),
      workstreams: workstreams.map(({ piece, group, names, name }) => ({
        name, namedBy: 'rule', others: names.filter((one) => nameKey(one) !== nameKey(name)), group: group.key,
        // The group is known only now, and an agent's thread in a place that is kept apart from it is none of its own.
        threads: [...piece.threads].filter((ref) => threads.get(ref)!.own || mayHold(this.work, group.key, threads.get(ref)!.place)).sort((a, b) => Number(threads.get(b)!.own) - Number(threads.get(a)!.own)), places: piece.places,
      })),
      homes,
    };
  }
}

export function* sorting(facts: WorkFacts, work: Work): Slices<Sorted> {
  const sorter = new Sorter(facts, work);
  yield;
  return yield* sorter.sort();
}
export const sortByRules = (facts: WorkFacts, work = gather(facts)): Sorted => atOnce(sorting(facts, work));
