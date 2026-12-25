import { groupOf } from '@dusk/shared/groups';
import { plainWords } from '@dusk/shared/markdown';
import { KIND_WORDS } from './card-kinds';
import { groupNamer, readGroups } from './groups';
import type { DashboardSnapshot, InboxCard, PreferenceRule } from './types';

/** What a rule that hides cards goes by. */
export type HideTarget = Pick<PreferenceRule, 'matchField' | 'matchValue'> &
  { matchName: string | null; workspace: string | null; groupId: string | null };
type Page = Pick<DashboardSnapshot, 'workspaces' | 'contextVisibility'>;

/**
 * " in Northwind", by the group of the card that the rule was made from. One about due tasks is for that group alone and
 * always says so, and goes into no other one with its work. Another keeps to the workspace of that card, which no screen
 * names, so this is only said where the settings file has several.
 */
function inItsGroup({ matchField, workspace, groupId }: Pick<PreferenceRule, 'matchField' | 'workspace' | 'groupId'>, page: Page): string {
  if (matchField === 'due_tasks') {
    const { contexts } = readGroups(page);
    if (contexts.length === 0) return '';
    return ` in ${groupId ? contexts.find(({ contextId }) => contextId === groupId)?.label ?? 'a group that is gone' : 'no group'}`;
  }
  const name = workspace && page.workspaces.length > 1 ? groupNamer(page)({ workspace, groupId }) : null;
  return name ? ` in ${name}` : '';
}

/** The thread that a card came from. One of due tasks came from a tool, also while an agent works on it in a thread. */
export const cameFrom = ({ threadId, request }: InboxCard): string | null => (request ? null : threadId);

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

/** Whether a card is one of those that a rule for this target goes by. */
export const isOneOf = (card: InboxCard, { matchField, matchValue, workspace, groupId }: HideTarget): boolean =>
  matchField === 'thread_id' ? cameFrom(card) === matchValue
    : card.sender === matchValue && (matchField === 'due_tasks' ? card.kind === 'tracker_triage' && groupOf(card) === groupId : card.workspace === workspace);

/** The rule that hides these, once there is one. */
export const ruleThatHides = (rules: PreferenceRule[], { matchField, matchValue, workspace, groupId }: HideTarget): PreferenceRule | undefined =>
  rules.find((rule) => rule.active && rule.ruleType === 'suppress' && rule.matchField === matchField && rule.matchValue === matchValue &&
    (matchField === 'due_tasks' ? (rule.groupId ?? null) === groupId : matchField === 'thread_id' || rule.workspace == null || rule.workspace === workspace));

/** "from GitHub in Northwind", for a target that does not go by a thread. */
export const fromWhom = (target: HideTarget, page: Page): string => `from ${plainWords(target.matchValue)}${inItsGroup(target, page)}`;

/** What a rule does, as a sentence. */
export function ruleSentence(rule: PreferenceRule, page: Page & Pick<DashboardSnapshot, 'cards'>): string {
  const { matchField, ruleType, priorityOverride } = rule;
  const value = rule.matchValue.trim();
  // The name of today, while there is a card that has it.
  const thread = page.cards.find((card) => card.threadId === value)?.threadTitle ?? rule.matchName;
  const which = {
    thread_id: thread ? `from the thread “${plainWords(thread)}”` : 'from a thread that is gone',
    // One of an earlier version goes by a part of the name.
    sender: rule.matchName ? `from ${plainWords(value)}` : `from senders like “${value}”`,
    due_tasks: `from ${plainWords(value)}`,
    source: `from the source “${value}”`,
    keyword: `with the ${/\s/.test(value) ? 'words' : 'word'} “${value}”`,
    kind: `of the kind “${KIND_WORDS[value as InboxCard['kind']] ?? value}”`,
  }[matchField];
  const what = ruleType === 'suppress' ? 'are hidden'
    : priorityOverride ? `get ${priorityOverride} priority`
    : `move ${ruleType === 'boost' ? 'up' : 'down'} the list`;
  return `Cards ${which}${matchField === 'thread_id' ? '' : inItsGroup(rule, page)} ${what}.`;
}

/** What earlier versions wrote where the person gave no reason. */
const WRITTEN_FOR_THEM = /^(Prioritized .+ as (urgent|high|normal|low)|Skip items matching ".*")$/;
/** Why there is this rule, in the words of the person who made it. */
export const ruleReason = ({ reason }: PreferenceRule): string | null =>
  reason.trim() && !WRITTEN_FOR_THEM.test(reason.trim()) ? reason.trim() : null;

/** What a change of the rules did to the cards in Open, if anything. */
export function movedByRules(before: InboxCard[], after: InboxCard[]): string | undefined {
  const openOnes = (cards: InboxCard[]) => new Set(cards.filter((card) => card.status === 'open').map((card) => card.id));
  const [were, are] = [openOnes(before), openOnes(after)];
  // One that was done or snoozed meanwhile was not moved by a rule. The page has only the newest closed ones.
  const elsewhere = new Set(after.filter((card) => card.status !== 'hidden').map((card) => card.id));
  const went = [...were].filter((id) => !elsewhere.has(id)).length;
  const back = [...are].filter((id) => !were.has(id)).length;
  if (went > 0) return `${went === 1 ? '1 card' : `${went} cards`} went to Closed.`;
  return back > 0 ? `${back === 1 ? '1 card is' : `${back} cards are`} back in Open.` : undefined;
}
