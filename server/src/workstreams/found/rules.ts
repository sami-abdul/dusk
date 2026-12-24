import type { WorkPlacePart } from '../../types.js';
import { gather, type Place, type Pull, type Task, type Thread, type Work, type WorkFacts } from './facts.js';
import { Groups, Votes, type SortedGroup } from './groups.js';
import { inside, isFolder, isKind, isName, keyWords, nameKey, partsOf, says, shown, slugWords, spell, withoutVerb } from './names.js';
import { shareOut, type PlaceShare } from './shares.js';

/*
 * Sorts what the machines and tools say into what the person is working on, without a model. The person's
 * own open threads say what they call their work. Tracker projects and repositories join them by names, by
 * issue keys and by pull requests, and what is left stands for itself.
 */

export interface SortedWorkstream {
  name: string;
  /** What else it is called, the best first. */
  others: string[];
  group: string;
  /** The person's threads in it, and then those that work for them. */
  threads: string[];
  places: PlaceShare[];
}

export interface Sorted {
  groups: SortedGroup[];
  workstreams: SortedWorkstream[];
  /** The group of each repository and project, for what belongs to none of its workstreams. */
  homes: Map<string, string>;
}

const DAY = 86_400_000;
/** What is finished and did not move for this long is no work of now. */
const GONE_MS = 30 * DAY;
/** The same for what still has something open in it. */
const OLD_MS = 56 * DAY;
/** The person came back to a thread over this time, so it is about more than one task. */
const LASTING_MS = 3 * DAY;
/** With this many open threads in one repository most of them are tasks, whatever their titles say. */
const CROWD = 5;
/** A tracker with more projects than this is a company's. Only those that the person works in are theirs. */
const FEW_PROJECTS = 12;

/** Says what kind of part a repository or a project is. Two that differ in nothing else are one piece of work. */
const PARTS = new Set(`web webapp app apps api ios android mobile native server backend frontend client ui site website docs infra sdk cli admin worker
  service services core db database shared common config deploy landing marketing www desktop extension bot monorepo platform repo main dev`.split(/\s+/));
/** Teams and folders that every company has. */
const PLAIN = new Set(`team engineering development product design marketing operation op general backlog company internal all it main default workspace
  software tech eng dev sale support`.split(/\s+/));

/** Whether two names mean one piece of work: the same words, or one goes into detail about the other. */
function oneWork(a: readonly string[], b: readonly string[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (!short.length) return false;
  if (short.join(' ') === long.join(' ')) return true;
  return short.length > 1 ? says(long, short) : long[0] === short[0] && !PARTS.has(short[0]) && !PLAIN.has(short[0]);
}

/** Where a name comes from, the best first. */
const NAMED_BY = { thread: 0, given: 1, tracker: 2, slug: 3 } as const;

/** One workstream while it is put together. */
class Piece {
  readonly names: { text: string; by: number }[] = [];
  readonly threads = new Set<string>();
  readonly votes = new Votes();
  private readonly held = new Map<string, PlaceShare>();

  constructor(readonly words: readonly string[]) {}

  get key(): string {
    return this.words.join(' ');
  }

  get places(): PlaceShare[] {
    return [...this.held.values()];
  }

  at(place: string | null): PlaceShare | undefined {
    return this.held.get(place ?? '');
  }

  call(text: string, by: number) {
    if (!this.names.some((name) => name.text === text)) this.names.push({ text, by });
    this.names.sort((a, b) => a.by - b.by);
  }

  /** Adds a place, or a part of it. All of it wins over a part. */
  live({ id, part, tasks = [], main }: PlaceShare) {
    const known = this.held.get(id);
    if (!known || (known.part && !part)) this.held.set(id, { id, part });
    const held = this.held.get(id)!;
    if (held.part && tasks.length) held.tasks = [...new Set([...(held.tasks ?? []), ...tasks])];
    if (main) held.main = true;
  }

  take(other: Piece) {
    for (const { text, by } of other.names) this.call(text, by);
    for (const thread of other.threads) this.threads.add(thread);
    for (const place of other.places) this.live(place);
  }

  /** Whether nothing says that it is of another group. */
  fits(group: string | null): boolean {
    const { best } = this.votes;
    return !group || !best || best === group;
  }
}

/** What a title is about, once the group in front of it is taken off. */
interface About {
  group: string | null;
  text: string;
  words: readonly string[];
}

/** What the title of one of the person's threads says. */
interface Saying extends About {
  thread: Thread;
  /** How sure it is that the person works on this for a while, and not on one task. */
  sure: number;
}

interface Here { threads: Thread[]; tasks: Task[]; pulls: Pull[] }

class Sorter {
  private readonly work: Work;
  private readonly groups: Groups;
  private readonly own: Thread[];
  private readonly projects: Place[];
  private readonly repositories: Place[];
  private readonly here = new Map<string, Here>();
  /** The tasks that a thread or a pull request of the person's names. */
  private readonly touched = new Set<string>();
  /** What tracker projects, repositories and the starts of tasks are called. */
  private readonly known = new Set<string>();
  private pieces: Piece[] = [];
  /** The person's threads that name no piece of work. */
  private readonly rest: Saying[] = [];
  private readonly groupOf = new Map<Piece, string>();

  constructor(private readonly facts: WorkFacts) {
    this.work = gather(facts);
    this.groups = new Groups(facts);
    const places = [...this.work.places.values()];
    this.own = [...this.work.threads.values()].filter(({ own, settled }) => own && !settled);
    this.repositories = places.filter(({ kind }) => kind === 'repository');
    this.projects = places.filter(({ kind, scope }) => (kind === 'linear' || kind === 'plane') && scope !== 'linearTeams');
    for (const { id } of places) this.here.set(id, { threads: [], tasks: [], pulls: [] });
    for (const thread of this.work.threads.values()) {
      this.here.get(thread.place ?? '')?.threads.push(thread);
      for (const id of thread.tasks) this.touched.add(id);
    }
    for (const task of this.work.tasks.values()) this.here.get(task.place)!.tasks.push(task);
    for (const pull of this.work.pulls.values()) {
      this.here.get(pull.place)!.pulls.push(pull);
      if (pull.forMe) for (const id of pull.tasks) this.touched.add(id);
    }
  }

  sort(): Sorted {
    this.knowGroups();
    this.takeThreads();
    this.takeProjects();
    this.takeTeams();
    this.takeRepositories();
    this.takeFolders();
    this.placeThreads();
    this.chooseGroups();
    this.leaveOutOld();
    return this.result();
  }

  /** The areas that something besides one title speaks of: T3's own groups, owners of repositories, initiatives. */
  private knowGroups() {
    for (const { group } of this.own) if (group) this.groups.add(group, true);
    for (const place of this.repositories) {
      const owner = this.ownerOf(place);
      if (owner && this.isUsed(place)) this.groups.add(owner, true);
    }
    const holding = new Map<string, number>();
    for (const { over, name } of this.projects) for (const one of over) if (this.isArea(one, name)) holding.set(one, (holding.get(one) ?? 0) + 1);
    for (const [over, count] of holding) this.groups.add(over, count > 2);

    for (const place of this.projects) this.known.add(nameKey(place.name));
    for (const place of this.repositories) this.known.add(this.aboutRepository(place).words.join(' '));
    const shared = new Map<string, Set<string>>();
    for (const { title } of this.own) {
      const { area, name } = partsOf(title);
      if (area && !isKind(area) && isName(area) && !this.known.has(nameKey(area))) shared.set(area, (shared.get(area) ?? new Set()).add(nameKey(name)));
    }
    for (const [area, names] of shared) if (names.size > 1) this.groups.add(area, true);
    for (const { area } of this.work.tasks.values()) if (area) this.known.add(area);
  }

  /** Whether the name over a project says an area of work. "Engineering" says none, and neither does its own name. */
  private isArea(over: string, name: string): boolean {
    return nameKey(over) !== nameKey(name) && !keyWords(over).every((word) => PLAIN.has(word));
  }

  /** The owner of a repository, unless it is the person's own account. */
  private ownerOf(place: Place): string | null {
    const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const owner = place.name.split('/').slice(0, -1).join('/');
    const { logins, names } = this.facts.me;
    return owner && ![...logins, ...names].some((name) => letters(name) === letters(owner)) ? owner : null;
  }

  /** Whether the person or their agents have it on a machine, or it waits on them. */
  private isUsed({ id }: Place): boolean {
    const { threads, pulls } = this.here.get(id)!;
    return threads.some(({ own, movedAt }) => own || this.isRecent(movedAt)) || pulls.some(({ forMe, threads: by }) => forMe || by.size > 0);
  }

  private isRecent(at: number, within = GONE_MS): boolean {
    return at > this.facts.now - within;
  }

  private isRepository(place: string | null): boolean {
    return this.work.places.get(place ?? '')?.kind === 'repository';
  }

  /** "acme-web-app" is about "web app" at Acme. */
  private aboutRepository(place: Place): About {
    const slug = slugWords(place.name.split('/').at(-1) ?? place.name);
    const group = this.groups.before(slug.map(nameKey));
    const words = slug.slice(group?.words.length ?? 0);
    return { group: group?.key ?? null, text: spell(words), words: words.map(nameKey) };
  }

  /** "Acme: Patient app" and "Acme patient app" are about "Patient app", when Acme is known to be a group. */
  private about(title: string): About {
    const { area, name } = partsOf(title);
    const group = area ? this.groups.named(area)?.key ?? null : null;
    // One start alone is no group. "Kitchen: tiles" is about the kitchen tiles, and "Launch: Orbit" about Orbit.
    const whole = shown(area && !group && !isKind(area) ? `${area} ${inside(name)}` : name);
    const before = this.groups.before(whole.split(' ').map(nameKey));
    const text = before ? whole.split(' ').slice(before.words.length).join(' ').replace(/^[^\p{L}\p{N}]+/u, '') : whole;
    return { group: group ?? before?.key ?? null, text, words: keyWords(text) };
  }

  /** Reads what a thread is about. A title can name two pieces of work at once. */
  private read(thread: Thread): Saying[] {
    const { area, name } = partsOf(thread.title);
    // "Website: fix the login" is about the website, and so is "Shop: checkout" when there is a shop to work on.
    const isDetail = area && !this.groups.named(area) && isName(area) && (!isName(name) || this.known.has(nameKey(area)));
    const said = this.about(isDetail ? area : thread.title);
    const group = said.group ?? (thread.group ? this.groups.named(thread.group)?.key ?? null : null);
    const halves = said.text.split(/\s+(?:&|\+|and|und|y|et)\s+/u);
    const isKnown = (half: string) => this.known.has(nameKey(half)) || this.own.some((one) => one !== thread && nameKey(partsOf(one.title).name) === nameKey(half));
    return (halves.length === 2 && halves.every((half) => isName(half) && isKnown(half)) ? halves : [said.text]).map((half) => {
      const clear = isName(half);
      const text = clear ? half : withoutVerb(half);
      const lasting = thread.spanMs >= LASTING_MS;
      const signs = [thread.pinned, group !== null, lasting, thread.followers > 1, thread.followers > 1, clear && this.known.has(nameKey(half)),
        // In a folder nothing else says what the work is, so a talk over days counts for more there.
        lasting && !this.isRepository(thread.place)];
      return { thread, group, text, words: keyWords(text), sure: (clear ? 2 : 0) + signs.filter(Boolean).length };
    });
  }

  /** Threads that name a piece of work, and those that go into detail about one. */
  private takeThreads() {
    const crowd = new Map<string | null, number>();
    for (const { place } of this.own) crowd.set(place, (crowd.get(place) ?? 0) + 1);
    // The shortest name first, since the others go into detail about it.
    const sayings = this.own.flatMap((thread) => this.read(thread)).sort((a, b) => a.words.length - b.words.length || b.sure - a.sure);
    for (const saying of sayings) {
      const { thread, group, text, words, sure } = saying;
      const like = this.pieces.filter((piece) => piece.fits(group) && oneWork(words, piece.words)
        && (piece.key === words.join(' ') || !this.projects.some(({ name }) => nameKey(name) === words.join(' '))));
      const held = like.find(({ threads }) => like.length > 1 && [...threads].some((ref) => this.work.threads.get(ref)!.place === thread.place)) ?? like[0];
      const needed = !this.isRepository(thread.place) ? 2 : crowd.get(thread.place)! < CROWD ? 3 : 4;
      const isGroup = !group && this.groups.named(text)?.firm;
      if (!held && (isGroup || !isName(text) || sure < needed)) {
        this.rest.push(saying);
        continue;
      }
      const piece = held ?? this.make(words);
      piece.threads.add(thread.ref);
      piece.votes.add(group, 'thread');
      if (isName(text)) piece.call(text, NAMED_BY.thread);
    }
    for (const { leader, ref } of this.work.threads.values()) {
      if (leader) for (const { threads } of this.pieces) if (threads.has(leader)) threads.add(ref);
    }
  }

  private make(words: readonly string[]): Piece {
    const piece = new Piece(words);
    this.pieces.push(piece);
    return piece;
  }

  /** The pieces of work of that name, those with the very same words first. */
  private like(words: readonly string[], group: string | null): Piece[] {
    return this.pieces.filter((piece) => piece.fits(group) && oneWork(piece.words, words))
      .sort((a, b) => Number(b.key === words.join(' ')) - Number(a.key === words.join(' ')) || b.words.length - a.words.length);
  }

  /** Tracker projects that are one piece of work: the same name, or one name with something behind it. */
  private families(): (About & { places: Place[] })[] {
    const starts = this.projects.map(({ name }) => nameKey(partsOf(name).area ?? ''));
    const read = this.projects.map((place) => {
      const { area } = partsOf(place.name);
      const isStart = area && !this.groups.named(area) && starts.filter((one) => one === nameKey(area)).length > 1;
      const about = this.about(isStart ? area : place.name);
      return { place, ...about, group: this.groups.setting(place) ?? about.group };
    });
    const families: (About & { places: Place[] })[] = [];
    for (const { place, group, text, words } of read.sort((a, b) => a.words.length - b.words.length)) {
      const family = families.find((one) => (!group || !one.group || group === one.group)
        && (one.words.join(' ') === words.join(' ') || (one.words.length > 1 && says(words.slice(0, one.words.length), one.words))));
      if (!family) families.push({ group, text, words, places: [place] });
      else {
        family.places.push(place);
        family.group ??= group;
      }
    }
    return families;
  }

  /** A project goes to the work of its name, or to the threads that work on its tasks. Several can share it. */
  private takeProjects() {
    for (const { group, text, words, places } of this.families()) {
      const tasks = places.flatMap(({ id }) => this.here.get(id)!.tasks);
      const open = tasks.filter((task) => task.open).length;
      const tied = this.tied(tasks, group);
      const over = new Set(places.flatMap((place) => [...place.over].map(nameKey)));
      const [named = this.pieces.find((piece) => over.has(piece.key) && piece.fits(group))] = this.like(words, group);
      const only = tied.length === 1 && (open <= 6 || tied[0].count >= open * 0.3) ? tied[0].piece : undefined;
      const whole = named ?? only ?? (tied.length < 2 && (this.isTheirs(tasks) || this.isFew(places[0])) ? this.make(words) : undefined);
      for (const { piece, part, linked } of tied) if (piece !== whole) this.livePartly(piece, places, part, linked);
      for (const { id } of places) whole?.live({ id, part: null });
      whole?.call(text, NAMED_BY.tracker);
    }
  }

  /** Issues without a project. Their team is a piece of work only when nothing else is known of it. */
  private takeTeams() {
    for (const team of [...this.work.places.values()].filter(({ scope }) => scope === 'linearTeams')) {
      const { tasks } = this.here.get(team.id)!;
      const { group, text, words } = this.about(team.name);
      const tied = this.tied(tasks, this.groups.setting(team));
      for (const { piece, part, linked } of tied) this.livePartly(piece, [team], part, linked);
      if (tied.length || this.projects.some(({ over }) => over.has(team.name)) || !(this.isTheirs(tasks) || this.isFew(team))) continue;
      const [piece = this.make(words)] = this.like(words, group);
      piece.live({ id: team.id, part: null });
      piece.call(text, NAMED_BY.tracker);
    }
  }

  /** Who works on some of these tasks: by the start of a title, by its name in one, or by a thread that names the task. */
  private tied(tasks: readonly Task[], group: string | null) {
    return this.pieces.filter((piece) => piece.fits(group)).flatMap((piece) => {
      const byThread = new Set([...piece.threads].flatMap((ref) => [...this.work.threads.get(ref)!.tasks]));
      const linked = tasks.filter(({ id }) => byThread.has(id));
      const starting = tasks.filter(({ area }) => area === piece.key);
      const saying = piece.words.length > 1 || !PARTS.has(piece.key) ? tasks.filter(({ words }) => says(words, piece.words)) : [];
      if (!linked.length && !starting.length && saying.length < 2) return [];
      const text = piece.names[0]?.text ?? '';
      const part: WorkPlacePart = saying.length > starting.length ? { by: 'name', text } : starting.length ? { by: 'start', text } : { by: 'chosen', text: null };
      return [{ piece, part, linked, count: new Set([...linked, ...starting, ...saying].filter(({ open }) => open)).size }];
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

  private isFew({ kind }: Place): boolean {
    return this.projects.filter((place) => place.kind === kind).length <= FEW_PROJECTS;
  }

  /** Several workstreams can live in one repository, and one in several. */
  private takeRepositories() {
    const { byTask } = shareOut(this.work, this.pieces, new Map());
    const byThread = new Map<string, Piece[]>();
    for (const piece of this.pieces) for (const ref of piece.threads) byThread.set(ref, [...(byThread.get(ref) ?? []), piece]);
    const alone: { place: Place; about: About; base: string[] }[] = [];
    for (const place of this.repositories) {
      const about = this.aboutRepository(place);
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
        count([...pull.tasks].flatMap((id) => byTask.get(id) ?? []), 'named');
      }
      const like = new Set(this.like(about.words, about.group));
      for (const piece of like) count([piece], 'named');
      const weights = [...signs].map(([piece, { own, agents, opened, named }]) =>
        ({ piece, own, weight: Math.min(6, own * 3) + Math.min(5, agents) + Math.min(6, opened * 2) + Math.min(6, named * 2) + (like.has(piece) ? 3 : 0) }));
      const total = weights.reduce((sum, { weight }) => sum + weight, 0);
      // Whoever has a thread there works there, however much more another one does.
      const claims = weights.filter(({ own, weight }) => own || (weight > 1 && weight >= total * 0.15));
      for (const { piece } of claims) piece.live({ id: place.id, part: null, ...(like.has(piece) ? { main: true } : {}) });
      const waiting = this.rest.filter(({ thread }) => thread.place === place.id && this.isRecent(thread.movedAt)).length;
      if (this.isUsed(place) && (!claims.length || (waiting > 1 && !like.size))) {
        const base = [...about.words];
        while (base.length > 1 && PARTS.has(base.at(-1)!)) base.pop();
        alone.push({ place, about, base });
      }
    }
    // The shortest first, since the others only add a part to its name.
    const named = new Map<Piece, string[]>();
    for (const { place, about, base } of alone.sort((a, b) => a.about.words.length - b.about.words.length)) {
      const [piece = this.make(base)] = this.like(base, about.group);
      piece.live({ id: place.id, part: null, main: true });
      if (about.group) piece.votes.add(about.group, 'start');
      for (const given of place.given) if (!isFolder(given)) piece.call(this.about(given).text, NAMED_BY.given);
      named.set(piece, [...(named.get(piece) ?? []), about.text]);
    }
    // "notes-api" and "notes-web" are the notes.
    for (const [piece, [first, second]] of named) piece.call(second ? first.split(' ').slice(0, piece.words.length).join(' ') : first, NAMED_BY.slug);
  }

  /** T3 projects without a repository. One that holds many things is a folder and says nothing of the work in it. */
  private takeFolders() {
    for (const place of [...this.work.places.values()].filter(({ kind }) => kind === 't3_project')) {
      const { threads } = this.here.get(place.id)!;
      const pieces = this.pieces.filter((piece) => threads.some(({ ref }) => piece.threads.has(ref)));
      for (const piece of pieces) piece.live({ id: place.id, part: null });
      const { group, text, words } = this.about(place.name);
      const isMachine = this.facts.machines.some(({ label }) => nameKey(label) === nameKey(place.name));
      if (isFolder(place.name) || isMachine) continue;
      if (pieces.length > 1) for (const piece of pieces) piece.votes.add(this.groups.add(place.name), 'folder');
      if (pieces.length || !threads.some((thread) => this.own.includes(thread))) continue;
      const [piece = this.make(words)] = this.like(words, group);
      piece.live({ id: place.id, part: null, main: true });
      piece.call(text, NAMED_BY.given);
    }
  }

  /** Threads that name nothing go where their tasks and pull requests are, or into the only work of their repository. */
  private placeThreads() {
    const { byTask } = shareOut(this.work, this.pieces, new Map());
    const placed = new Set(this.pieces.flatMap(({ threads }) => [...threads]));
    for (const thread of this.work.threads.values()) {
      if (placed.has(thread.ref)) continue;
      const tasks = [...thread.tasks, ...[...thread.pulls].flatMap((id) => [...this.work.pulls.get(id)!.tasks])];
      const here = this.pieces.filter((piece) => piece.at(thread.place));
      const words = keyWords(thread.title);
      const found = [
        [...new Set(tasks.flatMap((id) => byTask.get(id) ?? []))],
        (here.length ? here : this.pieces).filter((piece) => piece.words.length + here.length > 1 && says(words, piece.words)),
        here.filter((piece) => piece.at(thread.place)!.main),
        // That two threads lie in one folder says nothing.
        this.isRepository(thread.place) ? here : [],
      ].find(({ length }) => length);
      if (found?.length === 1) found[0].threads.add(thread.ref);
    }
  }

  private chooseGroups() {
    for (const piece of this.pieces) {
      for (const ref of piece.threads) {
        const { own, title, group } = this.work.threads.get(ref)!;
        if (!own) continue;
        piece.votes.add(this.groups.byPattern(title), this.facts.ownWorkspaces ? 'settings' : 'pattern');
        if (group) piece.votes.add(this.groups.add(group), 't3Group');
      }
      for (const { id } of piece.places) this.speak(this.work.places.get(id)!, piece.votes);
    }
    // One name in one group is one piece of work.
    const kept = new Map<string, Piece>();
    for (const piece of this.pieces) {
      const group = piece.votes.best ?? this.groups.fallback;
      const held = kept.get(`${group}\n${piece.key}`);
      if (held) held.take(piece);
      else kept.set(`${group}\n${piece.key}`, piece);
      this.groupOf.set(piece, group);
    }
    this.pieces = [...kept.values()];
    for (const piece of this.pieces) {
      const group = this.groups.all.get(this.groupOf.get(piece)!)!;
      const isAlone = this.pieces.every((one) => one === piece || this.groupOf.get(one) !== group.key);
      if (!group.configured && isAlone && this.groups.named(piece.key) === group) this.groupOf.set(piece, this.groups.fallback);
    }
  }

  /** What a place says of the group of the work in it. */
  private speak(place: Place, votes: Votes) {
    votes.add(this.groups.setting(place), place.picked ? 'picked' : 'settings');
    for (const over of place.over) if (this.isArea(over, place.name)) votes.add(this.groups.add(over), 'over');
    if (place.kind !== 'repository') {
      votes.add(this.about(place.name).group ?? this.groups.named(place.name)?.key, 'named');
      return;
    }
    const { group } = this.aboutRepository(place);
    const owner = this.ownerOf(place);
    if (group) votes.add(group, 'start');
    else if (owner) votes.add(this.groups.add(owner), 'owner');
  }

  /** Leaves out what is finished, and what nobody touched for long. */
  private leaveOutOld() {
    const { of } = shareOut(this.work, this.pieces, new Map());
    this.pieces = this.pieces.filter((piece) => {
      const { threads, tasks, pulls } = of.get(piece)!;
      const moved = Math.max(0, ...threads.map(({ movedAt }) => movedAt), ...tasks.map(({ issue }) => Date.parse(issue.updatedAt ?? '') || 0));
      return threads.some(({ own, settled }) => own && !settled) || tasks.some(({ open, mine }) => open && mine) || pulls.some(({ forMe }) => forMe)
        || this.isRecent(moved, tasks.some(({ open }) => open) ? OLD_MS : GONE_MS);
    });
  }

  /** The group of each place that somebody works in, for what none of its workstreams claims. */
  private homes(): Map<string, string> {
    const homes = new Map<string, string>();
    for (const place of this.work.places.values()) {
      const groups = this.pieces.filter((piece) => piece.at(place.id)).map((piece) => this.groupOf.get(piece)!);
      // What a team has of the person's stays with the team, also when it belongs to nothing else yet.
      if (!groups.length && !(place.scope === 'linearTeams' && this.isTheirs(this.here.get(place.id)!.tasks))) continue;
      const often = (group: string) => groups.filter((one) => one === group).length;
      const [most = this.groups.named(place.name)?.key] = [...new Set(groups)].sort((a, b) => often(b) - often(a));
      homes.set(place.id, this.groups.setting(place) ?? most ?? this.groups.fallback);
    }
    return homes;
  }

  private result(): Sorted {
    const taken = new Set<string>();
    const workstreams = this.pieces.map((piece) => {
      const group = this.groups.all.get(this.groupOf.get(piece)!)!;
      const names = [...new Set(piece.names.map(({ text }) => shown(text)))];
      return { piece, group, names: names.length ? names : [spell(piece.words)], name: '' };
    });
    // Where two groups share a name, the one keeps it that the person calls so. The other says its group, or has another name.
    for (const one of [...workstreams].sort((a, b) => (a.piece.names[0]?.by ?? 9) - (b.piece.names[0]?.by ?? 9))) {
      one.name = one.names.find((name) => !taken.has(nameKey(name))) ?? `${one.group.name} ${inside(one.names[0])}`;
      taken.add(nameKey(one.name));
    }
    const homes = this.homes();
    const used = new Set([...workstreams.map(({ group }) => group.key), ...homes.values()]);
    const { threads } = this.work;
    return {
      groups: [...this.groups.all.values()].filter(({ key, configured }) => configured || used.has(key)).map(({ key, name, configured }) => ({ key, name, configured })),
      workstreams: workstreams.map(({ piece, group, names, name }) => ({
        name, others: names.filter((one) => one !== name), group: group.key,
        threads: [...piece.threads].sort((a, b) => Number(threads.get(b)!.own) - Number(threads.get(a)!.own)), places: piece.places,
      })),
      homes,
    };
  }
}

export const sortByRules = (facts: WorkFacts): Sorted => new Sorter(facts).sort();
