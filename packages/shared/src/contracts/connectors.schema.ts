import { z } from 'zod';
import {
  CONNECTOR_ACTIONS, CONNECTOR_IDS, CONNECTOR_SOURCES, CONNECTOR_STATES, connectorAllows,
  type ConnectorConnection,
} from './connectors.js';

export const connectorConnectionSchema = z.object({
  connectorId: z.enum(CONNECTOR_IDS),
  state: z.enum(CONNECTOR_STATES),
  source: z.enum(CONNECTOR_SOURCES).nullable(),
  consentedAt: z.string().nullable(),
  grantedActions: z.array(z.enum(CONNECTOR_ACTIONS)).max(CONNECTOR_ACTIONS.length),
  accountLabel: z.string().max(200).nullable(),
  lastSyncAt: z.string().nullable(),
  problem: z.string().max(500).nullable(),
}).superRefine((connection, ctx) => {
  for (const action of connection.grantedActions) {
    if (!connectorAllows(connection.connectorId, action)) {
      ctx.addIssue({
        code: 'custom', path: ['grantedActions'], message: `${connection.connectorId} may not ${action}`,
      });
    }
  }
  if (connection.consentedAt === null && (connection.state !== 'not_connected' || connection.grantedActions.length > 0)) {
    ctx.addIssue({ code: 'custom', path: ['consentedAt'], message: 'A connection needs the operator to agree first' });
  }
}) satisfies z.ZodType<ConnectorConnection>;
