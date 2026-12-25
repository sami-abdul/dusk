import { isHostAlert } from '@dusk/shared/alerts';
import { isAnsweredInWords, takesRequest } from '@dusk/shared/card-requests';
import { priorityOf } from '@dusk/shared/sorting';
import { isHidden } from '../contexts/service.js';
import type { Store } from '../db.js';
import { personToday } from '../person-time.js';
import { extractDecisionProgress } from '../services/decisions.js';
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

/** Whether a question went away together with the card that it stood in. It stands there still, and comes back with it. */
const wentWith = (ask: InboxCard, card: InboxCard): boolean =>
  ask.status === card.status && ask.snoozedUntil === card.snoozedUntil && ask.resolvedAt === card.resolvedAt;

/** Whether the person has moved all that a question still asks to a later day. It stands under that day by itself until then. */
function waitsForItsDay(ask: InboxCard): boolean {
  const { items } = extractDecisionProgress(ask);
  const open = ask.items.filter((_, index) => !items[index]);
  return open.length > 0 && open.every(({ needed }) => needed?.saidBy === 'person' && needed.day > personToday());
}

/** The agent of a card, with what its machine says of its thread now. */
interface Agent { request: KeptRequest; now: StartedThread }

/** Why nothing goes out. With `needsEdit` the same words would be refused again. */
export interface Refused { refused: string; needsEdit?: true }

const HIDDEN = 'This card is in a hidden group now. Show that group first.';
const NO_PROJECT = 'That project is no longer there. Edit your words and pick another one.';
/** Words about tasks that are gone are no order for those that came later. */
export const TASKS_CHANGED = 'The tasks on this card changed meanwhile. Look at them, then edit your words and send them again.';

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
  /** Whether the picked plan reads what a person types on a card before an agent gets it. */
  readsWords: () => boolean;
  /** Reads a tool again. */
  readAgain: (connectorId: string) => Promise<void>;
  /** A stored card as a page gets it. */
  asShown: (card: InboxCard) => InboxCard;
}

export class CardRequests {
  readonly kept: RequestStore;
  private looking: NodeJS.Timeout | undefined;

  constructor(private readonly deps: RequestDeps) {
    this.kept = new RequestStore(deps.store);
  }

  /** The tasks on a card without those of a hidden group, in the order of the app. With `seen`, only those that the person saw. */
  tasksOn(card: InboxCard, seen?: readonly string[]): TrackerItem[] {
    const hidden = this.deps.hiddenGroups();
    if (isHidden(card, hidden)) return [];
    const shown = new Set(idsOn(card).filter((id) => !seen || seen.includes(id)));
    return this.deps.store.listTrackerItems().filter((item) => shown.has(item.id) && !isHidden(item, hidden));
  }

  /** Whether nothing is left on a card of tasks of what the person saw there. */
  areGone(card: InboxCard, seen?: readonly string[]): boolean {
    return card.kind === 'tracker_triage' && this.tasksOn(card, seen).length === 0;
  }

  /**
   * Keeps what a press asks for, before anything goes out. Every further try of it sends the same, so T3 has one thread,
   * whatever becomes of the tasks meanwhile. `all` holds the files too that go with the words. `appDoes`: a part of them is
   * about the card itself, and the app does that. Or it says why nothing starts: words about tasks that are gone are no
   * order for those that came later, and no agent works out of sight.
   */
  begin(card: InboxCard, press: string, { words, all, appDoes }: { words: string; all: string; appDoes?: boolean },
    { environmentId, projectId, plan }: { environmentId: string; projectId: string; plan?: NewThread['plan'] }, seen?: readonly string[]): KeptRequest | Refused {
    const hidden = this.deps.hiddenGroups();
    if (isHidden(card, hidden)) return { refused: HIDDEN };
    const place = this.deps.machines.startsIn(environmentId, projectId);
    if (!place || isHidden(place.project, hidden)) return { refused: NO_PROJECT, needsEdit: true };
    if (this.areGone(card, seen)) return { refused: TASKS_CHANGED, needsEdit: true };
    const tasks = this.tasksOn(card, seen);
    const { threadId, messageId } = startIds(environmentId, projectId, press, words);
    const request: KeptRequest = {
      cardIds: [card.id], press, words, text: requestWords(all, card, tasks, undefined, appDoes), environmentId, machine: place.machine, projectId, project: place.project.title,
      plan: plan ?? null, worktree: card.kind !== 'tracker_triage' && this.givesWorktree(environmentId, place.project), threadId, messageId,
      told: tasks.map(({ id }) => id), askedAt: new Date().toISOString(), startedAt: null, run: null, runId: null, runAt: null,
    };
    this.kept.keep(request);
    return request;
  }

  /**
   * Why a further try of a press starts nothing, or null: the person has hidden the card, its project or one of its tasks
   * since. T3 may have the words by now. Then the try only finds that out, and no agent starts with it.
   */
  outOfSight(card: InboxCard, request: KeptRequest): Refused | null {
    if (this.whereabouts(request, this.lookUp(request)) === 'there') return null;
    const hidden = this.deps.hiddenGroups();
    const place = this.deps.machines.startsIn(request.environmentId, request.projectId);
    if (isHidden(card, hidden)) return { refused: HIDDEN };
    if (place && isHidden(place.project, hidden)) return { refused: NO_PROJECT, needsEdit: true };
    const tasks = new Map(this.deps.store.listTrackerItems().map((item) => [item.id, item]));
    return request.told.some((id) => isHidden(tasks.get(id) ?? {}, hidden)) ? { refused: TASKS_CHANGED, needsEdit: true } : null;
  }

  /** Whether T3 gives a new thread there a worktree of its own. A folder without a repository has none to give. */
  private givesWorktree(environmentId: string, { id, worktree }: T3Project): boolean {
    const machine = worktree && this.deps.machines.workLists().find((one) => one.environmentId === environmentId);
    return Boolean(machine && machine.projects.find((project) => project.id === id)?.repository);
  }

  /** What the agent gets of later words, with the tasks when some have come to the card since, and what the app does itself. */
  more({ told }: KeptRequest, card: InboxCard, { words, appDoes }: { words: string; appDoes?: boolean }, seen?: readonly string[]): string {
    const tasks = this.tasksOn(card, seen);
    const news = tasks.some(({ id }) => !told.includes(id)) ? tasks : [];
    return news.length || appDoes ? moreWords(words, card, news, appDoes) : words;
  }

  /** Notes that the agent in a thread, as `keyOf` names it, got words with these tasks of a card. */
  heard(threadKey: string, card: InboxCard, seen?: readonly string[]): void {
    const request = this.kept.all().find((one) => this.keyOf(one) === threadKey);
    if (request) this.kept.tell(request, [...new Set([...request.told, ...this.tasksOn(card, seen).map(({ id }) => id)])]);
  }

  /** What the machine of a request says of its thread now. Null when that machine is no longer in Connections. */
  private lookUp({ environmentId, threadId }: KeptRequest): StartedThread | null {
    return this.deps.machines.startedThread(environmentId, threadId);
  }

  /**
   * Whether T3 has the thread of a request, with an agent in it. `gone`: its machine is there and does not list it, or is
   * no longer in Connections. `unknown`: nobody can say now. A thread without a run counts as not listed until T3 has said
   * that it took the words, because it can make a thread and fail on its first message.
   */
  private whereabouts(request: KeptRequest, now: StartedThread | null): 'there' | 'gone' | 'unknown' {
    if (!now) return 'gone';
    if (now.there === null) return 'unknown';
    if (now.there && (now.run !== 'none' || request.startedAt)) return 'there';
    return request.runId || Date.now() - Date.parse(request.startedAt ?? request.askedAt) > LISTED_MS ? 'gone' : 'unknown';
  }

  /**
   * The agents of cards, as they stand at one moment. A card's own is the last one that began there or went along with
   * tasks of it, as long as T3 has the thread. A card of due tasks without one belongs to an agent that is under way with
   * any of them, wherever that began, so nobody finds it free and starts a second one on the same task.
   */
  private agents(cards = () => this.deps.store.listCards('open')): (card: InboxCard) => Agent | null {
    const there = this.kept.all().flatMap((request) => {
      const now = this.lookUp(request);
      return now && this.whereabouts(request, now) !== 'gone' ? [{ request, now }] : [];
    });
    let underWay: Agent[] | null = null;
    return (card) => {
      const own = there.find(({ request }) => request.cardIds.includes(card.id));
      if (own || !there.length || card.kind !== 'tracker_triage' || card.status !== 'open') return own ?? null;
      underWay ??= there.filter((agent) => this.isUnderWay(agent, cards()));
      const tasks = underWay.length ? this.tasksOn(card) : [];
      const its = ({ request }: Agent) => tasks.filter(({ id }) => request.told.includes(id)).length;
      return underWay.filter(its).sort((a, b) => its(b) - its(a))[0] ?? null;
    };
  }

  /** The agent that words on a card go to. Null when they start one. */
  agentOf(card: InboxCard): KeptRequest | null {
    return this.agents()(card)?.request ?? null;
  }

  /** The last agent of a card, also when T3 has it no more. */
  lastOf(card: InboxCard): KeptRequest | null {
    return this.kept.all().find(({ cardIds }) => cardIds.includes(card.id)) ?? null;
  }

  /** Whether nobody knows yet that T3 has the words of a request. */
  isUnclear(request: KeptRequest): boolean {
    return !request.startedAt && this.whereabouts(request, this.lookUp(request)) === 'unknown' && !request.runId;
  }

  /**
   * Whether an agent has more to do. It has until somebody saw it finish, so also while it starts, while its machine is
   * away, and after words that went out since its last run, because those make another one.
   */
  private isUnderWay({ request, now }: Agent, cards: readonly InboxCard[]): boolean {
    const { environmentId, threadId, runAt } = request;
    const { run, runId } = now.there ? now : request;
    if (run !== 'over' && run !== 'failed') return true;
    const isToldMore = runId === request.runId && runAt !== null && this.deps.store.repliedSince([threadId, scoped(environmentId, threadId)], runAt);
    return isToldMore || this.asksOf(request, cards).length > 0;
  }

  /** What the thread of a request asks on these cards and words answer, the newest first. */
  asksOf(request: Pick<KeptRequest, 'environmentId' | 'threadId'>, cards: readonly InboxCard[] = this.deps.store.listCards('open')): InboxCard[] {
    const here = request.environmentId === this.deps.config.t3EnvironmentId;
    return cards.filter((card) => {
      if (isHostAlert(card) || !isAnsweredInWords(card)) return false;
      const source = linkedSource(card);
      return source ? source.environmentId === request.environmentId && source.threadId === request.threadId : here && card.threadId === request.threadId;
    }).sort((a, b) => b.askCreatedAt.localeCompare(a.askCreatedAt));
  }

  /** What stands in the card of a request, and words there answer: the newest that its thread asks now and not on a later day. */
  askIn(request: KeptRequest, cards?: readonly InboxCard[]): InboxCard | undefined {
    return this.asksOf(request, cards).find((ask) => !waitsForItsDay(ask));
  }

  /** These cards without each that stands in another one of them, as what its agent asks. */
  asSeen(cards: readonly InboxCard[]): InboxCard[] {
    const inside = new Set(cards.map((card) => {
      const request = takesRequest(card) ? this.lastOf(card) : null;
      return request && this.askIn(request, cards);
    }));
    return cards.filter((card) => !inside.has(card));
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
    if (!base.cards.some(takesRequest)) return base;
    const state = { ...base, cardPlans: this.deps.plansFor(this.deps.machines.starters()), ...(this.deps.readsWords() && { readsCardWords: true as const }) };
    const stored = this.kept.all().length ? this.deps.store.listCards('open') : [];
    const agentOf = this.agents(() => stored);
    const folded = new Set<string>();
    const place = this.places(state);
    const joined = state.cards.map((card) => {
      if (!takesRequest(card)) return card;
      const agent = agentOf(card);
      if (!agent) return card.status === 'open' ? { ...card, start: place(card) } : card;
      const { request, now } = agent;
      // An older ask keeps the card of its own, or nobody would find it before the newest is answered. The list leaves out
      // an ask when its thread is in a hidden group or snoozed in T3. Here it stands all the same, or this card would take
      // no words and not say why.
      const newest = card.status === 'open' ? this.askIn(request, stored) : this.asksOf(request, state.cards).find((ask) => wentWith(ask, card));
      if (newest) folded.add(newest.id);
      return this.joined(card, request, now, newest && (state.cards.find(({ id }) => id === newest.id) ?? this.deps.asShown(newest)), state);
    });
    const gone = joined.filter(({ id }) => folded.has(id));
    if (!gone.length) return { ...state, cards: joined };
    const cards = joined.filter(({ id }) => !folded.has(id));
    const open = cards.filter(({ status }) => status === 'open');
    return {
      ...state, cards,
      counts: { ...state.counts, needsYou: open.length, urgent: open.filter((card) => priorityOf(card) === 'urgent').length, buried: open.filter(({ buriedTurns }) => buriedTurns > 0).length },
      contextVisibility: state.contextVisibility && {
        ...state.contextVisibility,
        contexts: state.contextVisibility.contexts.map((context) => ({
          ...context, activeItemCount: context.activeItemCount - gone.filter(({ groupId, status }) => status === 'open' && groupId === context.contextId).length,
        })),
      },
    };
  }

  private joined(card: InboxCard, request: KeptRequest, now: StartedThread, ask: InboxCard | undefined, state: DashboardSnapshot): InboxCard {
    const { environmentId, threadId, words, askedAt, press, messageId, machine, project } = request;
    const isHere = environmentId === this.deps.config.t3EnvironmentId;
    const key = isHere && this.deps.readsHistory() ? threadId : scoped(environmentId, threadId);
    const listed = state.workstreams.find((one) => one.threadId === key || (isHere && one.threadId === threadId));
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

  /** Where an agent starts for work that these threads did before, or for a card. Null while no machine starts threads. */
  placeFor(state: DashboardSnapshot, threads: readonly string[], card?: InboxCard): RequestPlace | null {
    if (card) return this.places(state)(card);
    return this.places(state)({ threadLink: null }, threads);
  }

  /** Where words on each card start an agent. What the machines say of their work is looked up once for all. */
  private places(state: DashboardSnapshot): (card: InboxCard | { threadLink: null }, of?: readonly string[]) => RequestPlace | null {
    const { machines, threadsFor } = this.deps;
    const environmentId = machines.starters().find((id) => state.projects.some((project) => project.environmentId === id));
    if (!environmentId) return () => null;
    const projects = state.projects.filter((project) => project.environmentId === environmentId);
    const work = machines.workLists();
    return (card, of = []) => {
      const threads = 'kind' in card && card.kind === 'tracker_triage' ? threadsFor(new Set(this.tasksOn(card).map(({ issueKey }) => issueKey))) : of;
      return { environmentId, projectId: projectFor(card, threads, environmentId, projects, work) };
    };
  }

  /** To call on any news. It looks a moment later, once for all that came until then. */
  noticed(): void {
    if (this.looking || !this.kept.all().length) return;
    this.looking = setTimeout(() => {
      this.looking = undefined;
      this.look();
    }, LOOK_EVERY_MS).unref();
  }

  stop(): void {
    clearTimeout(this.looking);
  }

  /**
   * Notes how the last run of each agent stands, and reads the tools of its open cards again when one ends, as the agent
   * changed what they say. A request goes with the last of its cards.
   */
  look(): void {
    const { store, readAgain } = this.deps;
    const toRead = new Set<string>();
    for (const request of this.kept.all()) {
      const cards = request.cardIds.flatMap((id) => store.getCardById(id) ?? []);
      if (!cards.length) {
        this.kept.drop(request);
        continue;
      }
      const now = this.lookUp(request);
      if (!now?.there || now.run === 'none' || (now.run === request.run && now.runId === request.runId)) continue;
      this.kept.stands(request, now);
      if (now.run === 'works') continue;
      for (const id of cards.filter(({ status }) => status === 'open').flatMap((card) => this.toolsOf(card))) toRead.add(id);
    }
    this.follow();
    for (const id of toRead) void readAgain(id).catch((err) => console.warn('[requests] Could not read a tool again:', err));
  }

  /**
   * An open card of due tasks that belongs to the agent of another card, such as that of yesterday, is one of its own from
   * then on, so it still shows what the agent said once that is through. To call in the step that brings those cards in
   * line, before anybody hears of it.
   */
  follow(): void {
    const agentOf = this.agents();
    for (const card of this.deps.store.listCards('open')) {
      const request = card.kind === 'tracker_triage' && agentOf(card)?.request;
      if (request && !request.cardIds.includes(card.id)) this.kept.join(request, card.id);
    }
  }

  /** The tools that say what became of a card. */
  private toolsOf(card: InboxCard): string[] {
    if (card.kind !== 'tracker_triage') return typeof card.metadata.linkedConnectorId === 'string' ? [card.metadata.linkedConnectorId] : [];
    const ids = idsOn(card);
    return this.deps.store.listTrackerItems().filter(({ id }) => ids.includes(id)).map(({ source }) => source);
  }
}
