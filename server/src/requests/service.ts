import { isHostAlert } from '@dusk/shared/alerts';
import { isAnsweredInWords, takesRequest } from '@dusk/shared/card-requests';
import { isHidden } from '../contexts/service.js';
import type { Store } from '../db.js';
import type { StartedThread } from '../t3-host/aggregator.js';
import { scoped } from '../t3-host/linked-cards.js';
import { linkedSource } from '../t3-host/linked-source.js';
import type { NewThread } from '../t3-host/new-thread.js';
import { startIds } from '../t3-host/reply-ids.js';
import type { MachineWork } from '../t3-host/work-list.js';
import type { CardRequestState, DashboardSnapshot, InboxCard, PlanChoice, RequestPlace, RuntimeConfig, T3Project, TrackerItem } from '../types.js';
import { projectFor } from './place.js';
import { RequestStore, type KeptRequest } from './store.js';
import { moreWords, requestWords } from './words.js';

/*
 * A card that no thread waits behind, such as due tasks, goes to an agent with the first words that a person types on it.
 * Its row keeps no thread, because it closes with its tasks and not with an ask. So the request is kept beside it, and
 * what a page gets joins the two.
 */

/** T3 can list a thread this long after it was asked for. Until then nobody says that it is gone. */
const LISTED_MS = 3 * 60_000;
/** News of a thread at work can come many times a second. */
const LOOK_EVERY_MS = 400;

/** The IDs of the tasks on a card. */
const idsOn = ({ metadata: { trackerItemIds: ids } }: InboxCard): string[] => (Array.isArray(ids) ? ids.map(String) : []);

export interface RequestDeps {
  store: Store;
  config: Pick<RuntimeConfig, 't3EnvironmentId'>;
  machines: {
    starters: () => readonly string[];
    startsIn: (environmentId: string, projectId: string) => { machine: string; project: T3Project } | null;
    startedThread: (environmentId: string, threadId: string) => StartedThread | null;
    workLists: () => readonly MachineWork[];
  };
  hiddenGroups: () => ReadonlySet<string>;
  /** The threads of the workstreams that one of these tasks is in, as `machine:thread`. */
  threadsFor: (taskKeys: ReadonlySet<string>) => readonly string[];
  /** The plan picked for tidying, by these machines, where a thread can start with it now. */
  plansFor: (environmentIds: readonly string[]) => Record<string, PlanChoice>;
  /** Whether the history of this computer's T3 is read here, which lists its threads by their own IDs. */
  readsHistory: () => boolean;
  /** Reads a tool again, by the name of its health check. */
  checkAgain: (checkId: string) => Promise<void>;
  /** A stored card as a page gets it. */
  asShown: (card: InboxCard) => InboxCard;
  /** Says that what the pages show has changed. */
  announce: () => void;
}

export class CardRequests {
  readonly kept: RequestStore;
  /** The last run of each agent and how it stood, by thread, to notice when one ends. */
  private readonly runs = new Map<string, string>();
  /** The threads that their machine listed since this server started. One that is missing later is gone at once. */
  private readonly listed = new Set<string>();
  private looking: NodeJS.Timeout | undefined;

  constructor(private readonly deps: RequestDeps) {
    this.kept = new RequestStore(deps.store);
  }

  /** The tasks on a card, in the order of the app: those that the person saw, or else all but those of a hidden group. */
  tasksOn(card: InboxCard, seen?: readonly string[]): TrackerItem[] {
    const hidden = this.deps.hiddenGroups();
    const shown = new Set(idsOn(card).filter((id) => (seen ? seen.includes(id) : !isHidden({ groupId: card.taskGroups?.[id] }, hidden))));
    return this.deps.store.listTrackerItems().filter(({ id }) => shown.has(id));
  }

  /**
   * Keeps what a press asks for, before anything goes out. Every further try of it sends the same, so T3 has one thread,
   * whatever becomes of the tasks meanwhile. `all` holds the files too that go with the words. Null when nothing starts in
   * that project.
   */
  begin(card: InboxCard, press: string, { words, all }: { words: string; all: string },
    { environmentId, projectId, plan }: { environmentId: string; projectId: string; plan?: NewThread['plan'] }, seen?: readonly string[]): KeptRequest | null {
    const place = this.deps.machines.startsIn(environmentId, projectId);
    if (!place) return null;
    const tasks = this.tasksOn(card, seen);
    const { threadId, messageId } = startIds(environmentId, projectId, press, words);
    const request: KeptRequest = {
      cardId: card.id, press, words, text: requestWords(all, card, tasks), environmentId, machine: place.machine, projectId, project: place.project.title,
      plan: plan ?? null, worktree: card.kind !== 'tracker_triage' && this.givesWorktree(environmentId, place.project), threadId, messageId,
      told: tasks.map(({ id }) => id), askedAt: new Date().toISOString(), startedAt: null,
    };
    this.kept.keep(request);
    return request;
  }

  /** Whether T3 gives a new thread there a worktree of its own. A folder without a repository has none to give. */
  private givesWorktree(environmentId: string, { id, worktree }: T3Project): boolean {
    const machine = worktree && this.deps.machines.workLists().find((one) => one.environmentId === environmentId);
    return Boolean(machine && machine.projects.find((project) => project.id === id)?.repository);
  }

  /** What the agent gets of later words, with the tasks when some have come to the card since. */
  more({ told }: KeptRequest, card: InboxCard, words: string, seen?: readonly string[]): string {
    const tasks = this.tasksOn(card, seen);
    return tasks.some(({ id }) => !told.includes(id)) ? moreWords(words, card, tasks) : words;
  }

  /** Notes that T3 has words for the agent of a card, which went out with these tasks. */
  heard(card: InboxCard, seen?: readonly string[]): void {
    const request = this.kept.of(card.id);
    if (request) this.kept.tell(card.id, [...new Set([...request.told, ...this.tasksOn(card, seen).map(({ id }) => id)])]);
  }

  /**
   * Whether T3 has the thread of a request. `gone`: its machine is there and does not list it, or is no longer in
   * Connections. `unknown`: nobody can say now.
   */
  whereabouts(request: KeptRequest, now = this.deps.machines.startedThread(request.environmentId, request.threadId)): 'there' | 'gone' | 'unknown' {
    if (!now) return 'gone';
    if (now.there) {
      this.listed.add(request.threadId);
      return 'there';
    }
    if (now.there === null) return 'unknown';
    return this.listed.has(request.threadId) || Date.now() - Date.parse(request.startedAt ?? request.askedAt) > LISTED_MS ? 'gone' : 'unknown';
  }

  /** What the thread of a request asks and words answer, the newest first. */
  asksOf(request: KeptRequest, cards = this.deps.store.listCards('open')): InboxCard[] {
    const here = request.environmentId === this.deps.config.t3EnvironmentId;
    return cards.filter((card) => {
      if (card.status !== 'open' || isHostAlert(card) || !isAnsweredInWords(card)) return false;
      const source = linkedSource(card);
      return source ? source.environmentId === request.environmentId && source.threadId === request.threadId : here && card.threadId === request.threadId;
    }).sort((a, b) => b.askCreatedAt.localeCompare(a.askCreatedAt));
  }

  /** What the thread of a card is called where the app keeps answers to it: T3's own ID on this computer, or else with the machine. */
  keyOf({ environmentId, threadId }: Pick<KeptRequest, 'environmentId' | 'threadId'>): string {
    return environmentId === this.deps.config.t3EnvironmentId ? threadId : scoped(environmentId, threadId);
  }

  /**
   * The state as a page gets it: each card with a request belongs to its thread and stands for what that asks, and each
   * other card that takes words says where they would start an agent.
   */
  show<T extends DashboardSnapshot>(base: T): T {
    const kept = this.kept.all();
    if (!base.cards.some((card) => kept.has(card.id) || (card.status === 'open' && takesRequest(card)))) return base;
    const state = { ...base, cardPlans: this.deps.plansFor(this.deps.machines.starters()) };
    const folded = new Set<string>();
    const place = this.places(state);
    const joined = state.cards.map((card) => {
      if (!takesRequest(card)) return card;
      const request = kept.get(card.id);
      const now = request && this.deps.machines.startedThread(request.environmentId, request.threadId);
      if (!request || !now || this.whereabouts(request, now) === 'gone') return card.status === 'open' ? { ...card, start: place(card) } : card;
      if (card.status !== 'open') return this.joined(card, request, now, undefined, state);
      const asks = this.asksOf(request, state.cards);
      for (const ask of asks) folded.add(ask.id);
      // The list leaves out an ask when its thread is in a hidden group or snoozed in T3. Here it stands all the same,
      // or this card would take no words and not say why.
      return this.joined(card, request, now, asks[0] ?? this.asksOf(request).map(this.deps.asShown)[0], state);
    });
    if (!folded.size) return { ...state, cards: joined };
    const cards = joined.filter(({ id }) => !folded.has(id));
    const open = cards.filter(({ status }) => status === 'open');
    const gone = joined.filter(({ id }) => folded.has(id));
    return {
      ...state, cards,
      counts: { ...state.counts, needsYou: open.length, urgent: open.filter(({ priority }) => priority === 'urgent').length, buried: open.filter(({ buriedTurns }) => buriedTurns > 0).length },
      contextVisibility: state.contextVisibility && {
        ...state.contextVisibility,
        contexts: state.contextVisibility.contexts.map((context) => ({
          ...context, activeItemCount: context.activeItemCount - gone.filter(({ groupId }) => groupId === context.contextId).length,
        })),
      },
    };
  }

  private joined(card: InboxCard, request: KeptRequest, now: StartedThread, ask: InboxCard | undefined, state: DashboardSnapshot): InboxCard {
    const { environmentId, threadId, words, askedAt, press, messageId, machine, project } = request;
    const isHere = environmentId === this.deps.config.t3EnvironmentId;
    const key = isHere && this.deps.readsHistory() ? threadId : scoped(environmentId, threadId);
    const listed = state.workstreams.find((one) => one.threadId === key || one.threadId === threadId);
    const failed = ask?.kind === 'failed_run' || (!ask && now.run === 'failed');
    const stands: CardRequestState = failed ? 'failed' : ask ? 'asks' : now.machine.stale ? 'away'
      : !now.there || now.run === 'none' ? 'starting' : now.run === 'works' ? 'working' : 'answered';
    const threadLink = `t3-thread://v2/${environmentId}/${threadId}`;
    return {
      ...card, ...now.machine, threadId: listed?.threadId ?? key, threadTitle: now.title ?? listed?.title ?? project, threadLink,
      metadata: { ...card.metadata, ...(!isHere && { environment: { ...now.machine, threadId, signIn: false } }) },
      request: { words, askedAt, press, messageId, machine: now.machine.environmentName || machine, project, state: stands, ...(ask && { ask }) },
    };
  }

  /** Where words on each card start an agent. What the machines say of their work is looked up once for all. */
  private places(state: DashboardSnapshot): (card: InboxCard) => RequestPlace | null {
    const { machines, threadsFor } = this.deps;
    const environmentId = machines.starters().find((id) => state.projects.some((project) => project.environmentId === id));
    if (!environmentId) return () => null;
    const projects = state.projects.filter((project) => project.environmentId === environmentId);
    const work = machines.workLists();
    return (card) => {
      const threads = card.kind === 'tracker_triage' ? threadsFor(new Set(this.tasksOn(card).map(({ issueKey }) => issueKey))) : [];
      return { environmentId, projectId: projectFor(card, threads, environmentId, projects, work) };
    };
  }

  /** To call on any news. It looks a moment later, once for all that came until then. */
  noticed(): void {
    if (this.looking || !this.kept.all().size) return;
    this.looking = setTimeout(() => {
      this.looking = undefined;
      this.look();
    }, LOOK_EVERY_MS).unref();
  }

  stop(): void {
    clearTimeout(this.looking);
  }

  /**
   * Notes which agents started, and reads the tools of a card again once a run is over, as the agent changed what they
   * say. A request that is under way goes to the next day's card with its tasks.
   */
  look(): void {
    const { store, machines, checkAgain, announce } = this.deps;
    const toRead = new Set<string>();
    let hasMoved = false;
    for (const request of [...this.kept.all().values()]) {
      const now = machines.startedThread(request.environmentId, request.threadId);
      if (!now || this.whereabouts(request, now) !== 'there') continue;
      if (!request.startedAt) this.kept.started(request.cardId, new Date().toISOString());
      const [before, stands] = [this.runs.get(request.threadId), `${now.run} ${now.runId}`];
      this.runs.set(request.threadId, stands);
      const card = store.getCardById(request.cardId);
      if (!card) continue;
      // After a restart every run looks new. One that is over says nothing about a card that closed since.
      const isOver = before?.startsWith('works') || ((now.run === 'over' || now.run === 'failed') && (card.status === 'open' || card.status === 'snoozed'));
      if (stands !== before && isOver) for (const id of this.toolsOf(card)) toRead.add(id);
      const underWay = now.run === 'works' || this.asksOf(request).length > 0;
      if (card.kind !== 'tracker_triage' || card.status !== 'done' || !underWay) continue;
      const next = store.listCards('open').find((one) => one.kind === 'tracker_triage' && one.sourceRef === card.sourceRef && !this.kept.of(one.id) &&
        idsOn(one).some((id) => request.told.includes(id)));
      if (!next) continue;
      this.kept.move(card.id, next.id);
      hasMoved = true;
    }
    for (const id of toRead) void checkAgain(id).catch((err) => console.warn('[requests] Could not read a tool again:', err));
    if (hasMoved) announce();
  }

  /** The tools that say what became of a card, by their health checks. */
  private toolsOf(card: InboxCard): string[] {
    if (card.kind !== 'tracker_triage') return typeof card.metadata.linkedConnectorId === 'string' ? [`linked:${card.metadata.linkedConnectorId}`] : [];
    const ids = idsOn(card);
    return [...new Set(this.deps.store.listTrackerItems().filter(({ id }) => ids.includes(id)).map(({ source }) => `linked:${source}`))];
  }
}
