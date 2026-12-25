import { list, rec } from '../linked-accounts/ask.js';
import type { TrackerEntity } from './tracker-ownership.js';

/**
 * What an answer of Linear or Plane is taken for. The Inbox and Workstreams read the two on their own and
 * judge an answer alike, so what one of them shows is not odd to the other.
 */

export const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** A team, a project or the like, as the workspace rule reads it. */
export const isEntity = (value: unknown): value is TrackerEntity => {
  const { id, name, key, identifier } = rec(value);
  return isText(id) && typeof name === 'string' && [key, identifier].every((one) => one == null || typeof one === 'string');
};

/** Somebody who has a task and whose name the tracker does not say. */
export const UNNAMED_MEMBER = 'Member';

/** The kinds of state in which Linear has nothing left to do. */
export const LINEAR_FINISHED = ['completed', 'canceled', 'duplicate'];

/** Plane takes 60 requests a minute for one key. The timers of the Inbox and of Workstreams each aim at a third of that. */
export const PLANE_REQUEST_MS = 3_000;

/**
 * Linear can send its lists and an error beside them, whose path says what it is about. When that is a part
 * of one issue, an empty object takes the place of what is missing, because Linear has something there: an
 * issue without a project is another thing than one whose project it could not say. False for an error about
 * anything but one issue.
 */
export function markUnsaid(data: unknown, path: unknown): boolean {
  const [name, key, index, ...parts] = list(path);
  const nodes = rec(rec(data)[String(name)]).nodes;
  if (key !== 'nodes' || typeof index !== 'number' || !Array.isArray(nodes) || !(index in nodes)) return false;
  let whole = nodes as unknown as Record<string, unknown>;
  for (const part of [index, ...parts].map(String)) {
    const sent = Object.hasOwn(whole, part) ? whole[part] : null;
    if (sent === null) {
      whole[part] = {};
      break;
    }
    whole = rec(sent);
  }
  return true;
}
