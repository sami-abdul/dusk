import type { ConnectorIntents, OAuthConnectorId, T3McpSummary } from './onboarding-types';

/**
 * Screen 4 records intent only. The connectors work asks for consent and connects; nothing here
 * opens a session, reads a file or touches a credential.
 */

export interface OAuthConnector {
  id: OAuthConnectorId;
  label: string;
  monogram: string;
  /** Dark enough for white initials at AA. */
  background: string;
  scope: 'Read-only' | 'Draft-only';
  detail: string;
}

export const OAUTH_CONNECTORS: readonly OAuthConnector[] = [
  { id: 'github', label: 'GitHub', monogram: 'GH', background: 'linear-gradient(135deg,#1F2937,#4B5563)', scope: 'Read-only', detail: 'Pull requests and checks' },
  { id: 'linear', label: 'Linear', monogram: 'Li', background: 'linear-gradient(135deg,#5E6AD2,#7C3AED)', scope: 'Read-only', detail: 'Issues due to you' },
  { id: 'gmail', label: 'Gmail', monogram: 'Gm', background: 'linear-gradient(135deg,#B3261E,#C2410C)', scope: 'Draft-only', detail: 'Replies wait for you' },
  { id: 'slack', label: 'Slack', monogram: 'Sl', background: 'linear-gradient(135deg,#4A154B,#7E3A7F)', scope: 'Draft-only', detail: 'Replies wait for you' },
];

/** What a replay shows when nothing real is supplied. */
export const SAMPLE_T3_MCPS: readonly T3McpSummary[] = [
  { id: 'sample-tracker', label: 'Issue tracker', detail: 'Read and triage' },
  { id: 'sample-docs', label: 'Docs search', detail: 'Read-only' },
];

export const NO_CONNECTORS: ConnectorIntents = { reuseT3: [], oauth: [], mcpFileImportRequested: false };

export function monogram(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  const word = words[0] ?? '?';
  return word.slice(0, 1).toUpperCase() + word.slice(1, 2).toLowerCase();
}

function toggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function toggleReuse(intents: ConnectorIntents, id: string): Partial<ConnectorIntents> {
  return { reuseT3: toggle(intents.reuseT3, id) };
}

export function toggleOAuth(intents: ConnectorIntents, id: OAuthConnectorId): Partial<ConnectorIntents> {
  return { oauth: toggle(intents.oauth, id) };
}

export function chosenCount(intents: ConnectorIntents): number {
  return intents.reuseT3.length + intents.oauth.length + (intents.mcpFileImportRequested ? 1 : 0);
}
