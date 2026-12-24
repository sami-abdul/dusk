import { BRAND } from '@dusk/shared/brand';
import type { WorkstreamsFinding } from '../../types.js';
import { layOver } from './last.js';
import type { Sight } from './look.js';
import { sortByPlan, type Ask, type WhyNot } from './plan.js';
import type { Slices } from './slices.js';
import type { FoundStore, StoredPlanning } from './store.js';

/*
 * Decides when the picked plan is asked to sort the work, and lays its last answer over every later look. A question
 * takes a while and some of the plan's room. So no look waits for one, and none goes out by itself when nothing is new.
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
  /** Why no plan may get the names of the work now. Null when one may. */
  refusal: () => WhyNot | null;
  /** Whether it may be asked without a press of the person's. */
  byItself: () => boolean;
  /** The one way to ask it. `onAsk` hears the plan's name as soon as a question goes out. */
  asking: (onAsk: (plan: string) => void) => Ask;
}

export interface PlanningDependencies {
  saved: FoundStore;
  /** Without one the rules sort alone, and nobody speaks of a plan. */
  sorter?: Sorter;
  /** The groups that the person hides now. */
  hidden: () => ReadonlySet<string>;
  /** A question went out, or got no answer. */
  changed: () => void;
  /** An answer is there, and waits for a look to lay it over the list. */
  answered: () => void;
  warn?: (err: unknown) => void;
}

/** What a look came to. */
export interface Looked {
  /** The person asked for it, so the plan is asked too, whatever it said before. */
  asked: boolean;
  /** When all of the work has arrived, or was waited for long enough. */
  readyAt: number;
  /** How many threads and projects in the list no plan has placed, and how many rows it has. */
  unsorted: number;
  rows: number;
}

const NEVER: StoredPlanning = { version: 1, last: null, plan: null, failure: null, askedAt: 0, fails: 0 };
const NOT_YET: WhyNot = { reason: 'no_answer', note: 'Your plan has not sorted your work yet.' };
const BROKEN: WhyNot = { reason: 'no_answer', note: `Something went wrong while ${BRAND.name} sorted your work.` };
const nothing = () => undefined;
const none: ReadonlySet<string> = new Set();

export class Planning {
  private stored: StoredPlanning;
  private readonly ask?: Ask;
  /** The last look as the rules sorted it, and what it came to. */
  private sight: Sight | null = null;
  private looked: Looked = { asked: false, readyAt: 0, unsorted: 0, rows: 0 };
  private unplaced = none;
  /** There is nothing to ask about. */
  private isIdle = false;
  /** The person waits for an answer. */
  private isWanted = false;
  /** Stops the question that is out or about to go out. */
  private run: AbortController | null = null;
  /** The groups that were hidden when it was made. */
  private about = none;
  /** The plan that it went to, until its answer is in the list. */
  private asked: string | null = null;
  /** Nobody is asked again before that, unless the person wants it. */
  private restsUntil = 0;
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: PlanningDependencies) {
    this.stored = deps.saved.planning() ?? NEVER;
    this.ask = deps.sorter?.asking((plan) => this.heard(plan));
  }

  /** Who sorted the list, and how far a question is. It holds as long as no look is under way that the person waits for. */
  get finding(): Omit<WorkstreamsFinding, 'missing' | 'foundAt'> {
    const { last, plan, failure } = this.stored;
    const { sorter } = this.deps;
    const now = { by: last ? 'plan' : 'rules', plan, reason: null, note: null } as const;
    if (this.asked !== null) return { ...now, state: 'asking', plan: this.asked };
    // Why the last question got no answer stands until another one goes out.
    if (this.run && !failure && (this.isWanted || !last)) return { ...now, state: 'reading' };
    // What a plan sorted stands, also when no plan can answer now. Only who asked hears why.
    if (!sorter || (last && !this.isWanted)) return { ...now, state: 'done' };
    const why = sorter.refusal() ?? (this.isIdle ? null : failure ?? (last ? null : NOT_YET));
    if (!why) return { ...now, state: 'done', by: last ? 'plan' : null };
    return { ...now, state: last ? 'failed' : 'done', ...why };
  }

  /** The threads and places that came since the last answer and that no plan has placed. Empty when none may. */
  get fresh(): ReadonlySet<string> {
    return this.unplaced.size && !this.deps.sorter?.refusal() ? this.unplaced : none;
  }

  /** Whether the last answer has this group, and so its name. */
  hasGroup(key: string): boolean {
    return this.stored.last?.groups.some((group) => group.key === key) ?? false;
  }

  /** Lays the last answer over what the rules made of a look. */
  *laying(sight: Sight): Slices<Sight> {
    const { facts, work, sorted } = sight;
    const { last } = this.stored;
    this.sight = sight;
    try {
      const laid = last && (yield* layOver(facts, work, { sorted, settled: nothing, hidden: facts.hidden }, last));
      this.unplaced = laid?.fresh ?? none;
      // One that came meanwhile waits for the next look.
      if (!this.run && last === this.stored.last) this.asked = null;
      return laid ? { ...sight, sorted: laid.sorted } : sight;
    } catch (err) {
      this.deps.warn?.(err);
      // No later look could go on with it either, so it counts as no answer.
      this.unplaced = none;
      this.keep({ last: null, plan: null, failure: BROKEN, askedAt: Date.now(), fails: this.stored.fails + 1 });
      if (!this.run) this.asked = null;
      return sight;
    }
  }

  /** To call at the end of each look. Nobody has to wait for what it starts. */
  consider(looked: Looked): void {
    const { facts: { hidden }, sorted: { groups, workstreams } } = this.sight!;
    this.looked = looked;
    this.isIdle = workstreams.every(({ group }) => hidden.has(group)) && groups.every(({ key, threads }) => hidden.has(key) || !threads.length);
    this.isWanted = !this.isIdle && (looked.asked || (this.isWanted && !this.deps.sorter?.refusal()));
    this.next(looked.asked);
  }

  /** Stops the question that is out or about to go out. Nobody waits for its answer any more, so it does not count, and the next one may go out at once. */
  drop(): void {
    clearTimeout(this.timer);
    const { run } = this;
    if (!run) return;
    this.run = null;
    run.abort();
    this.keep({ askedAt: 0, fails: Math.max(0, this.stored.fails - Number(this.asked !== null)) });
    this.asked = null;
  }

  /** Asks the plan, or comes back when it may be asked. */
  private next(isPressed = false): void {
    clearTimeout(this.timer);
    const { deps: { sorter, warn }, stored: { last, askedAt, fails }, looked: { readyAt, unsorted, rows } } = this;
    // An answer that is not in the list yet can have placed all that is new there.
    if (!sorter || this.isIdle || this.run || this.asked !== null || sorter.refusal()) return;
    const now = Date.now();
    if (isPressed) this.stored = { ...this.stored, failure: null };
    else {
      if (!sorter.byItself() || !(this.isWanted || !last || unsorted)) return;
      const pause = fails ? Math.min(RETRY_MS * 2 ** (fails - 1), LONGEST_MS) : unsorted >= Math.max(MUCH, rows / 5) ? SOON_MS : PAUSE_MS;
      // The clock can have been wrong.
      const at = Math.max((askedAt > now ? 0 : askedAt) + pause, this.restsUntil, readyAt);
      if (now < at) {
        this.timer = setTimeout(() => this.next(), at - now).unref();
        return;
      }
    }
    this.begin(this.sight!).catch((err: unknown) => warn?.(err));
  }

  private async begin({ facts, work, sorted }: Sight): Promise<void> {
    const run = new AbortController();
    [this.run, this.about] = [run, facts.hidden];
    const { last } = this.stored;
    const got = await sortByPlan(facts, work, sorted, { last, settled: nothing, hidden: facts.hidden, ask: this.ask!, signal: run.signal }).catch((err: unknown) => {
      this.deps.warn?.(err);
      return { plan: null, why: BROKEN, last };
    });
    // Another one took its place, or the server stops.
    if (this.run !== run) return;
    this.run = null;
    if (got.plan !== null) {
      this.isWanted = false;
      this.keep({ last: got.last, plan: got.plan, failure: null, fails: 0 });
      return this.deps.answered();
    }
    this.asked = null;
    this.restsUntil = Date.now() + RETRY_MS;
    if (got.why) this.keep({ failure: got.why });
    else this.isWanted = false;
    this.next();
    this.deps.changed();
  }

  /** A question counts as one without an answer as soon as it goes out, so that a server that fails on it does not send it again and again. */
  private heard(plan: string): void {
    // Nothing goes out of a group that the person hid while the question was made. The look that follows on that makes another one.
    const hidden = this.deps.hidden();
    if (hidden.size !== this.about.size || [...hidden].some((key) => !this.about.has(key))) return this.drop();
    if (this.asked === null) this.keep({ askedAt: Date.now(), fails: this.stored.fails + 1 });
    this.asked = plan;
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
