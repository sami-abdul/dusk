import { changesBetween, keepUnchanged, stateName } from '@dusk/shared/state-changes';
import type { DashboardSnapshot } from './types.js';

/** A page that was away this long gets the whole state again. */
const REMEMBER_MS = 4 * 60 * 60_000;
/** At most this many states are remembered. They share every row that is the same in both. */
const REMEMBER = 100;

function isState(value: unknown): value is DashboardSnapshot {
  return typeof value === 'object' && value !== null && Array.isArray((value as DashboardSnapshot).cards)
    && stateName(value as DashboardSnapshot) !== null;
}

/**
 * The states that open pages have, so each is sent what changed since its own and not the whole
 * state again.
 */
export class KnownStates {
  private latest: DashboardSnapshot | null = null;
  private readonly given = new Map<string, { state: DashboardSnapshot; until: number }>();

  /** A state as pages get it: what says the same as in the last one is the same object. */
  settle(state: DashboardSnapshot): DashboardSnapshot {
    this.latest = this.latest ? keepUnchanged(this.latest, state) : state;
    return this.latest;
  }

  /** Notes that a page has this state and may name it later. */
  give(state: DashboardSnapshot | null): void {
    const name = state && stateName(state);
    if (!name) return;
    this.given.delete(name);
    this.given.set(name, { state, until: performance.now() + REMEMBER_MS });
    this.prune();
  }

  find(name: unknown): DashboardSnapshot | null {
    return typeof name === 'string' ? this.given.get(name)?.state ?? null : null;
  }

  /** Lets go of what nobody named for a while, and of everything once nothing is left to compare with. */
  prune(): void {
    for (const [name, { until }] of this.given) {
      if (this.given.size > REMEMBER || until < performance.now()) this.given.delete(name);
    }
    if (this.given.size === 0) this.latest = null;
  }

  /**
   * An answer that holds the state, for a page that said which one it has: only what changed since.
   * Any other answer, and one for a page whose state is not known any more, stays whole.
   */
  answer(payload: unknown, has: DashboardSnapshot | null): unknown {
    const inside = (payload as { snapshot?: unknown } | null)?.snapshot;
    const whole = isState(payload) ? payload : isState(inside) ? inside : null;
    if (!whole) return payload;
    const state = this.settle(whole);
    this.give(state);
    const answer = (has && changesBetween(has, state)) ?? state;
    return whole === payload ? answer : { ...(payload as object), snapshot: answer };
  }
}
