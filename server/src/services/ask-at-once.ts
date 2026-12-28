import type { z } from 'zod';
import type { Store } from '../db.js';
import type { RuntimeConfig } from '../types.js';
import { INTERRUPTED, runStructuredLlm } from './automation-llm.js';
import type { AutomationService } from './automation.js';

/** One question to the picked plan that does not wait for the next tidying. */
export interface AtOnceAsk<T> {
  /** Names the question. While one goes on, another one with its key gets the same answer. */
  key: string;
  /**
   * Where the text belongs. It goes out only while a plan may read that context and its group. Null for a text of several,
   * whose asker looks at each of them and at `stillWanted`.
   */
  workspace: string | null;
  groupId?: string | null;
  prompt: string;
  schema: Record<string, unknown>;
  validator: z.ZodType<T, z.ZodTypeDef, unknown>;
  /** The person waits for it. It goes before the others, and has room of its own. */
  first?: boolean;
  /** One step of a look, which has a line and a stop of its own. */
  ofLook?: boolean;
  /** Easy enough for the picked model at its level `low`, which answers sooner. */
  quick?: boolean;
  /** A background check must not open or clear plan alerts. */
  quiet?: boolean;
  signal?: AbortSignal;
  /** Asked right before the send. False once nobody needs the answer any more. */
  stillWanted?: () => boolean;
}

/**
 * `no-plan`: none is picked, or tidying is off. `no-room`: none of the plans can serve, or there were enough questions for
 * now. `stopped`: nobody needs it any more, or the person changed something. `failed`: the plan gave no answer.
 * `unusable`: it gave one that broke its rules, and would most likely do so again.
 */
export type NotAsked = { none: 'no-plan' | 'no-room' | 'stopped' | 'failed' | 'unusable'; why: string; sent?: true };
/** `by` is the name of the plan that answered, as the person knows it from T3. */
export type AtOnceAnswer<T> = { data: T; by: string } | NotAsked;
export type AskAtOnce = <T>(ask: AtOnceAsk<T>) => Promise<AtOnceAnswer<T>>;

/**
 * How many questions go on at a time, and how many of them may be ones that nobody waits for: readings and steps of a look. Together these
 * leave room for one that the person waits for.
 */
const AT_A_TIME = { all: 4, others: 2, looks: 2, unasked: 3 };
/** How many go out in an hour and in a day. The person's own words are few, so theirs is only a stop for a loop. */
const AT_MOST = { first: { hour: 120, day: 600 }, others: { hour: 60, day: 400 } };
const COUNT_KEY = 'plan_asked_at_once';
const HOUR_MS = 3_600_000;

const NOT_WANTED: NotAsked = { none: 'stopped', why: 'Nobody needs this answer any more.' };
const ENOUGH: NotAsked = { none: 'no-room', why: 'The plan was asked often enough for now.' };

type Kind = 'first' | 'others' | 'looks';
type Counts = Record<string, Partial<Record<'first' | 'others', number>>>;

/**
 * Asks the plan of tidying one small question at once, with the same consent, the same choice among the plans and the same
 * check right before the text goes out. The only way to ask outside of a run of tidying, so order and limits hold for all.
 */
export class PlanAtOnce {
  private readonly going = new Map<string, Promise<AtOnceAnswer<unknown>>>();
  private readonly waiting: { kind: Kind; start: () => void }[] = [];
  private readonly running = { first: 0, others: 0, looks: 0 };

  constructor(private readonly deps: {
    config: RuntimeConfig;
    store: Pick<Store, 'getMeta' | 'setMeta'>;
    automation: Pick<AutomationService, 'planAtOnce'>;
    /** Tests put a stand-in here. */
    run?: typeof runStructuredLlm;
    now?: () => number;
  }) {}

  readonly ask: AskAtOnce = <T>(ask: AtOnceAsk<T>): Promise<AtOnceAnswer<T>> => {
    const same = this.going.get(ask.key);
    if (same) return same as Promise<AtOnceAnswer<T>>;
    const answer = this.inTurn(ask).finally(() => this.going.delete(ask.key));
    this.going.set(ask.key, answer);
    return answer;
  };

  private async inTurn<T>(ask: AtOnceAsk<T>): Promise<AtOnceAnswer<T>> {
    const kind: Kind = ask.first ? 'first' : ask.ofLook ? 'looks' : 'others';
    await this.turn(kind);
    try {
      return await this.put(ask, kind);
    } catch {
      return { none: 'failed', why: 'The question could not be asked.' };
    } finally {
      this.running[kind] -= 1;
      this.next();
    }
  }

  private turn(kind: Kind): Promise<void> {
    return new Promise((resolve) => {
      this.waiting.push({ kind, start: resolve });
      this.next();
    });
  }

  /** Starts what has room now: first what the person waits for. */
  private next() {
    for (const kind of ['first', 'others', 'looks'] as const) {
      for (;;) {
        const { first, others, looks } = this.running;
        const at = this.waiting.findIndex((one) => one.kind === kind);
        if (at < 0 || first + others + looks >= AT_A_TIME.all) break;
        if (kind !== 'first' && (this.running[kind] >= AT_A_TIME[kind] || others + looks >= AT_A_TIME.unasked)) break;
        this.running[kind] += 1;
        this.waiting.splice(at, 1)[0].start();
      }
    }
  }

  private async put<T>({ workspace, groupId, prompt, schema, validator, quick, quiet, signal, stillWanted }: AtOnceAsk<T>, kind: Kind): Promise<AtOnceAnswer<T>> {
    const unwanted = () => signal?.aborted === true || stillWanted?.() === false;
    if (unwanted()) return NOT_WANTED;
    if (kind !== 'looks' && this.isEnough(kind)) return ENOUGH;
    const chosen = await this.deps.automation.planAtOnce(workspace === null ? null : { workspace, groupId }, signal, quick, quiet);
    if ('none' in chosen) return chosen;
    if (unwanted()) return NOT_WANTED;
    const allow = () => chosen.allow() ?? (unwanted() ? NOT_WANTED.why : null);
    const run = this.deps.run ?? runStructuredLlm;
    const result = await run(this.deps.config, chosen.plan, prompt, schema, validator, chosen.signal, allow);
    if (kind !== 'looks' && (result.ok || result.sent)) this.count(kind);
    if (result.ok) return { data: result.data, by: chosen.name };
    const none = result.refused || chosen.signal.aborted || result.error === INTERRUPTED ? 'stopped' : result.unusable ? 'unusable' : 'failed';
    return { none, why: result.error, ...(result.sent && { sent: true }) };
  }

  // ---- How many went out, by the hour. A restart keeps it. ----

  private hour = () => Math.floor((this.deps.now ?? Date.now)() / HOUR_MS);

  private counts(): Counts {
    try {
      const stored = JSON.parse(this.deps.store.getMeta(COUNT_KEY) ?? '{}') as Counts | null;
      const from = this.hour() - 24;
      return Object.fromEntries(Object.entries(stored ?? {}).filter(([hour]) => Number(hour) > from));
    } catch {
      return {};
    }
  }

  private isEnough(kind: 'first' | 'others'): boolean {
    const counts = this.counts();
    const inDay = Object.values(counts).reduce((sum, hour) => sum + (hour[kind] ?? 0), 0);
    return (counts[this.hour()]?.[kind] ?? 0) >= AT_MOST[kind].hour || inDay >= AT_MOST[kind].day;
  }

  private count(kind: 'first' | 'others') {
    const counts = this.counts();
    const now = (counts[this.hour()] ??= {});
    now[kind] = (now[kind] ?? 0) + 1;
    this.deps.store.setMeta(COUNT_KEY, JSON.stringify(counts));
  }
}
