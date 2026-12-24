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

/**
 * Linear can send its lists and an error beside them, whose path says what it is about. When that is
 * one issue, only its ID and its state stay, so it counts as odd and never as an issue without a project.
 * What is in `mayMiss` costs an issue nothing else. False for an error about anything but one issue.
 */
export function dropOddIssue(data: unknown, path: unknown, mayMiss: readonly string[] = []): boolean {
  const [name, key, index, field] = list(path);
  const nodes = rec(rec(data)[String(name)]).nodes;
  if (key !== 'nodes' || typeof index !== 'number' || !Array.isArray(nodes) || !(index in nodes)) return false;
  const issue = rec(nodes[index]);
  // Empty and not gone, because Linear has something there.
  nodes[index] = mayMiss.includes(String(field)) ? { ...issue, [String(field)]: {} } : { id: issue.id, state: issue.state };
  return true;
}
