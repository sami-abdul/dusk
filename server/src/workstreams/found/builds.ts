import { NO_BUILDS, threadBuild, WORK_BUILD_STAGES } from '@dusk/shared/types';
import type { WorkAgent, WorkBuild, WorkBuildCounts, WorkBuildsAnswer, WorkHold } from '../../types.js';
import type { MachineWork } from '../../t3-host/work-list.js';
import { DAY, isMe, mayHold, newPull, shownFrom, type Pull, type Task } from './facts.js';
import { Hands, handsOf, isSubagent, type Hand } from './hands.js';
import type { FoundList, Listed } from './look.js';
import type { PullNow } from './pull-now.js';
import type { Share } from './shares.js';
import { cut, isHeldUp, type Now, type OpenAsk } from './standing.js';

/*
 * The builds of each workstream as they stand at this moment: what the last look found, with what the machines, GitHub
 * and the Inbox say since. A look sorts all of the work and costs a while. This asks only what is at work, so a run that
 * begins or ends and a merge are on the page at once.
 */

/** What stands under a workstream as landed without asking for more. */
const LANDED_MS = 30 * DAY;
const LANDED_MAX = 40;
/** A thread without a pull request is a build for so long after it last worked. */
const FRESH_MS = DAY;
const AGENTS_MAX = 12;

/** All that the builds are made of. */
export interface Scene {
  list: FoundList;
  /** The machines as they are now. */
  machines: readonly MachineWork[];
  /** What the tools say of a pull request now, by its ID. Null when they know nothing of it. */
  known: (id: string) => PullNow | null;
  asks: readonly OpenAsk[];
  now: Now;
}

/** What is in a workstream now. */
export interface RowNow {
  /** As the look found it, but with what is open and what landed by now. */
  share: Share;
  /** How many of its threads are at work. */
  running: number;
  /** The open ones, in the order to show them. */
  open: readonly WorkBuild[];
  stages: WorkBuildCounts;
}

const timeOf = (at: string | null) => (at ? Date.parse(at) || 0 : 0);
/** Somebody else's address opens only when it is one of the web. */
const web = (url: string | null | undefined) => (url && /^https?:\/\/[^\s/]/iu.test(url) ? url : null);
const latest = (all: readonly (string | null)[]) => all.reduce((a, b) => (timeOf(b) > timeOf(a) ? b : a), null);
const push = <K, V>(all: Map<K, V[]>, key: K, one: V) => {
  const held = all.get(key);
  if (held) held.push(one);
  else all.set(key, [one]);
};

/** The threads that the last look read, also those that it left out. */
const readBy = new WeakMap<FoundList, ReadonlySet<string>>();
function wasRead(list: FoundList): ReadonlySet<string> {
  const known = readBy.get(list) ?? new Set(list.facts.machines.flatMap(({ environmentId, threads }) => threads.map(({ id }) => `${environmentId}:${id}`)));
  readBy.set(list, known);
  return known;
}

export class Builds {
  private readonly hands: Hands;
  private readonly asks = new Map<string, OpenAsk[]>();
  /** Who is at work on each build, or waits there for an answer. */
  private readonly busy = new Map<string, Hand[]>();
  /** What came since the look, by the thread of the look that it belongs to. */
  private readonly cameHands = new Map<string, Hand[]>();
  private readonly camePulls = new Map<string, Pull[]>();
  private readonly rows = new Map<Listed, RowNow>();

  constructor(private readonly scene: Scene) {
    const { list, machines, asks, known } = scene;
    const { work, facts } = list;
    const read = wasRead(list);
    // What the settings file keeps out of Dusk stands nowhere, and what a clock starts is nobody's work.
    const hands = handsOf(machines).filter(({ ref, thread }) => work.threads.has(ref) || (!read.has(ref) && !facts.leftOut(thread.title)));
    this.hands = new Hands(hands, [...work.pulls.values(), ...work.landed.values()], known);
    for (const ask of asks) push(this.asks, ask.ref, ask);
    for (const hand of hands) {
      if (!work.threads.has(hand.ref)) {
        const at = this.foundWith(hand);
        if (at) push(this.cameHands, at, hand);
      }
      if (this.isAtWork(hand)) push(this.busy, this.hands.nowOf(hand) ?? threadBuild(this.hands.headOf(hand).ref), hand);
    }
    for (const [id, [link]] of this.hands.pulls) {
      if (work.pulls.has(id) || work.landed.has(id)) continue;
      const owner = this.hands.ownerOf(id);
      const [at, place] = [owner && this.foundWith(owner), work.places.get(`repository:${link.repository.key}`)];
      if (at && place && web(link.url)) push(this.camePulls, at, newPull(shownFrom(link, place.name), place.id));
    }
  }

  /** What is in one now. Null until the first look after a start. */
  of(row: Listed): RowNow | null {
    if (!row.share) return null;
    const known = this.rows.get(row) ?? this.make(row, row.share);
    this.rows.set(row, known);
    return known;
  }

  /** The open builds of one and those that landed lately, or the ones that landed before a day, the newest first. */
  page(row: Listed, before: string | null = null): WorkBuildsAnswer {
    const now = this.of(row);
    if (!now) return { builds: [], older: null };
    const all = now.share.landed.map((pull) => ({ pull, at: this.landedAt(pull) })).sort((a, b) => timeOf(b.at) - timeOf(a.at) || a.pull.id.localeCompare(b.pull.id));
    const since = before === null ? this.scene.now.now - LANDED_MS : -Infinity;
    const rest = all.filter(({ at }) => before === null || timeOf(at) < timeOf(before));
    const near = rest.filter(({ at }) => timeOf(at) >= since);
    // Those of one moment come together, since the next page begins with a time.
    const page = near.filter(({ at }) => near.length <= LANDED_MAX || timeOf(at) >= timeOf(near[LANDED_MAX - 1].at));
    const left = rest.length - page.length;
    return {
      builds: [...(before === null ? now.open : []), ...page.map(({ pull }) => this.ofPull(pull))],
      older: left ? { landed: left, before: page.at(-1)?.at ?? new Date(since).toISOString() } : null,
    };
  }

  private make(row: Listed, share: Share): RowNow {
    const { work } = this.scene.list;
    const { hands } = this;
    const pulls = new Map([...share.pulls, ...share.landed].filter(({ shown }) => web(shown.url)).map((pull) => [pull.id, pull]));
    const open: WorkBuild[] = [];
    let running = 0;
    for (const { ref } of share.threads) {
      for (const pull of this.camePulls.get(ref) ?? []) if (mayHold(work, row.one.group, pull.place)) pulls.set(pull.id, pull);
      for (const hand of [hands.get(ref), ...this.cameHands.get(ref) ?? []]) {
        if (!hand) continue;
        if (hand.thread.running) running++;
        if (this.busy.has(threadBuild(hand.ref)) && !hands.leads(hand)) open.push(this.ofThread(hand));
      }
    }
    const states = Map.groupBy(pulls.values(), ({ id }) => hands.pullOf(id)?.state ?? 'open');
    for (const pull of states.get('open') ?? []) open.push(this.ofPull(pull));
    open.sort((a, b) => WORK_BUILD_STAGES.indexOf(a.stage) - WORK_BUILD_STAGES.indexOf(b.stage) || timeOf(b.movedAt) - timeOf(a.movedAt) || a.id.localeCompare(b.id));
    const landed = states.get('landed') ?? [];
    const stages = { ...NO_BUILDS, landed: landed.filter((pull) => timeOf(this.landedAt(pull)) >= this.scene.now.now - LANDED_MS).length };
    for (const { stage } of open) stages[stage]++;
    return { share: { ...share, pulls: states.get('open') ?? [], landed }, running, open, stages };
  }

  /** The thread of the look that one belongs to: itself, or the first one above it that the look knows. */
  private foundWith(hand: Hand): string | null {
    const { threads } = this.scene.list.work;
    const seen = new Set<string>();
    let at: string | null = hand.ref;
    while (at && !threads.has(at)) {
      if (seen.has(at)) return null;
      seen.add(at);
      at = this.hands.get(at)?.over ?? null;
    }
    return at;
  }

  /** Whether a thread does something, waits for an answer, or did so a while ago with nothing to show for it yet. */
  private isAtWork(hand: Hand): boolean {
    const { ref, thread } = hand;
    return thread.running || this.asks.has(ref)
      || (!thread.settled && !isSubagent(hand) && timeOf(thread.ranAt) > this.scene.now.now - FRESH_MS && !this.hands.isDone(hand));
  }

  private landedAt({ id }: Pull): string | null {
    return this.hands.pullOf(id)?.landedAt ?? null;
  }

  /** The threads of a build, its own first, whether one of them is at work on it now, and what they ask. T3 forgets a subagent once it is done. */
  private agentsOf(id: string, own: Hand | null, mates: readonly Hand[] = []): { agents: WorkAgent[]; isRunning: boolean; asks: OpenAsk[] } {
    const on = this.busy.get(id) ?? [];
    const runs = (hand: Hand) => hand.thread.running && on.includes(hand);
    return {
      agents: [...new Set([...(own ? [own] : []), ...on, ...mates.filter((one) => !isSubagent(one))])].slice(0, AGENTS_MAX).map((hand) => ({
        ref: hand.ref, title: cut(hand.thread.title), link: `t3-thread://v2/${hand.ref.replace(':', '/')}`, machine: hand.machine, model: hand.thread.model, running: runs(hand), ranAt: hand.thread.ranAt,
      })),
      isRunning: on.some(runs), asks: on.flatMap(({ ref }) => this.asks.get(ref) ?? []),
    };
  }

  private ofThread(hand: Hand): WorkBuild {
    const id = threadBuild(hand.ref);
    const { agents, isRunning, asks } = this.agentsOf(id, hand);
    const task = this.taskOf([hand.thread.title, hand.thread.branch], hand, hand.place);
    const holds = [...this.asksIn(asks), ...this.taskIn(task?.task)];
    return {
      id, title: cut(hand.thread.title), stage: isRunning ? 'running' : asks.length ? 'held' : 'idle', holds, pull: null, checks: null, reviews: [], reviewers: [], agents,
      ...this.taskSaid(task), module: null, startedAt: hand.thread.createdAt, movedAt: latest([hand.thread.createdAt, ...agents.map(({ ranAt }) => ranAt)]), landedAt: null,
    };
  }

  private ofPull({ id, place, shown, tasks }: Pull): WorkBuild {
    const { hands, scene: { list, now: { me, people } } } = this;
    const now = hands.pullOf(id);
    const own = hands.ownerOf(id);
    const isOver = now?.state === 'landed';
    const { agents, isRunning, asks } = this.agentsOf(id, own, hands.matesOf(id));
    const call = (name: string) => (isMe(name, me) ? 'you' : people.call(name));
    const task = this.taskOf([now?.title ?? shown.title, now?.branch ?? null], own, place, [...tasks].flatMap((one) => list.work.tasks.get(one) ?? []));
    const reviews = (now?.reviews ?? []).map(({ name, url, ...review }) => ({ by: call(name), ...review, url: web(url) }));
    const author = now?.author ? call(now.author) : null;
    // What an agent of the person's has to repair waits on nobody in particular.
    const theirs = !own && author !== 'you' ? author : null;
    const asked = isOver ? [] : (now?.asked ?? []).map(({ name, at }) => ({ on: call(name), at })).sort((a, b) => Number(b.on === 'you') - Number(a.on === 'you'));
    const changes = reviews.find(({ said }) => said === 'changes');
    const repair = (kind: WorkHold['kind'], more: Partial<WorkHold> = {}): WorkHold => ({ kind, on: theirs, since: null, url: shown.url, card: null, ...more });
    const stops = isOver ? [] : [
      ...this.asksIn(asks), ...(now?.decision === 'changes' ? [repair('changes', { since: changes?.at ?? null, url: changes?.url ?? shown.url })] : []),
      ...(now?.conflict ? [repair('conflict')] : []), ...(now?.checks === 'failing' ? [repair('checks')] : []),
    ];
    // A draft is not up for a review yet, unless somebody was asked all the same.
    const wantsReview = now?.decision === 'wanted' && !now.draft;
    const waits: WorkHold[] = asked.length || isOver ? asked.map(({ on, at }) => ({ kind: 'review', on, since: at, url: shown.url, card: null })) : wantsReview ? [{ ...repair('review'), on: null }] : [];
    const isReady = now && !now.draft && ['approved', 'none'].includes(now.decision ?? '') && ['passing', 'none'].includes(now.checks ?? '');
    return {
      id, title: cut(now?.title ?? shown.title),
      stage: isOver ? 'landed' : isRunning ? 'running' : stops.length ? 'held' : waits.length ? 'review' : isReady ? 'ready' : 'idle',
      holds: isOver ? [] : [...stops, ...waits, ...this.taskIn(task?.task)],
      pull: { repository: shown.repository, number: shown.number, url: shown.url, draft: now?.draft ?? false, author },
      checks: now?.checks === 'none' ? null : now?.checks ?? null, reviews, reviewers: [...new Set(asked.map(({ on }) => on))], agents, ...this.taskSaid(task), module: null,
      startedAt: now?.openedAt ?? null, movedAt: latest([now?.movedAt ?? null, now?.landedAt ?? null, ...agents.map(({ ranAt }) => ranAt)]), landedAt: now?.landedAt ?? null,
    };
  }

  private asksIn(asks: readonly OpenAsk[]): WorkHold[] {
    return asks.map(({ card, since }) => ({ kind: 'ask', on: 'you', since, url: null, card }));
  }

  /** A task that waits for somebody holds up the build that it is about. */
  private taskIn(task: Task | undefined): WorkHold[] {
    if (!task || !isHeldUp(task)) return [];
    const { me, people } = this.scene.now;
    const [who] = task.issue.assigneeName?.split(', ') ?? [];
    return [{ kind: 'task', on: task.mine || (who && isMe(who, me)) ? 'you' : who ? people.call(who) : null, since: task.issue.updatedAt, url: web(task.issue.url), card: null }];
  }

  /**
   * The task that a build is about. What it says itself goes first, then what the tools say, since T3 links a task to a
   * thread and the thread can have five pull requests. Then what its thread says, and the thread above that one.
   */
  private taskOf(says: readonly (string | null)[], own: Hand | null, place: string | null, attached: readonly Task[] = []): { task: Task; by: 'tool' | 'name' } | null {
    const { work } = this.scene.list;
    const first = (texts: readonly (string | null)[]) => texts.flatMap((text) => (text ? work.namedIn(text, place).slice(0, 1) : []))[0];
    const linked = [...new Set((own?.thread.issues ?? []).flatMap(({ key }) => work.namedIn(key, place)))];
    const said = first(says);
    if (said) return { task: said, by: linked.includes(said) || attached.includes(said) ? 'tool' : 'name' };
    for (const by of [attached, linked]) if (by.length === 1) return { task: by[0], by: 'tool' };
    // The branch of a thread with several pull requests is that of one of them.
    const isNamed = says[1] !== null;
    const above = this.hands.get(own?.over ?? null);
    const named = first([own, above].flatMap((hand) => (hand ? [hand.thread.title, isNamed ? null : hand.thread.branch] : [])));
    return named ? { task: named, by: 'name' } : null;
  }

  private taskSaid(known: ReturnType<Builds['taskOf']>): Pick<WorkBuild, 'task' | 'taskId' | 'taskBy'> {
    return { task: known?.task.issue.issueKey ?? null, taskId: known?.task.issue.id ?? null, taskBy: known?.by ?? null };
  }
}
