import { groupOf } from './groups.js';
import type { InboxCard, PreferenceRule } from './types.js';

/** What a rule that hides cards goes by. */
export type HideTarget = Pick<PreferenceRule, 'matchField' | 'matchValue'> &
  { matchName: string | null; workspace: string | null; groupId: string | null };

/** The thread that a card came from. One of due tasks came from a tool, also while an agent works on it in a thread. */
export const cameFrom = ({ threadId, request }: Pick<InboxCard, 'threadId' | 'request'>): string | null => (request ? null : threadId);

/**
 * What hides later cards like this one: their thread, the tracker and the group of due tasks, or else who they are from.
 * Null for what a rule never hides, so that nobody misses that something stopped.
 */
export function hideTarget(card: InboxCard): HideTarget | null {
  const { kind, threadTitle, sender, workspace } = card;
  const threadId = cameFrom(card);
  if (kind === 'auth_grant' || kind === 'connector_alert') return null;
  const where = { workspace, groupId: groupOf(card) };
  if (threadId) return { matchField: 'thread_id', matchValue: threadId, matchName: threadTitle, ...where };
  if (!sender) return null;
  const from = { matchValue: sender, matchName: sender, ...where };
  return kind === 'tracker_triage' ? { matchField: 'due_tasks', ...from, workspace: null } : { matchField: 'sender', ...from };
}

/** The rule that hides these, once there is one. */
export const ruleThatHides = (
  rules: readonly PreferenceRule[],
  { matchField, matchValue, workspace, groupId }: Pick<HideTarget, 'matchField' | 'matchValue' | 'workspace' | 'groupId'>,
): PreferenceRule | undefined =>
  rules.find((rule) => rule.active && rule.ruleType === 'suppress' && rule.matchField === matchField && rule.matchValue === matchValue &&
    (matchField === 'due_tasks' ? (rule.groupId ?? null) === groupId : matchField === 'thread_id' || rule.workspace == null || rule.workspace === workspace));
