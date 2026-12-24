import { isStateChanges, stateName, withChanges } from '@dusk/shared';
import { laterSnapshot } from './snapshot-order';
import type { DashboardSnapshot } from './types';

let newest: DashboardSnapshot | null = null;
/** Starts of the server that another one has replaced. */
const ended = new Set<string>();

/** The newest state the server gave this page. */
export const newestState = (): DashboardSnapshot | null => newest;

/** The header that names the state a page has, so the server answers with what changed since. */
export const namesState = (known: DashboardSnapshot | null) => ({ 'X-State': (known && stateName(known)) ?? 'none' });

/** `isLive` is for a state from the live stream, which is always of the server that runs now. */
export function noteState(state: DashboardSnapshot, isLive = false): void {
  if (stateName(state)) newest = laterSnapshot(newest, state, ended, isLive);
}

/** The page has no state any more, so the next one it is given is whole. */
export function forgetState(): void {
  newest = null;
}

/** The state that `message` leads to: a whole one as it is, or changes to `base`. Null when they lead on from another. */
export function stateFrom(message: unknown, base: DashboardSnapshot | null): unknown {
  if (!isStateChanges(message)) return message;
  return base && stateName(base) === message.from ? withChanges(base, message) : null;
}

/** An answer with the whole state in it, also when the server sent only what changed since `base`. */
export function withWholeState(answer: unknown, base: DashboardSnapshot | null): unknown {
  if (isStateChanges(answer)) return stateFrom(answer, base);
  const inside = (answer as { snapshot?: unknown } | null)?.snapshot;
  return isStateChanges(inside) ? { ...(answer as object), snapshot: stateFrom(inside, base) } : answer;
}
