import { fingerprintAsk } from '../collectors/t3.js';
import type { InboxCard } from '../types.js';

/** The alert for a check that stands for one connection, such as Linear or the T3 history reader. */
export function connectorAlert(
  check: { id: string; summary: string },
  text: { title: string; ask: string; sender: string; next?: string },
  workspace: string,
  nowIso: string
): Omit<InboxCard, 'id' | 'updatedAt'> {
  return {
    fingerprint: fingerprintAsk('health', 'connector_alert', check.id),
    kind: 'connector_alert',
    workspace,
    priority: 'urgent',
    basePriority: 'urgent',
    score: 114,
    status: 'open',
    title: text.title,
    summary: check.summary,
    body: `${check.summary}\n\n${text.next ?? 'Open Health to inspect and repair this connector.'}`,
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    dueAt: null,
    askMessageId: null,
    reversibleDefault: false,
    items: [
      { ask: text.ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, deadlineAt: null },
    ],
    threadId: null,
    threadTitle: null,
    threadLink: null,
    sourceRef: `health:${check.id}`,
    sender: text.sender,
    channel: 'Connector Monitor',
    buriedTurns: 0,
    askCreatedAt: nowIso,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: { checkId: check.id },
  };
}
