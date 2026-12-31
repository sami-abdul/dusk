import { isFlowCard } from '@dusk/shared/flow';
import { personToday } from '../person-time.js';
import type { CardStatus, InboxCard, PreferenceRule, Priority } from '../types.js';

const PRIORITY_BASE_SCORE: Record<Priority, number> = {
  urgent: 100,
  high: 75,
  normal: 50,
  low: 25,
};

export const PRIORITY_RANK: Record<Priority, number> = {
  low: 0,
  normal: 1,
  high: 2,
  urgent: 3,
};

const KIND_BONUS: Record<InboxCard['kind'], number> = {
  connector_alert: 18,
  auth_grant: 16,
  failed_run: 14,
  outbound_draft: 12,
  decision: 10,
  pr_review: 8,
  tracker_triage: 5,
  linked_item: 6,
};

/** Senders of a tool whose name changed. A rule saved from a card in the old days holds the former one. */
const FORMER_NAMES: ReadonlyMap<string, string> = new Map([
  ['outlook', 'outlook / zoho mail'],
  // The sign-in card that Health files.
  ['outlook account', 'outlook / zoho mail account'],
]);

/** A card's sender or channel for matching, with the former name when it is a renamed tool. */
function named(text: string | null | undefined): string {
  const low = (text ?? '').toLowerCase();
  const former = FORMER_NAMES.get(low);
  return former ? `${low}\n${former}` : low;
}

/** Every name a rule for this target can have been saved under. */
export function ruleTargets(name: string): string[] {
  const former = FORMER_NAMES.get(name.toLowerCase());
  return former ? [name, former] : [name];
}

/**
 * Whether nothing but a rule keeps a card from view, so it comes up once no rule does. Due tasks have a new card each day,
 * so one of a day before stays away.
 */
export const isHeldByRule = ({ kind, status, resolutionNote, askCreatedAt }: Pick<InboxCard, 'kind' | 'status' | 'resolutionNote' | 'askCreatedAt'>) =>
  status === 'hidden' && resolutionNote === 'suppressed_by_rule' && (kind !== 'tracker_triage' || personToday(new Date(askCreatedAt)) === personToday());

export function ruleMatchesCard(
  rule: PreferenceRule,
  card: Pick<
    InboxCard,
    'workspace' | 'groupId' | 'threadId' | 'threadTitle' | 'sourceRef' | 'sender' | 'channel' | 'title' | 'summary' | 'kind'
  > & Partial<Pick<InboxCard, 'metadata'>>
): boolean {
  if (!rule.active || isFlowCard(card)) return false;
  if (rule.workspace != null && rule.matchField !== 'thread_id' && rule.workspace !== card.workspace) return false;
  if (rule.ruleType === 'suppress' && (card.kind === 'auth_grant' || card.kind === 'connector_alert')) {
    return false;
  }
  const target = rule.matchValue.trim().toLowerCase();
  if (!target) return false;

  switch (rule.matchField) {
    case 'thread_id':
      return (card.threadId ?? '').toLowerCase() === target;
    case 'sender':
      // An alert was named after its check in earlier versions, so a rule may be saved under that name.
      return [card.sender, card.metadata?.checkName].some((name) => typeof name === 'string' &&
        (rule.matchName ? named(name).split('\n') : named(name)).includes(target));
    case 'source':
      return (card.sourceRef ?? '').toLowerCase().includes(target) || named(card.channel).includes(target);
    case 'due_tasks':
      return card.kind === 'tracker_triage' && card.sender?.toLowerCase() === target && (card.groupId ?? null) === (rule.groupId ?? null);
    case 'kind':
      return card.kind.toLowerCase() === target;
    case 'keyword': {
      const hay = `${card.title} ${card.summary} ${card.threadTitle ?? ''}`.toLowerCase();
      return hay.includes(target);
    }
    default:
      return false;
  }
}

export function evaluateCardWithRules(
  card: Pick<
    InboxCard,
    | 'kind'
    | 'workspace'
    | 'groupId'
    | 'basePriority'
    | 'priority'
    | 'status'
    | 'buriedTurns'
    | 'threadId'
    | 'threadTitle'
    | 'sourceRef'
    | 'sender'
    | 'channel'
    | 'title'
    | 'summary'
    | 'reopenedAt'
  > & Partial<Pick<InboxCard, 'metadata'>>,
  rules: PreferenceRule[]
): {
  priority: Priority;
  score: number;
  status: CardStatus;
  appliedRuleIds: string[];
} {
  let priority: Priority = card.priority ?? card.basePriority;
  let scoreDelta = 0;
  let suppressed = false;
  const appliedRuleIds: string[] = [];

  // Rules arrive newest-first from the store; apply oldest-to-newest so the latest choice wins
  const chronological = [...rules].reverse();

  for (const rule of chronological) {
    if (!ruleMatchesCard(rule, card)) continue;
    appliedRuleIds.push(rule.id);
    if (rule.ruleType === 'suppress') {
      suppressed = true;
    } else if (rule.ruleType === 'boost') {
      if (rule.priorityOverride) {
        priority = rule.priorityOverride;
        if (PRIORITY_RANK[priority] > PRIORITY_RANK[card.basePriority]) {
          scoreDelta = Math.max(scoreDelta, 25);
        }
      } else {
        scoreDelta += 25;
      }
    } else if (rule.ruleType === 'demote') {
      if (rule.priorityOverride) {
        priority = rule.priorityOverride;
        if (PRIORITY_RANK[priority] < PRIORITY_RANK[card.basePriority]) {
          scoreDelta = Math.min(scoreDelta, -15);
        }
      } else {
        scoreDelta -= 20;
      }
    }
  }

  const score = Math.max(
    0,
    PRIORITY_BASE_SCORE[priority] + KIND_BONUS[card.kind] + scoreDelta
  );

  const status: CardStatus =
    suppressed && card.status === 'open' && !card.reopenedAt ? 'hidden' : card.status;

  return { priority, score, status, appliedRuleIds };
}
