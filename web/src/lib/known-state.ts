import { isStateChanges, stateName, withChanges } from '@dusk/shared';
import type { DashboardSnapshot } from './types';

/** Names the state this page has, so the server answers with what changed since. */
export const STATE_HEADER = 'X-State';

let newest: DashboardSnapshot | null = null;

/** The newest state the server gave this page. */
export const newestState = (): DashboardSnapshot | null => newest;

export function noteState(state: DashboardSnapshot): void {
  if (!stateName(state)) return;
  const older = newest?.serverBootId === state.serverBootId && (newest?.snapshotSeq ?? 0) > (state.snapshotSeq ?? 0);
  if (!older) newest = state;
}

/** For tests: this page was given nothing yet. */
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
