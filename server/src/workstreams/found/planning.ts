import { BRAND } from '@dusk/shared/brand';
import type { WorkstreamsFinding } from '../../types.js';
import { layOver } from './last.js';
import type { Sight } from './look.js';
import { sortByPlan, type Ask, type PlanAsked, type WhyNot } from './plan.js';
import type { Sorted } from './rules.js';
import { asSaid, type Known, type Said } from './said.js';
import { atOnce } from './slices.js';
import type { FoundStore, StoredPlanning } from './store.js';

/*
 * Decides when the picked plan is asked to sort the work, and lays its last answer over every later look. A question
 * takes a while and some of the plan's room. So no look waits for one, and none goes out by itself when nothing is new.
 * Both the question and the answer are about the list as the person has it, with all that they changed.
 */

/** The least time between two questions that nobody asked for. */
const PAUSE_MS = 3_600_000;
/** The same when much is new, as after a tool was connected: at least so many threads and projects, and a fifth of the list. */
const SOON_MS = 60_000;
const MUCH = 5;
/** The pause after a question without an answer. It is twice as long after each further one. */
const RETRY_MS = 900_000;
const LONGEST_MS = 86_400_000;

/** The plan that the person picked, as far as somebody has to know it who decides when to ask it. */
export interface Sorter {
  /** The ID of the plan that may get the names of the work now. Null when none may. */
  picked: () => string | null;
  /** Whether that is the plan that had this ID before. T3 can have named its profile since. */
  isPicked: (id: string | null) => boolean;
  /** Why none may. Null when one may. */
  refusal: () => WhyNot | null;
  /** Whether it may be asked without a press of the person's. */
  byItself: () => boolean;
  /**
   * The one way to ask it. `onAsk` hears the plan's name as soon as a question goes out. `isCurrent` says right before
   * each time whether the question may still go out as it was made.
   */
  asking: (on: { onAsk: (plan: string) => void; isCurrent: () => boolean }) => Ask;
}

export interface PlanningDependencies {
  saved: FoundStore;
  /** Without one the rules sort alone, and nobody speaks of a plan. */
  sorter?: Sorter;
  /** The groups that the person hides now. */
  hidden: () => ReadonlySet<string>;
  /** What is kept of the workstreams and the groups now, with all that the person said of them. */
  known: () => Known;
  /** A question went out, or got no answer. */
  changed: () => void;
  /** An answer is there, and waits for a look to lay it over the list. */
  answered: () => void;
  warn?: (err: unknown) => void;
}

/** What a look came to. */
export interface Looked {
  /** The person asked for it. */
  asked: boolean;
  /** When all of the work has arrived, or was waited for long enough. */
  readyAt: number;
  /** How many threads and projects in the list no plan has placed, and how many rows it has. */
  unsorted: number;
  rows: number;
}

const NEVER: StoredPlanning = { version: 1, last: null, plan: null, planId: null, failure: null, isDue: false, isWanted: false, askedAt: 0, fails: 0 };
const NOT_YET: WhyNot = { reason: 'no_answer', note: 'Your plan has not sorted your work yet.' };
const BROKEN: WhyNot = { reason: 'no_answer', note: `Something went wrong while ${BRAND.name} sorted your work.` };
const none: ReadonlySet<string> = new Set();
const areSame = (some: ReadonlySet<string>, others: ReadonlySet<string>) => some.size === others.size && [...some].every((one) => others.has(one));

/** The list as the person has it, with the groups by the names that were found, and beside those what the person calls them. */
const forPlan = ({ sorted, settled, core, called }: Said): Pick<PlanAsked, 'settled' | 'core' | 'called'> & { sorted: Sorted } => ({
  sorted: { ...sorted, groups: sorted.groups.map((group) => ({ ...group, name: called.get(group.key)?.found ?? group.name })) },
  settled, core, called: new Map([...called].map(([key, { name }]) => [key, name])),
});

export class Planning {
  private stored: StoredPlanning;
  private readonly ask?: Ask;
  /** The last look as the rules sorted it, and what it came to. */
  private sight: Sight | null = null;
  private looked: Looked = { asked: false, readyAt: 0, unsorted: 0, rows: 0 };
  /** There is nothing to ask about. */
  private isIdle = false;
  /** Stops the question that is out or about to go out. */
  private run: AbortController | null = null;
  /** The groups that were hidden when it was made. */
  private hiddenThen = none;
  /** The plan that it went to, until its answer is in the list. */
  private asked: { plan: string; id: string | null } | null = null;
  /** Nobody is asked again before that, unless the person wants it. */
  private restsUntil = 0;
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: PlanningDependencies) {
    this.stored = { ...NEVER, ...deps.saved.planning() };
    this.ask = deps.sorter?.asking({ onAsk: (plan) => this.heard(plan), isCurrent: () => areSame(this.hiddenThen, deps.hidden()) });
  }

  /** Who sorted the list, and how far a question is. It holds as long as no look is under way that the person waits for. */
  get finding(): Omit<WorkstreamsFinding, 'missing' | 'foundAt'> {
    const { last, plan, failure, isWanted } = this.stored;
    const { sorter } = this.deps;
    const now = { by: last ? 'plan' : 'rules', plan, reason: null, note: null } as const;
    if (this.asked) return { ...now, state: 'asking', plan: this.asked.plan };
    // What a plan sorted stands, also when no plan can answer now. Only who asked hears why.
    if (!sorter || (last && !isWanted)) return { ...now, state: 'done' };
    const refusal = sorter.refusal();
    // Why the last question got no answer stands until another one goes out.
    if (!refusal && !failure && (this.run || (this.isNext && !this.isIdle))) return { ...now, state: 'reading' };
    const why = refusal ?? (this.isIdle ? null : failure ?? (last ? null : NOT_YET));
    if (!why) return { ...now, state: 'done', by: last ? 'plan' : null };
    return { ...now, state: last ? 'failed' : 'done', ...why };
  }

  /** Whether what no plan has placed waits for one. It does not when none may sort. */
  get counts(): boolean {
    return !this.deps.sorter?.refusal();
  }

  /** What the last answer calls a group, when it has that one. */
  nameOf(key: string): string | undefined {
    return this.stored.last?.groups.find((group) => group.key === key)?.name;
  }

  /** Lays the last answer over what the rules made of a look. `fresh` are the threads and places that no plan has placed since they came. */
  lay(sight: Sight, known: Known): { sight: Sight; fresh: ReadonlySet<string> } {
    const { facts, work } = sight;
    const { last } = this.stored;
    if (!last) return { sight, fresh: none };
    const said = asSaid(sight, known);
    try {
      const { sorted, fresh } = atOnce(layOver(facts, work, { ...forPlan(said), hidden: facts.hidden }, last));
      // From now on the answer is in the list.
      if (!this.run) this.asked = null;
      return { sight: { ...sight, sorted: said.whole(sorted) }, fresh: new Set([...fresh].filter(([, group]) => !facts.hidden.has(group)).map(([key]) => key)) };
    } catch (err) {
      this.deps.warn?.(err);
      // No later look could go on with it either.
      this.keep({ last: null, plan: null, failure: BROKEN });
      if (!this.run) this.asked = null;
      return { sight, fresh: none };
    }
  }

  /** To call at the end of each look, with what the rules made of it. Nobody has to wait for what it starts. */
  consider(sight: Sight, looked: Looked): void {
    const { facts: { hidden }, sorted: { groups, workstreams } } = sight;
    [this.sight, this.looked] = [sight, looked];
    this.isIdle = workstreams.every(({ group }) => hidden.has(group)) && groups.every(({ key, threads }) => hidden.has(key) || !threads.length);
    const { stored: { isDue, isWanted, failure } } = this;
    const isRefused = Boolean(this.deps.sorter?.refusal());
    // Who presses reads why none may. A press from before waits, and so does one that got no answer: T3 can be away for a moment.
    if (isRefused && looked.asked && isDue) this.keep({ isDue: false });
    if (isWanted && (this.isIdle || (isRefused && !looked.asked && !isDue && !failure))) this.keep({ isWanted: false });
    this.next();
  }

  /** The person wants a plan to sort the work now. To call before the look for that. A question that is out makes way. */
  press(): void {
    this.drop();
    // Nothing is asked about the list from before that look.
    this.sight = null;
    this.want();
  }

  /**
   * Another plan may sort than before, or another model of it, or none any more. To pick another plan is as good as a
   * press, and so is any pick for who waits for an answer. The plan that sorted the list gets no question only because
   * it may sort again.
   */
  switched(): void {
    const { deps: { sorter }, stored: { planId, isWanted } } = this;
    // The question that is out went to this very plan, only with the model from before.
    if (this.run && this.asked && sorter?.isPicked(this.asked.id)) return;
    this.drop();
    // How it went before says nothing of this one.
    this.restsUntil = 0;
    if (sorter?.picked() && (isWanted || !sorter.isPicked(planId))) this.want();
    else this.keep({ isDue: false, isWanted: false, failure: null, fails: 0 });
    this.next();
    this.deps.changed();
  }

  /**
   * Stops the question that is out or about to go out. Nobody waits for its answer any more, so it does not count, and
   * the next one may go out at once.
   */
  drop(): void {
    clearTimeout(this.timer);
    const { run } = this;
    if (!run) return;
    this.run = null;
    run.abort();
    this.keep({ askedAt: 0, fails: Math.max(0, this.stored.fails - Number(this.asked !== null)) });
    this.asked = null;
  }

  private want(): void {
    this.keep({ isDue: true, isWanted: true, failure: null, fails: 0 });
  }

  /** The person wants a question that goes out as soon as it can. One that the server broke down with waits like any other. */
  private get isNext(): boolean {
    return this.stored.isDue && !this.stored.fails;
  }

  /** Asks the plan, or comes back when it may be asked. */
  private next(): void {
    clearTimeout(this.timer);
    const { deps: { sorter, warn, hidden }, sight, stored: { last, planId, failure, isDue, isWanted, askedAt, fails }, looked: { readyAt, unsorted, rows } } = this;
    // An answer that is not in the list yet can have placed all that is new there.
    if (!sorter || !sight || this.isIdle || this.run || this.asked) return;
    if (sorter.refusal()) {
      // Who waits did not take that back, so T3 is away, and nobody says when it is there again.
      if (isWanted) this.timer = setTimeout(() => this.next(), SOON_MS).unref();
      return;
    }
    // The person hid or showed a group since. The look that follows on that comes here again.
    if (!areSame(sight.facts.hidden, hidden())) return;
    // Without the answer that made them, nobody knows what was in the groups that the person hid. So only a press asks then.
    const isLost = !last && planId !== null;
    if (!isDue && (isLost || !sorter.byItself() || !(isWanted || !last || unsorted))) return;
    const now = Date.now();
    // One that could not go out took no room, so only the rest after it counts.
    const pause = fails ? Math.min(RETRY_MS * 2 ** (fails - 1), LONGEST_MS) : failure || unsorted >= Math.max(MUCH, rows / 5) ? SOON_MS : PAUSE_MS;
    // The clock can have been wrong.
    const at = this.isNext ? readyAt : Math.max((askedAt > now ? 0 : askedAt) + pause, this.restsUntil, readyAt);
    if (now < at) this.timer = setTimeout(() => this.next(), at - now).unref();
    else this.begin(sight).catch((err: unknown) => warn?.(err));
  }

  private async begin(sight: Sight): Promise<void> {
    const { facts, work } = sight;
    const run = new AbortController();
    [this.run, this.hiddenThen] = [run, facts.hidden];
    const { last } = this.stored;
    const ask = async () => {
      const { sorted, ...theirs } = forPlan(asSaid(sight, this.deps.known()));
      return sortByPlan(facts, work, sorted, { ...theirs, last, hidden: facts.hidden, ask: this.ask!, signal: run.signal });
    };
    const got = await ask().catch((err: unknown) => {
      this.deps.warn?.(err);
      return { plan: null, why: BROKEN, last };
    });
    // Another one took its place, or the server stops.
    if (this.run !== run) return;
    if (got.plan === null && (this.deps.sorter!.refusal() || !areSame(facts.hidden, this.deps.hidden()))) {
      // It could not go out as it was made, or not a second time, or T3 is away for a moment. Another one follows.
      this.drop();
      this.next();
      return this.deps.changed();
    }
    this.run = null;
    if (got.plan !== null) {
      this.keep({ last: got.last, plan: got.plan, planId: this.asked?.id ?? null, failure: null, isDue: false, isWanted: false, fails: 0 });
      return this.deps.answered();
    }
    this.asked = null;
    this.restsUntil = Date.now() + RETRY_MS;
    this.keep({ isDue: false, ...(got.why ? { failure: got.why } : { isWanted: false }) });
    this.next();
    this.deps.changed();
  }

  /** A question counts as one without an answer as soon as it goes out, so that a server that fails on it does not send it again and again. */
  private heard(plan: string): void {
    if (!this.asked) this.keep({ askedAt: Date.now(), fails: this.stored.fails + 1 });
    this.asked = { plan, id: this.deps.sorter!.picked() };
    this.deps.changed();
  }

  private keep(more: Partial<StoredPlanning>): void {
    this.stored = { ...this.stored, ...more };
    try {
      this.deps.saved.keepPlanning(this.stored);
    } catch (err) {
      // The list goes on without a restart.
      this.deps.warn?.(err);
    }
  }
}
