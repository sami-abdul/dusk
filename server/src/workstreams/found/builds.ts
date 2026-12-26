import { createHash } from 'node:crypto';
import { NO_BUILDS, threadBuild, WORK_BUILD_STAGES } from '@dusk/shared/types';
import type { KnownPull, PullPerson, PullSource } from '../../pulls/types.js';
import { lineOf, webUrl } from '../../pulls/words.js';
import type { MachineWork } from '../../t3-host/work-list.js';
import type { WorkAgent, WorkBuild, WorkBuildChange, WorkBuildCounts, WorkBuildsAnswer, WorkHold, WorkReview } from '../../types.js';
import { DAY, isMe, mayHold, newPull, repositoryId, shownFrom, type Pull, type Task } from './facts.js';
import { Hands, handsOf, isSubagent, type Hand } from './hands.js';
import { endsOf } from './lay.js';
import type { FoundList, Listed } from './look.js';
import type { BuildMatches, BuildNames } from './build-matches.js';
import { modulesOf, moveKey } from './modules.js';
import { progressOf, type Projects } from './progress.js';
import type { Share } from './shares.js';
import { teamName } from '../github.js';
import { cut, isHeldUp, reviewersOf, type Now, type OpenAsk } from './standing.js';

/*
 * The builds of each workstream as they stand at this moment: what the last look found, with what the machines, GitHub
 * and the Inbox say since. A look sorts all of the work and takes a while. This only asks who is at work on what, so a
 * run that begins or ends and a merge are on the page at once.
 */

/** What landed in this time stands under a workstream at once, but not more than so many. */
const LANDED_MS = 30 * DAY;
const LANDED_MAX = 40;
/** A thread without a pull request is a build for so long after it last worked. */
const FRESH_MS = DAY;
const AGENTS_MAX = 12;

/** All that the builds are made of. */
export interface Scene {
  list: FoundList;
  projects?: Projects;
  matches?: BuildMatches;
  moves?: ReadonlyMap<string, WorkBuildChange>;
  history?: Map<string, string>;
  remember?: (id: string, row: string) => void;
  /** The machines as they are now. */
  machines: readonly MachineWork[];
  pulls: PullSource;
  asks: readonly OpenAsk[];
  now: Now;
}

/** What is in a workstream now. */
export interface RowNow {
  /** As the look found it, with the pull requests that are open by now. */
  share: Share;
  /** How many of its threads are at work. */
  running: number;
  /** The open ones, in the order to show them. */
  open: readonly WorkBuild[];
  /** What landed, the newest first. */
  landed: readonly Pull[];
  stages: WorkBuildCounts;
  progress: ReturnType<typeof progressOf>;
}

const timeOf = (at: string | null | undefined) => (at ? Date.parse(at) || 0 : 0);
const latest = (all: readonly (string | null | undefined)[]) => all.reduce<string | null>((a, b) => (timeOf(b) > timeOf(a) ? b! : a), null);
const titleOf = (text: string) => lineOf(cut(text)) ?? '';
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
  private readonly past = new Map<string, Pull[]>();
  private readonly rows = new Map<Listed, RowNow>();

  constructor(private readonly scene: Scene) {
    const { list: { work, facts }, machines, pulls, asks } = scene;
    const read = wasRead(scene.list);
    // What the settings file keeps out of Dusk stands nowhere, and what a clock starts is nobody's work.
    const hands = handsOf(machines).filter(({ ref, thread }) => work.threads.has(ref) || (!read.has(ref) && !facts.leftOut(thread.title)));
    const past: Pull[] = [];
    if (scene.history?.size && pulls.last) {
      const endOf = endsOf(scene.list.kept);
      const where = new Map(scene.list.kept.map((one) => [one.id, endOf(one).id]));
      for (const [id, row] of scene.history) {
        if (work.pulls.has(id) || work.over.has(id)) continue;
        const at = where.get(row);
        if (!at) continue;
        const saved = pulls.last(id);
        if (!saved || !URL.canParse(saved.url) || saved.state !== 'merged' || !webUrl(saved.url)) continue;
        const { url, repository, number, title } = saved;
        const place = repositoryId(`${new URL(url).host}/${repository}`);
        const pull = newPull({ repository, number, title: title ?? `#${number}`, url, reviewers: [], pills: [] }, place);
        past.push(pull);
        push(this.past, at, pull);
      }
    }
    this.hands = new Hands(hands, [...work.pulls.values(), ...work.over.values(), ...past], (ids) => pulls.known(ids));
    for (const ask of asks) push(this.asks, ask.ref, ask);
    for (const hand of hands) {
      const at = work.threads.has(hand.ref) ? null : this.foundWith(hand);
      if (at) push(this.cameHands, at, hand);
      if (this.isAtWork(hand)) push(this.busy, this.hands.nowOf(hand) ?? threadBuild(this.hands.headOf(hand).ref), hand);
    }
    for (const [id, [link]] of this.hands.links) {
      if (work.pulls.has(id) || work.over.has(id)) continue;
      const owner = this.hands.ownerOf(id);
      const [at, place] = [owner && this.foundWith(owner), work.places.get(repositoryId(link.repository.key))];
      if (at && place) push(this.camePulls, at, newPull(shownFrom(link, place.name), place.id));
    }
  }

  /** What is in one now. Null until the first look after a start. */
  of(row: Listed): RowNow | null {
    if (!row.share) return null;
    const known = this.rows.get(row) ?? this.make(row, row.share);
    this.rows.set(row, known);
    return known;
  }

  requested(id: string) {
    return this.hands.knownOf(id)?.asked;
  }

  parts(row: Listed, builds: WorkBuild[]) {
    const tasks = this.scene.projects?.get(row.one) ?? row.share?.tasks ?? [];
    const parts = modulesOf(row, this.scene.projects?.get(row.one), this.scene.moves ?? new Map(), builds);
    // Apply guesses only after all progress and holds have been calculated.
    const matches = builds.length && this.scene.matches?.forPanel(row.one.id, row.one.group);
    if (matches) for (const build of parts.builds) {
      const match = matches(build);
      if (!match) continue;
      if ('task' in match) {
        const task = tasks.find(({ issue }) => issue.id === match.task);
        if (!task) continue;
        build.task = task.issue.issueKey;
        build.taskId = task.issue.id;
        build.module = parts.byTask.get(build.taskId) ?? null;
      } else {
        if (!parts.modules.some(({ id }) => id === match.module)) continue;
        build.module = match.module;
      }
      build.taskBy = 'plan';
    }
    return parts;
  }

  /** Read names already held locally. Never fetch the history of a merged pull just for the plan. */
  names(row: Listed, allowed: (place: string) => boolean): BuildNames | null {
    const { list, projects, now } = this.scene;
    const { group } = row.one;
    const here = (place: string) => {
      const setting = list.work.places.get(place)?.setting;
      const home = list.homes.get(place);
      return allowed(place) && (!setting || (list.ids.get(setting) ?? setting) === group)
        && (!home || home === list.rest || home === group);
    };
    const tasks = (projects?.get(row.one) ?? row.share?.tasks ?? []).filter(({ place, issue, open }) =>
      here(place) && (open || (issue.stateGroup === 'completed' && timeOf(issue.doneAt) >= now.now - LANDED_MS)));
    if (!tasks.length) return null;
    const { modules, byTask } = modulesOf(row, projects?.get(row.one), new Map(), []);
    const ids = new Set(tasks.map(({ issue }) => byTask.get(issue.id)));
    const live = this.of(row);
    if (!live) return null;
    const pulls = [...live.share.pulls, ...live.landed];
    const builds = pulls.flatMap((pull) => {
      if (!here(pull.place)) return [];
      const build = this.moved(row, this.ofPull(group, pull));
      if (build.taskBy) return [];
      const agent = list.work.threads.get(build.agents[0]?.ref);
      const thread = agent && !agent.group && agent.place && here(agent.place) && row.share?.threads.includes(agent) ? agent.title : '';
      return [{ id: build.id, title: build.title, thread, open: build.stage !== 'landed' }];
    });
    return {
      modules: modules.filter(({ id }) => ids.has(id)),
      tasks: tasks.map(({ issue }) => ({ id: issue.id, title: issue.title, module: byTask.get(issue.id) ?? null })),
      builds,
    };
  }

  /** A choice replaces the inferred task and its hold before progress is counted. */
  private moved(row: Listed, build: WorkBuild): WorkBuild {
    const move = this.scene.moves?.get(moveKey(row.one.id, build.id));
    if (!move || 'asFound' in move) return build;
    const tasks = this.scene.projects?.get(row.one) ?? row.share?.tasks;
    const task = 'task' in move && move.task ? tasks?.find(({ issue }) => issue.id === move.task) : undefined;
    return {
      ...build, taskBy: 'person', taskId: task?.issue.id ?? null, task: task?.issue.issueKey ?? null,
      holds: [...build.holds.filter(({ kind }) => kind !== 'task'), ...this.taskIn(task)],
    };
  }

  /** The open builds of one and those that landed lately, or the ones that landed before a day. */
  page(row: Listed, before: string | null = null): WorkBuildsAnswer {
    const { open = [], landed = [] } = this.of(row) ?? {};
    const landedAt = ({ id }: Pull) => timeOf(this.hands.knownOf(id)?.mergedAt);
    const since = before === null ? this.scene.now.now - LANDED_MS : 0;
    const [date, after] = before?.split('|', 2) ?? [];
    const rest = before === null ? landed : landed.filter((pull) => landedAt(pull) < timeOf(date)
      || (after && landedAt(pull) === timeOf(date) && pull.id.localeCompare(after) > 0));
    const near = rest.filter((pull) => landedAt(pull) >= since);
    const page = near.slice(0, LANDED_MAX);
    const last = page.at(-1);
    // Only a tie at the page boundary needs a second sort key.
    const tie = last && rest.length > page.length && landedAt(last) === landedAt(rest[page.length]);
    const cursor = new Date(last ? landedAt(last) : since).toISOString() + (tie ? `|${last.id}` : '');
    const known = this.scene.pulls.known(page.map(({ id }) => id), { inFull: true });
    const left = rest.length - page.length;
    // A source can disappear and leave the same number of earlier merges.
    const key = left && before === null ? createHash('sha256').update(JSON.stringify(rest.slice(page.length).map(({ id }) => [id, this.scene.moves?.get(moveKey(row.one.id, id))]))).digest('hex') : undefined;
    return {
      builds: [...(before === null ? open : []), ...page.map((pull) => this.moved(row, this.ofPull(row.one.group, pull, known.get(pull.id))))],
      older: left ? { landed: left, before: cursor, key } : null,
    };
  }

  private make(row: Listed, share: Share): RowNow {
    const { list: { work }, now: { now } } = this.scene;
    const { hands } = this;
    const pulls = new Map([...share.pulls, ...share.over, ...this.past.get(row.one.id) ?? []].map((pull) => [pull.id, pull]));
    const open: WorkBuild[] = [];
    let running = 0;
    for (const { ref } of share.threads) {
      for (const pull of this.camePulls.get(ref) ?? []) if (mayHold(work, row.one.group, pull.place)) pulls.set(pull.id, pull);
      for (const hand of [hands.get(ref), ...this.cameHands.get(ref) ?? []]) {
        if (!hand) continue;
        if (hand.thread.running) running++;
        if (this.busy.has(threadBuild(hand.ref)) && !hands.leads(hand)) open.push(this.moved(row, this.ofThread(row.one.group, hand)));
      }
    }
    // Its address is what opens it.
    const unique = new Map<string, Pull>();
    for (const pull of pulls.values()) {
      if (!webUrl(pull.shown.url)) continue;
      const id = hands.knownOf(pull.id)?.movedTo ?? pull.id;
      if (!unique.has(id) || id === pull.id) unique.set(id, pull);
    }
    const states = Map.groupBy([...unique.values()], ({ id }) =>
      !hands.knownOf(id) && work.over.has(id) && !work.pulls.has(id) ? 'closed' : hands.stateOf(id));
    const { open: there = [], merged = [] } = Object.fromEntries(states);
    for (const pull of there) open.push(this.moved(row, this.ofPull(row.one.group, pull)));
    open.sort((a, b) => WORK_BUILD_STAGES.indexOf(a.stage) - WORK_BUILD_STAGES.indexOf(b.stage) || timeOf(b.movedAt) - timeOf(a.movedAt) || a.id.localeCompare(b.id));
    const times = new Map(merged.map((pull) => [pull, timeOf(hands.knownOf(pull.id)?.mergedAt)]));
    const landed = [...merged].sort((a, b) => times.get(b)! - times.get(a)! || a.id.localeCompare(b.id));
    for (const { id } of landed) {
      if (!this.scene.history || this.scene.history.has(id)) continue;
      this.scene.remember?.(id, row.one.id);
      this.scene.history.set(id, row.one.id);
    }
    const stages = { ...NO_BUILDS, landed: landed.filter((pull) => times.get(pull)! >= now - LANDED_MS).length };
    for (const { stage } of open) stages[stage]++;
    const progress = progressOf(this.scene.projects?.get(row.one), open);
    return { share: { ...share, pulls: there }, running, open, landed, stages, progress };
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

  /** The threads of a build, its own first, whether one of them is at work on it now, and what they ask. T3 forgets a subagent once it is done. */
  private agentsOf(id: string, own: Hand | null, mates: readonly Hand[] = []): { agents: WorkAgent[]; isRunning: boolean; asks: OpenAsk[] } {
    const on = this.busy.get(id) ?? [];
    const runs = (hand: Hand) => hand.thread.running && on.includes(hand);
    return {
      agents: [...new Set([...(own ? [own] : []), ...on, ...mates.filter((one) => !isSubagent(one))])].slice(0, AGENTS_MAX).map((hand) => ({
        ref: hand.ref, title: titleOf(hand.thread.title), link: `t3-thread://v2/${hand.ref.replace(':', '/')}`, machine: hand.machine, model: hand.thread.model ?? null,
        running: runs(hand), ranAt: hand.thread.ranAt,
      })),
      isRunning: on.some(runs), asks: on.flatMap(({ ref }) => this.asks.get(ref) ?? []),
    };
  }

  private ofThread(group: string, hand: Hand): WorkBuild {
    const id = threadBuild(hand.ref);
    const { agents, isRunning, asks } = this.agentsOf(id, hand);
    const task = this.taskOf(group, [hand.thread.title, hand.thread.branch], hand, hand.place);
    return {
      id, title: titleOf(hand.thread.title), stage: isRunning ? 'running' : asks.length ? 'held' : 'idle', holds: [...this.asksIn(asks), ...this.taskIn(task?.task)], pull: null, checks: null,
      reviews: [], reviewers: [], agents, ...taskSaid(task), module: null,
      startedAt: hand.thread.createdAt, movedAt: latest([hand.thread.createdAt, ...agents.map(({ ranAt }) => ranAt)]), landedAt: null,
    };
  }

  private ofPull(group: string, { id, place, shown, tasks, linkedTasks, review }: Pull, known = this.hands.knownOf(id)): WorkBuild {
    const { hands, scene: { list: { work } } } = this;
    const own = hands.ownerOf(id);
    const { agents, isRunning, asks } = this.agentsOf(id, own, hands.matesOf(id));
    const task = this.taskOf(group, [known?.title ?? shown.title, hands.branchOf(id)], own, place, [...linkedTasks ?? tasks].flatMap((one) => work.tasks.get(one) ?? []), Boolean(linkedTasks));
    const author = known?.author ? this.call(known.author) : null;
    const more = {
      ...(known?.decision === 'approved' || (!known?.decision && shown.pills.some(({ kind }) => kind === 'approved')) ? { approved: true } : {}),
      id, title: titleOf(known?.title ?? shown.title), pull: { repository: shown.repository, number: shown.number, url: shown.url, draft: known?.draft ?? false, author },
      checks: !known || known.checks === 'none' ? null : known.checks, reviews: this.reviewsOf(known, shown.url), agents, ...taskSaid(task), module: null, startedAt: known?.openedAt ?? null,
      movedAt: latest([known?.movedAt, known?.mergedAt, ...agents.map(({ ranAt }) => ranAt)]), landedAt: known?.mergedAt ?? null,
    };
    if (known?.state === 'merged') return { ...more, stage: 'landed', holds: [], reviewers: [] };
    // What an agent of the person's has to repair waits on nobody in particular.
    const on = !own && author !== 'you' ? author : null;
    const change = known?.reviews?.find(({ said }) => said === 'changes');
    const stops: WorkHold[] = [
      ...this.asksIn(asks),
      ...(known?.decision === 'changes' ? [{ kind: 'changes' as const, on, since: change?.at ?? null, url: webUrl(change?.url) ?? shown.url, card: null }] : []),
      ...(known?.conflict ? [{ kind: 'conflict' as const, on, since: null, url: shown.url, card: null }] : []),
      ...(known?.checks === 'failing' ? [{ kind: 'checks' as const, on, since: null, url: shown.url, card: null }] : []),
    ];
    // The board already names reviewers while the detailed GitHub read is pending. An empty reply supersedes it.
    const asked = known?.asked
      ? known.asked.map(({ since, ...who }) => ({ on: this.call(who), since })).sort((a, b) => Number(b.on === 'you') - Number(a.on === 'you'))
      : [...new Set([...(review ? ['you'] : []), ...reviewersOf(shown, this.scene.now.me).map((name) => this.scene.now.people.call(name))])].map((on) => ({ on, since: null }));
    // A draft is not up for a review yet, unless somebody was asked all the same.
    const waits = asked.length || known?.decision !== 'required' || known.draft ? asked : [{ on: null, since: known.readyAt }];
    const isReady = known && !known.draft && (known.decision === 'approved' || known.decision === 'none') && (known.checks === 'passing' || known.checks === 'none');
    return {
      ...more, stage: isRunning ? 'running' : stops.length ? 'held' : waits.length ? 'review' : isReady ? 'ready' : 'idle',
      holds: [...stops, ...waits.map((one): WorkHold => ({ kind: 'review', ...one, url: shown.url, card: null })), ...this.taskIn(task?.task)], reviewers: [...new Set(asked.map((one) => one.on))],
    };
  }

  /** `you`, or somebody as the person speaks of them. */
  private call({ login, name, kind }: PullPerson): string {
    if (kind === 'team') return teamName(name);
    const { me, people } = this.scene.now;
    return [login, name].some((one) => one && isMe(one, me)) ? 'you' : people.call(name ?? login ?? 'a team');
  }

  private reviewsOf(known: KnownPull | undefined, url: string): WorkReview[] {
    const { reviews, rounds } = known ?? {};
    return [
      ...(reviews ?? []).map(({ said, at, url: its, ...who }) => ({ by: this.call(who), agent: who.kind === 'agent', said, at, url: webUrl(its), rounds: null })),
      ...(rounds ? [{ by: 'An agent', agent: true, said: 'rounds' as const, at: null, url, rounds }] : []),
    ];
  }

  private asksIn(asks: readonly OpenAsk[]): WorkHold[] {
    return asks.map(({ card, since }) => ({ kind: 'ask', on: 'you', since: since ?? null, url: null, card }));
  }

  /** A task that waits for somebody holds up the build that it is about. */
  private taskIn(task: Task | undefined): WorkHold[] {
    if (!task || !isHeldUp(task)) return [];
    const [who] = task.issue.assigneeName?.split(', ') ?? [];
    return [{ kind: 'task', on: task.mine ? 'you' : who ? this.call({ login: null, name: who, kind: 'person' }) : null, since: task.issue.updatedAt, url: webUrl(task.issue.url), card: null }];
  }

  /**
   * The task that a build is about. A unique tracker link identifies this pull. A key on the pull comes
   * before evidence from its thread because one thread can have several pull requests.
   */
  private taskOf(group: string, says: readonly [title: string, branch: string | null], own: Hand | null, place: string | null, attached: readonly Task[] = [], hasLink = false): FoundOf | null {
    const { work } = this.scene.list;
    // A unique key or a tool link is evidence of a match, never permission to cross an isolated group.
    const allowed = (task: Task) => mayHold(work, group, task.place) && mayHold(work, work.places.get(place ?? '')?.setting, task.place);
    const first = (texts: readonly (string | null)[]) => texts.flatMap((text) => (text ? work.namedIn(text, place).filter(allowed).slice(0, 1) : []))[0];
    const linked = [...new Set((own?.thread.issues ?? []).flatMap(({ key }) => work.namedIn(key, place).filter(allowed)))];
    const direct = attached.filter(allowed);
    if (hasLink && direct.length === 1) return { task: direct[0], by: 'tool' };
    const said = first(says);
    if (said) return { task: said, by: linked.includes(said) ? 'tool' : 'name' };
    if (direct.length === 1) return { task: direct[0], by: 'tool' };
    if (linked.length === 1) return { task: linked[0], by: 'tool' };
    // The branch of a thread with several pull requests is that of one of them.
    const [, isNamed] = says;
    const named = first([own, this.hands.get(own?.over ?? null)].flatMap((hand) => (hand ? [hand.thread.title, isNamed ? null : hand.thread.branch] : [])));
    return named ? { task: named, by: 'name' } : null;
  }
}

interface FoundOf { task: Task; by: 'tool' | 'name' }
const taskSaid = (found: FoundOf | null): Pick<WorkBuild, 'task' | 'taskId' | 'taskBy'> => ({ task: found?.task.issue.issueKey ?? null, taskId: found?.task.issue.id ?? null, taskBy: found?.by ?? null });
