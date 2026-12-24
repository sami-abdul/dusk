import { list, rec } from '../linked-accounts/ask.js';
import type { TrackerEntity } from './tracker-ownership.js';

/**
 * What an answer of Linear or Plane is taken for. The Inbox and Workstreams read the two on their own and
 * judge an answer alike, so what one of them shows is not odd to the other.
 */

export const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** A team, a project or the like, as the workspace rule reads it. */
export const isEntity = (value: unknown): value is TrackerEntity =>
  typeof value === 'object' && value !== null && isText((value as TrackerEntity).id) && typeof (value as TrackerEntity).name === 'string';

/** Somebody who has a task and whose name the tracker does not say. */
export const UNNAMED_MEMBER = 'Member';

/** The kinds of state in which Linear has nothing left to do. */
export const LINEAR_FINISHED = ['completed', 'canceled', 'duplicate'];

/** Plane takes 60 requests a minute for one key. The timers of the Inbox and of Workstreams each aim at a third of that. */
export const PLANE_REQUEST_MS = 3_000;

/**
 * Linear can send its lists and an error beside them, whose path says what it is about. When that is
 * one issue, all but its ID goes, so it counts as odd and never as an issue without a project. False
 * for an error about anything else.
 */
export function dropOddIssue(data: unknown, path: unknown): boolean {
  const [name, key, index] = list(path);
  const nodes = rec(rec(data)[String(name)]).nodes;
  if (key !== 'nodes' || typeof index !== 'number' || !Array.isArray(nodes) || !(index in nodes)) return false;
  nodes[index] = { id: rec(nodes[index]).id };
  return true;
}
