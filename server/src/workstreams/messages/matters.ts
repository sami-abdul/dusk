import { aboutTask, pullBuild, threadBuild, type WorkMessage, type WorkstreamWait } from '@dusk/shared/types';
import { repositoryId, type Work, type WorkFacts } from '../found/facts.js';
import type { Filing } from '../found/filing.js';
import type { KeptWorkstream } from '../found/kept.js';
import { endsOf } from '../found/lay.js';
import type { FoundList } from '../found/look.js';
import { People } from '../found/people.js';
import { waitsIn, type Now } from '../found/standing.js';
import { addressOf, type Signs } from './signs.js';

/*
 * What messages can be about: the tasks, the pull requests and the threads of the list. One that has messages is kept
 * with them, so that it can still be named, and still has its place, when no tool speaks of it any more.
 */

export interface Matter {
  /** As `WorkMessage.about` names it. */
  about: string;
  title: string;
  /** What its tool calls it, such as "NW-131" or "#214". A thread has nothing of the kind. */
  ref: string | null;
  url: string | null;
  /** The ID of its group, or null when nobody knows it. */
  group: string | null;
  /** The IDs of the workstreams it is in. */
  places: readonly string[];
  /** Of a pull request: its repository in small letters, and its number. */
  pull: { repository: string; number: number } | null;
  /** Of a pull request: the tasks that it is for. They stay known when it has landed. */
  tasks: readonly string[];
}

/** Something that waits on somebody else than the person. */
export interface Waiting extends Pick<WorkstreamWait, 'kind' | 'since'> {
  matter: Matter;
  /** As the tool names them, which can be a login. */
  on: string;
  /** As the page calls them. */
  called: string;
}

export type Link = Exclude<WorkMessage['link'], 'confirmed'>;
export interface Named {
  about: string;
  link: Link;
  why: string;
  /** The words that name it. Null for a link, which a message can show under another name. */
  words: string | null;
}

export interface Sources {
  /** Null until the first look after a start. */
  list: Found | null;
  kept: readonly KeptWorkstream[];
  groupOfPlace: Filing['groupOfPlace'];
  now: Now;
  /** Those that have messages, as they were last known. */
  known: ReadonlyMap<string, Matter>;
}
type Found = Pick<FoundList, 'rows' | 'rest' | 'people' | 'away'> & { facts: Pick<WorkFacts, 'machines'>; work: Pick<Work, 'threads' | 'places' | 'tasks' | 'pulls' | 'apart'> };

const NOTHING: Found = {
  rows: [], rest: null, people: new People([]), away: { machines: new Set(), tools: new Set(), accounts: new Map(), isNameless: false },
  facts: { machines: [] }, work: { threads: new Map(), places: new Map(), tasks: new Map(), pulls: new Map(), apart: new Set() },
};
const push = <K, V>(all: Map<K, V[]>, key: K, one: V) => void (all.get(key)?.push(one) ?? all.set(key, [one]));
/** Names nobody anew, to find the person whom a tool means among those of another list. */
const AS_WRITTEN = { call: (name: string) => name } as People;
/** The page of a tracker itself is the address of no task. */
const isWhole = (address: string) => address.includes('/');
const only = <T>([one, another]: Iterable<T>): T | null => (another === undefined ? one ?? null : null);
export const WHOLE = 'workstream:';
const NO_TOOL = { ref: null, url: null, pull: null, tasks: [] } satisfies Partial<Matter>;

export class Matters {
  readonly waits: readonly Waiting[];
  private readonly list: Found;
  private readonly all = new Map<string, Matter>();
  private readonly byKey = new Map<string, Matter[]>();
  private readonly byAddress = new Map<string, Matter>();
  private readonly byNumber = new Map<number, Matter[]>();
  /** The pull requests of each thread, also those that landed. */
  private readonly pullsOf = new Map<string, { about: string; open: boolean }[]>();
  /** The workstreams that hold something. */
  private readonly holders = new Map<string, string[]>();
  /** The group of each workstream in the list. */
  private readonly groups: ReadonlyMap<string, string>;
  /** What the trackers of each group put before the numbers of their tasks. */
  private readonly letters = new Map<string, Set<string>>();
  /** The repositories of each group, by their short name. */
  private readonly repositories = new Map<string, Set<string>>();
  private readonly endOf: (id: string) => string;

  constructor(private readonly from: Sources) {
    this.list = from.list ?? NOTHING;
    const { list: { facts, work, rows }, from: { kept, known } } = this;
    const [byId, end] = [new Map(kept.map((one) => [one.id, one])), endsOf(kept)];
    this.endOf = (id) => { const one = byId.get(id); return one ? end(one).id : id; };
    this.groups = new Map(rows.map(({ one }) => [one.id, one.group]));
    for (const { one: { id, name, group }, share } of rows) {
      const about = `${WHOLE}${id}`;
      this.all.set(about, { ...NO_TOOL, about, title: name, group, places: [id] });
      for (const { issue } of share?.tasks ?? []) push(this.holders, aboutTask(issue), id);
      for (const { shown } of share?.pulls ?? []) push(this.holders, pullBuild(shown.url), id);
      for (const { ref } of share?.threads ?? []) push(this.holders, threadBuild(ref), id);
    }
    const note = (all: Map<string, Set<string>>, group: string, names: Iterable<string>) => all.set(group, new Set([...all.get(group) ?? [], ...names]));
    for (const { id, kind, name, codes } of work.places.values()) {
      const group = codes.size || kind === 'repository' ? this.groupAt(id) : null;
      if (group && codes.size) note(this.letters, group, codes);
      if (group && kind === 'repository') note(this.repositories, group, [name.toLowerCase().split('/').at(-1)!]);
    }
    for (const { issue, place } of work.tasks.values()) this.add({ ...this.held(aboutTask(issue), place), title: issue.title, ref: issue.issueKey, url: issue.url });
    for (const { shown, place, tasks } of work.pulls.values()) {
      const { title, url, number, repository } = shown;
      const matter = this.held(pullBuild(url), place);
      this.add({ ...matter, title, ref: `#${number}`, url, pull: { repository: repository.toLowerCase(), number }, tasks: tasks.size ? [...tasks].map((id) => aboutTask(work.tasks.get(id)!.issue)) : matter.tasks });
    }
    // One that landed is in the list of no tool any more, but its thread still names it.
    for (const { environmentId, threads } of facts.machines) for (const { id, pulls } of threads) for (const { url, number, title, repository, open } of pulls) {
      const [ref, about] = [`${environmentId}:${id}`, pullBuild(url)];
      push(this.pullsOf, ref, { about, open });
      if (!this.all.has(about)) this.add({ ...this.held(about, repositoryId(repository.key), ref), title: title ?? '', ref: `#${number}`, url, pull: { repository: repository.name.toLowerCase(), number } });
    }
    for (const matter of known.values()) if (!this.all.has(matter.about)) this.add(this.gone(matter));
    this.waits = this.findWaits();
  }

  /** As it is now, or as it was last known. */
  get(about: string): Matter | null {
    return (about.startsWith('thread:') && this.thread(about.slice('thread:'.length))) || (this.all.get(about) ?? null);
  }

  /** What a thread works on: its one open pull request, else its only one, else its one task, else itself. Null when the list has no such thread. */
  ofThread(ref: string): { about: string; title: string } | null {
    const { threads, tasks } = this.list.work;
    const thread = threads.get(ref);
    if (!thread) return null;
    const pulls = this.pullsOf.get(ref) ?? [];
    const aboutOf = (all: typeof pulls) => only(new Set(all.map(({ about }) => about)));
    const task = pulls.length ? null : only(thread.tasks);
    const group = this.thread(ref)?.group ?? null;
    const about = aboutOf(pulls.filter(({ open }) => open)) ?? aboutOf(pulls) ?? (task ? aboutTask(tasks.get(task)!.issue) : threadBuild(ref));
    const candidate = this.all.get(about);
    return { about: candidate && !this.mayCross(group, candidate.group) ? threadBuild(ref) : about, title: thread.title };
  }

  /** Whether every tool said what it has. Until then nobody can tell that a key is not somebody else's too. */
  get isComplete(): boolean {
    return this.list.away.tools.size === 0;
  }

  /** What these signs name when somebody of this group writes them. */
  named({ keys, addresses, numbers }: Signs, group: string | null): Named[] {
    const found = new Map<string, Named>();
    const add = ({ about }: Matter, link: Link, why: string, words: string | null) => {
      if (link === 'certain' ? found.get(about)?.link !== 'certain' : !found.has(about)) found.set(about, { about, link, why, words });
    };
    for (const address of addresses) {
      const matter = this.byAddress.get(address);
      if (matter && this.mayCross(group, matter.group)) add(matter, 'certain', `Links to ${matter.ref}`, null);
    }
    for (const { key, written, sure } of keys) {
      const codes = this.letters.get(group ?? '');
      const meant = this.meant(this.byKey.get(key) ?? [], group, codes?.has(key.replace(/-\d+$/, '').toLowerCase()));
      if (meant) add(meant.matter, sure ? meant.link : 'proposed', sure ? `Names ${key}` : `Says “${written}”`, written);
    }
    for (const { number, beside } of numbers) {
      const all = this.byNumber.get(number) ?? [];
      for (const name of all.length ? beside : []) {
        const isFull = name.includes('/');
        const its = all.filter(({ pull }) => (isFull ? pull!.repository : pull!.repository.split('/').at(-1)) === name);
        const meant = this.meant(its, group, isFull ? false : this.repositories.get(group ?? '')?.has(name) || undefined);
        if (meant) add(meant.matter, meant.link, `Names #${number} in ${meant.matter.pull!.repository}`, `#${number}`);
      }
    }
    return [...found.values()];
  }

  /** Whether one of the two is the pull request for the other one. */
  belongTogether(one: string, other: string): boolean {
    return this.isFor(one, other) || this.isFor(other, one);
  }

  /** Whether the first one is a pull request for that task. */
  isFor(pull: string, task: string): boolean {
    return this.all.get(pull)?.tasks.includes(task) ?? false;
  }

  /** What stands over the messages about something in a workstream: its task, when it is there too. */
  over(matter: Matter, workstream: string): Matter {
    const task = this.all.get(only(matter.tasks) ?? '');
    return task?.places.includes(workstream) ? task : matter;
  }

  visibleIn(matter: Matter, workstream: string, hidden: ReadonlySet<string>): boolean {
    const group = this.groups.get(workstream) ?? null;
    return matter.places.includes(workstream) && !(group && hidden.has(group)) && !(matter.group && hidden.has(matter.group)) && this.mayCross(group, matter.group);
  }

  isApart(group: string | null): group is string {
    return group !== null && this.list.work.apart.has(group);
  }

  private thread(ref: string): Matter | null {
    const thread = this.list.work.threads.get(ref);
    return thread ? { ...this.held(threadBuild(ref), thread.place, ref), title: thread.title } : null;
  }

  private add(matter: Matter) {
    const { about, ref, url, pull } = matter;
    this.all.set(about, matter);
    const address = addressOf(url ?? '');
    if (isWhole(address)) this.byAddress.set(address, matter);
    if (pull) push(this.byNumber, pull.number, matter);
    else if (ref) {
      push(this.byKey, ref.toUpperCase(), matter);
      // Plane has a short address for a task beside the one with its ID.
      const [host, workspace] = address.split('/');
      if (/\/issues\/[^/]+$/.test(address)) this.byAddress.set(`${host}/${workspace}/browse/${ref.toLowerCase()}`, matter);
    }
  }

  private groupAt(place: string | null): string | null {
    return (place && this.from.groupOfPlace({ kind: 'place', id: place })) || null;
  }

  /** Where the list has it now: by itself, or with its thread. One that works for another one can be in the list only with that one. */
  private held(about: string, place: string | null, thread?: string): Matter {
    const refs = thread ? [thread, this.list.work.threads.get(thread)?.leader ?? ''] : [];
    const holders = [about, ...refs.map(threadBuild)].map((one) => this.holders.get(one)).find(Boolean);
    // One whose workstream the person dismissed waits there for it to come back.
    const known = this.from.known.get(about);
    const places = holders ?? this.placesOf(known).filter((id) => !this.groups.has(id));
    return { ...NO_TOOL, about, title: '', tasks: known?.tasks ?? [], places, group: this.groupOf(places) ?? this.groupAt(place) };
  }

  /** One that no tool speaks of any more goes where its workstream went. */
  private gone(matter: Matter): Matter {
    const places = this.placesOf(matter);
    return { ...matter, places, group: this.groupOf(places) ?? matter.group };
  }

  private placesOf(matter: Matter | undefined): string[] {
    return [...new Set(matter?.places.map(this.endOf))];
  }

  private groupOf(places: readonly string[]): string | null {
    return only(new Set(places.flatMap((id) => this.groups.get(id) ?? [])));
  }

  /** Nothing crosses the border of a group that is kept apart. */
  mayCross(one: string | null, other: string | null): boolean {
    return !one || !other || one === other || !(this.isApart(one) || this.isApart(other));
  }

  /**
   * Which of these is meant in a group, and how sure that is. Two clients can each have an ENG-12, and then it is the one
   * of the client who speaks. `isOwn` says whether that one has things of this name too, which Dusk may not know: undefined
   * while nobody can tell.
   */
  private meant(all: readonly Matter[], group: string | null, isOwn: boolean | undefined): { matter: Matter; link: Link } | null {
    const here = group ? all.filter((one) => one.group === group) : [];
    const matter = only(here.length ? here : all);
    if (!matter || here.length) return matter && { matter, link: 'certain' };
    if (!this.mayCross(group, matter.group)) return null;
    if (!group || group === this.list.rest || isOwn === false) return { matter, link: 'certain' };
    return isOwn || !this.isComplete ? null : { matter, link: 'proposed' };
  }

  private findWaits(): Waiting[] {
    const { list: { work, people }, from: { now } } = this;
    const at = { ...now, people: AS_WRITTEN };
    const of = (about: string, waits: readonly WorkstreamWait[]) => waits.filter(({ on }) => on !== 'you' && on !== 'a team' && !/^the .+ team$/u.test(on))
      .map(({ on, kind, since }) => ({ matter: this.all.get(about)!, on, called: people.call(on), kind, since }));
    return [
      ...[...work.pulls.values()].flatMap((pull) => of(pullBuild(pull.shown.url), waitsIn({ tasks: [], pulls: [pull] }, at))),
      ...[...work.tasks.values()].flatMap((task) => of(aboutTask(task.issue), waitsIn({ tasks: [task], pulls: [] }, at))),
    ];
  }
}
