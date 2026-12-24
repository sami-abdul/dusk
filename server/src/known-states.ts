import { StateLog, stateName, type StateChanges } from '@dusk/shared/state-changes';
import type { DashboardSnapshot } from './types.js';

/** After this long without a page, everything is forgotten. The next page gets the whole state. */
const REMEMBER_MS = 4 * 60 * 60_000;

function isState(value: unknown): value is DashboardSnapshot {
  return typeof value === 'object' && value !== null && Array.isArray((value as DashboardSnapshot).cards)
    && stateName(value as DashboardSnapshot) !== null;
}

/** What the server knows of the states it gave, so each page is sent what changed since its own. */
export class KnownStates {
  private readonly log = new StateLog<DashboardSnapshot>();
  private usedAt = 0;

  /** The newest state that a page was given. */
  get latest(): DashboardSnapshot | null {
    return this.log.latest;
  }

  /** A state as pages get it: what says the same as in the one before is the same object. */
  settle(state: DashboardSnapshot): DashboardSnapshot {
    this.touch();
    return this.log.settle(state);
  }

  /** What leads to the newest state from the one of this name. Null when the page needs all of it. */
  since(name: unknown): StateChanges | null {
    return this.log.since(name);
  }

  /** A page is still here, or was until now. */
  touch(): void {
    this.usedAt = performance.now();
  }

  prune(): void {
    if (performance.now() - this.usedAt > REMEMBER_MS) this.log.forget();
  }

  /**
   * An answer that holds the state, for a page that said which one it has: only what changed since.
   * Any other answer, and one for a page with a state from before, stays whole.
   */
  answer(payload: unknown, has: unknown): unknown {
    const inside = (payload as { snapshot?: unknown } | null)?.snapshot;
    const whole = isState(payload) ? payload : isState(inside) ? inside : null;
    if (!whole) return payload;
    const state = this.settle(whole);
    const answer = this.since(has) ?? state;
    return whole === payload ? answer : { ...(payload as object), snapshot: answer };
  }
}
