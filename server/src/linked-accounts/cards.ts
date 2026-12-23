import type { HealthCheck, InboxCard } from '@dusk/shared/types';
import { getConnectorCatalogEntry } from '../connectors/catalog.js';
import type { WorkspaceRoute } from '../connectors/types.js';
import { classifyWorkspace } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import type { LinkedItem, ReadGaps } from './types.js';

export type NewCard = Omit<InboxCard, 'id' | 'updatedAt'>;

export function linkedItemFingerprint(item: Pick<LinkedItem, 'connectorId' | 'externalId'>): string {
  return `linked:${item.connectorId}:${item.externalId}`;
}

/** The health check that stands for one linked account. Its sign-in alert uses the same id. */
export function linkedCheckId(connectorId: string): string {
  return `linked:${connectorId}`;
}

export function connectorName(connectorId: string): string {
  return getConnectorCatalogEntry(connectorId)?.name ?? connectorId;
}

/**
 * The workspace a card goes to. A connector routed to chosen workspaces uses the first of them that
 * the item's text matches, or else the first one. Otherwise the item is filed like a thread title.
 */
export function linkedItemWorkspace(
  config: Pick<RuntimeConfig, 'workspaces'>,
  route: WorkspaceRoute,
  item: LinkedItem
): string {
  const text = [item.title, item.where].filter(Boolean).join(' ');
  const guess = classifyWorkspace(config, text);
  if (route.mode !== 'selected' || route.workspaceIds.length === 0) return guess;
  return route.workspaceIds.includes(guess) ? guess : route.workspaceIds[0];
}

/** One Needs You card for one linked-account item. */
export function linkedItemCard(item: LinkedItem, workspace: string, nowIso: string): NewCard {
  const name = connectorName(item.connectorId);
  const fingerprint = linkedItemFingerprint(item);
  const headline = `${item.reason}: ${item.title}`;
  const lines = [
    headline,
    item.where ? `${name}, ${item.where}` : name,
    item.from ? `From ${item.from}` : null,
    item.url ? `Open it: ${item.url}` : null,
  ].filter(Boolean);
  const at = item.updatedAt && Number.isFinite(Date.parse(item.updatedAt)) ? item.updatedAt : nowIso;
  const dueAt = item.dueAt && Number.isFinite(Date.parse(item.dueAt)) ? item.dueAt : null;
  const priority = item.urgent ? 'high' : 'normal';
  return {
    fingerprint,
    kind: 'linked_item',
    workspace,
    priority,
    basePriority: priority,
    score: item.urgent ? 70 : 50,
    status: 'open',
    title: headline,
    summary: headline,
    body: lines.join('\n'),
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    dueAt,
    askMessageId: null,
    reversibleDefault: false,
    items: [
      { ask: headline, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, deadlineAt: dueAt },
    ],
    threadId: null,
    threadTitle: null,
    threadLink: item.url,
    sourceRef: fingerprint,
    sender: item.from ?? name,
    channel: name,
    buriedTurns: 0,
    askCreatedAt: at,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: { linkedConnectorId: item.connectorId, linkedExternalId: item.externalId },
  };
}

/** The alert raised when a service refuses a linked account. The sync turns it into a sign-in card. */
export function signInAlertCard(connectorId: string, summary: string, workspace: string, nowIso: string): NewCard {
  const name = connectorName(connectorId);
  const checkId = linkedCheckId(connectorId);
  return {
    fingerprint: `health:${checkId}`,
    kind: 'auth_grant',
    workspace,
    priority: 'urgent',
    basePriority: 'urgent',
    score: 116,
    status: 'open',
    title: `Sign in to ${name}`,
    summary,
    body: summary,
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    dueAt: null,
    askMessageId: null,
    reversibleDefault: false,
    items: [{ ask: `Sign in to ${name}`, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
    threadId: null,
    threadTitle: null,
    threadLink: null,
    sourceRef: `health:${checkId}`,
    sender: name,
    channel: 'Connectors',
    buriedTurns: 0,
    askCreatedAt: nowIso,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: { checkId },
  };
}

/** What Health says about a read that came back. `holds` says what it holds, in a sentence of its own. */
export function readSummary(name: string, holds: string, { cutShort, skippedIds = [], unnamed = 0 }: ReadGaps): string {
  const odd = skippedIds.length + unnamed;
  return [
    holds,
    cutShort && `${name} ${cutShort}, so the rest of its list stays as it was.`,
    odd > 0 && `${odd === 1 ? '1 more came' : `${odd} more came`} in a form that could not be read.`,
  ].filter(Boolean).join(' ');
}

export function linkedHealthCheck(
  connectorId: string,
  state: HealthCheck['state'],
  summary: string,
  nowIso: string
): HealthCheck {
  return {
    id: linkedCheckId(connectorId),
    category: 'connector',
    name: `${connectorName(connectorId)} account`,
    state,
    summary,
    detail: null,
    repairHint: state === 'ok' ? null : state === 'broken'
      ? 'Open Settings, Connectors and connect it again.'
      : 'It is read again by itself. If it stays like this, check it in Settings, Connectors.',
    lastCheckedAt: nowIso,
    lastSuccessAt: state === 'ok' ? nowIso : null,
  };
}
