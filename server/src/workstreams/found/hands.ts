import type { MachineWork, WorkPull, WorkThread } from '../../t3-host/work-list.js';
import { overOf, projectPlace, pullId, repositoryId, type Pull } from './facts.js';
import { fromLinks, type PullNow } from './pull-now.js';

/*
 * Who works on which pull request, by the threads as their machines have them now. That a thread names one says little:
 * the thread that hands out work names those of all the others, and it runs all day. So each pull request is the work of
 * one thread, or of none when nobody can tell, and only those that work for that thread stand beside it. A thread can
 * have several, and is at work on one of them at a time.
 */

/** A thread as its machine has it now. */
export interface Hand {
  /** `<environmentId>:<threadId>` */
  ref: string;
  machine: string;
  /** The repository or project that it is in. */
  place: string | null;
  /** The thread that gave it its task. */
  over: string | null;
  thread: WorkThread;
}

/** So many others at least make a thread one that hands out work. */
const LEADS = 2;
/** Many work on such a branch, so it says of nobody whose work is on it. */
const SHARED_BRANCH = /^(?:main|master|trunk|dev|develop|development|staging|next|production|release)$/iu;

const push = <K, V>(all: Map<K, V[]>, key: K, one: V) => {
  const held = all.get(key);
  if (held) held.push(one);
  else all.set(key, [one]);
};
const ids = new WeakMap<WorkPull, string>();
export const linkId = (link: WorkPull): string => {
  const id = ids.get(link) ?? pullId(link.url);
  ids.set(link, id);
  return id;
};
const branchKey = (place: string | null, branch: string | null) => (place && branch && !SHARED_BRANCH.test(branch) ? `${place}\n${branch}` : null);
export const isSubagent = ({ thread }: Hand) => thread.lineage?.relationshipToParent === 'subagent';

/** The threads of these machines, as they are now. */
export function handsOf(machines: readonly MachineWork[]): Hand[] {
  return machines.flatMap(({ environmentId, label, projects, threads }) => {
    const homes = new Map(projects.map((one) => [one.id, projectPlace(environmentId, one)]));
    return threads.map((thread) => ({ ref: `${environmentId}:${thread.id}`, machine: label, place: homes.get(thread.projectId ?? '') ?? null, over: overOf(environmentId, thread), thread }));
  });
}

export class Hands {
  private readonly all: ReadonlyMap<string, Hand>;
  private readonly under = new Map<string, Hand[]>();
  /** What T3 says of each pull request, at every thread that lists it. */
  private readonly links = new Map<string, WorkPull[]>();
  private readonly naming = new Map<string, { hand: Hand; link: WorkPull }[]>();
  /** The repository of each pull request, who is on each branch, and what comes from there. */
  private readonly places: Map<string, string>;
  private readonly byBranch = new Map<string, Hand[]>();
  private readonly pullsAt = new Map<string, Set<string>>();
  private readonly nows = new Map<string, PullNow | null>();
  private readonly makers = new Map<string, Hand | null>();
  private readonly owners = new Map<string, Hand | null>();
  private readonly leaders = new Map<Hand, boolean>();

  /** `pulls` are those that the look knows, also without a thread, and `known` says what the tools have of one now. */
  constructor(hands: readonly Hand[], pulls: Iterable<Pick<Pull, 'id' | 'place'>> = [], private readonly known: (id: string) => PullNow | null = () => null) {
    this.all = new Map(hands.map((hand) => [hand.ref, hand]));
    this.places = new Map([...pulls].map(({ id, place }) => [id, place]));
    for (const hand of hands) {
      if (hand.over) push(this.under, hand.over, hand);
      const at = branchKey(hand.place, hand.thread.branch);
      if (at) push(this.byBranch, at, hand);
      for (const link of hand.thread.pulls) {
        const id = linkId(link);
        push(this.links, id, link);
        this.places.set(id, repositoryId(link.repository.key));
        // That two are of one stack says nothing of who made either.
        if (link.source !== 'stack') push(this.naming, id, { hand, link });
      }
    }
    for (const id of this.places.keys()) {
      const at = this.branchOf(id);
      if (at) this.pullsAt.set(at, (this.pullsAt.get(at) ?? new Set()).add(id));
    }
  }

  get(ref: string | null): Hand | undefined {
    return this.all.get(ref ?? '');
  }

  /** All that a thread names. */
  get pulls(): ReadonlyMap<string, readonly WorkPull[]> {
    return this.links;
  }

  /** What is known of a pull request now. Null when nobody knows more than that it is there. */
  pullOf(id: string): PullNow | null {
    const before = this.nows.get(id);
    if (before !== undefined) return before;
    const now = this.known(id) ?? fromLinks(this.links.get(id) ?? []);
    this.nows.set(id, now);
    return now;
  }

  /** The thread that a pull request is the work of: the one that made it, or else the only one that names it. */
  ownerOf(id: string): Hand | null {
    const before = this.owners.get(id);
    if (before !== undefined) return before;
    const [only, second] = new Set((this.naming.get(id) ?? []).map(({ hand }) => hand));
    const owner = this.makerOf(id) ?? (only && !second && !this.leads(only) ? only : null);
    this.owners.set(id, owner);
    return owner;
  }

  /** It hands out work, so it is on none of what the others do: several work on their own for it, or it names several more that others made than of its own. */
  leads(hand: Hand): boolean {
    const before = this.leaders.get(hand);
    if (before !== undefined) return before;
    const makers = hand.thread.pulls.map((link) => this.makerOf(linkId(link))).filter((maker) => maker !== null);
    const own = makers.filter((maker) => maker === hand).length;
    // One that the person opened out of it, as a fork, got no task from it.
    const leads = (this.under.get(hand.ref) ?? []).filter((one) => one.thread.createdBy !== 'user' && this.isApart(one, hand)).length >= LEADS || makers.length - own >= own + LEADS;
    this.leaders.set(hand, leads);
    return leads;
  }

  /** The thread whose work this one is a part of. Its own when it works by itself, or for one that only hands out work. */
  headOf(hand: Hand): Hand {
    const seen = new Set<Hand>();
    let at = hand;
    for (let over = this.get(at.over); over && !seen.has(over) && !this.isApart(at, over) && !this.leads(over); over = this.get(at.over)) {
      seen.add(at);
      at = over;
    }
    return at;
  }

  /**
   * The pull request that a thread is on now, or null when it is on none. Its own go first, whatever branch T3 names, since
   * T3 names that late. Of several it is the one of that branch, or else the one that moved last. Never all of them.
   */
  nowOf(hand: Hand): string | null {
    const head = this.headOf(hand);
    const here = [...this.pullsAt.get(branchKey(head.place, head.thread.branch) ?? '') ?? []].filter((id) => this.isOpen(id));
    const own = [...new Set([...head.thread.pulls.map(linkId), ...here])].filter((id) => this.isOpen(id) && this.ownerOf(id) === head);
    return this.lastOf(own.filter((id) => here.includes(id))) ?? this.lastOf(own) ?? (this.leads(head) ? null : this.lastOf(here));
  }

  /** The others on the branch of a pull request that have none of their own. */
  matesOf(id: string): Hand[] {
    return this.onBranch(id).filter((one) => this.ownerOf(id) !== one && !one.thread.pulls.some((link) => this.ownerOf(linkId(link)) === one));
  }

  /** Whether all that a thread made is over. */
  isDone(hand: Hand): boolean {
    const own = hand.thread.pulls.map(linkId).filter((id) => this.ownerOf(id) === hand);
    return own.length > 0 && !own.some((id) => this.isOpen(id));
  }

  private isOpen(id: string): boolean {
    return (this.pullOf(id)?.state ?? 'open') === 'open';
  }

  private lastOf(all: readonly string[]): string | null {
    return all.length < 2 ? all[0] ?? null : all.reduce((a, b) => ((this.pullOf(b)?.movedAt ?? '') > (this.pullOf(a)?.movedAt ?? '') ? b : a));
  }

  /** The thread that created a pull request, or else the one whose branch it is. */
  private makerOf(id: string): Hand | null {
    const before = this.makers.get(id);
    if (before !== undefined) return before;
    const [created, here] = [(this.naming.get(id) ?? []).filter(({ link }) => link.source === 'created').map(({ hand }) => hand), this.onBranch(id)];
    const maker = this.firstOf(created.filter((hand) => here.includes(hand))) ?? this.firstOf(created) ?? this.firstOf(here);
    this.makers.set(id, maker);
    return maker;
  }

  /** The one that the others work for, or else the one that was there first. */
  private firstOf(hands: readonly Hand[]): Hand | null {
    if (hands.length < 2) return hands[0] ?? null;
    const refs = new Set(hands.map(({ ref }) => ref));
    const top = hands.filter(({ over }) => !refs.has(over ?? ''));
    return [...(top.length ? top : hands)].sort((a, b) => (a.thread.createdAt ?? '9').localeCompare(b.thread.createdAt ?? '9'))[0];
  }

  private branchOf(id: string): string | null {
    return branchKey(this.places.get(id) ?? null, this.pullOf(id)?.branch ?? null);
  }

  private onBranch(id: string): readonly Hand[] {
    return this.byBranch.get(this.branchOf(id) ?? '') ?? [];
  }

  /** It works on its own: it is no subagent, or has a branch or a pull request of its own. */
  private isApart(hand: Hand, over: Hand): boolean {
    const [own, its] = [hand, over].map(({ place, thread }) => branchKey(place, thread.branch));
    return !isSubagent(hand) || (own !== null && own !== its) || hand.thread.pulls.some((link) => this.makerOf(linkId(link)) === hand);
  }
}
