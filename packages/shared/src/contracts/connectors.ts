/**
 * Outside accounts and what each one may be used for. Phase 4 owns this file.
 *
 * None of these records has a field for a credential. Tokens stay in server-side storage, and the
 * schemas drop any field that is not listed here.
 */

export const CONNECTOR_IDS = ['linear', 'plane', 'github', 'gmail', 'missive', 'whatsapp'] as const;
export type ConnectorId = (typeof CONNECTOR_IDS)[number];

/** `send_confirmed` means one message, sent after the operator confirms that exact text. */
export const CONNECTOR_ACTIONS = ['read', 'triage', 'save_draft', 'send_confirmed'] as const;
export type ConnectorAction = (typeof CONNECTOR_ACTIONS)[number];

/**
 * The most each connector may ever do. A connection can be granted less, never more, and there is
 * no action for sending without a confirmation.
 */
export const CONNECTOR_ACCESS: Readonly<Record<ConnectorId, readonly ConnectorAction[]>> = {
  linear: ['read', 'triage'],
  plane: ['read', 'triage'],
  github: ['read'],
  gmail: ['read', 'save_draft'],
  missive: ['read', 'send_confirmed'],
  whatsapp: ['read', 'send_confirmed'],
};

export function connectorAllows(id: ConnectorId, action: ConnectorAction): boolean {
  return CONNECTOR_ACCESS[id].includes(action);
}

/**
 * Where a connection came from. `settings_file` covers the `linear.env` and `plane.env` files that
 * existing hosts already use.
 */
export const CONNECTOR_SOURCES = ['t3', 'oauth', 'mcp_import', 'settings_file'] as const;
export type ConnectorSource = (typeof CONNECTOR_SOURCES)[number];

export const CONNECTOR_STATES = ['not_connected', 'connected', 'needs_sign_in', 'broken'] as const;
export type ConnectorState = (typeof CONNECTOR_STATES)[number];

export interface ConnectorConnection {
  connectorId: ConnectorId;
  state: ConnectorState;
  source: ConnectorSource | null;
  /** When the operator agreed to the listed access. Nothing is fetched while this is null. */
  consentedAt: string | null;
  grantedActions: ConnectorAction[];
  /** How the operator recognises the account. Shown only to the signed-in operator. */
  accountLabel: string | null;
  lastSyncAt: string | null;
  /** A plain sentence for the operator. Raw errors can carry addresses or tokens. */
  problem: string | null;
}
