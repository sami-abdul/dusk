import { CONNECTOR_CATALOG } from '../connectors/catalog.js';
import { savedCounts } from '../connectors/closed.js';
import { accountName } from '../connectors/machine-check.js';
import type { ConnectorStore } from '../connectors/store.js';
import type { EncryptedTokenStore } from '../connectors/token-store.js';
import type { LinkedCredential, LinkedCredentialSource } from './types.js';

/** States in which nothing is read: the user turned it off, removed it, or must sign in again. */
const NOT_READ = new Set(['disconnected', 'disabled', 'expired']);

/**
 * Credentials from Dusk's own connector store: an OAuth sign-in or a pasted key in the encrypted
 * token store, a browser sign-in read by `connectors/sign-in`, or a GitHub account connected through
 * the GitHub CLI, whose token Dusk never holds. A key in `linear.env` or `plane.env` is not listed
 * here: the tracker collectors read those files themselves.
 */
export function connectorCredentialSource(deps: {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  now?: () => number;
}): LinkedCredentialSource {
  const now = deps.now ?? (() => Date.now());
  return {
    list(only) {
      const out: LinkedCredential[] = [];
      for (const entry of CONNECTOR_CATALOG) {
        if (only !== undefined && entry.id !== only) continue;
        const state = deps.connectorStore.getConnector(entry.id);
        if (state && NOT_READ.has(state.status)) continue;
        const mode = String(state?.authMode ?? '');
        if (mode === 'gh_cli' && entry.id === 'github' && state?.status === 'connected') {
          out.push({
            connectorId: entry.id, via: 'gh_cli', token: null, settings: {}, account: state.accountLabel,
            generation: deps.connectorStore.getGeneration(entry.id),
          });
          continue;
        }
        const token = savedCounts(state) ? deps.tokenStore.getToken(entry.id) : null;
        if (!token?.accessToken) continue;
        if (token.authMode === 'remote_oauth') {
          // Its reader renews the session itself, so one that ran out is still read.
          out.push({
            connectorId: entry.id, via: 'sign_in', token: null, settings: {}, account: token.signIn?.accountId ?? token.accountLabel,
            generation: deps.connectorStore.getGeneration(entry.id),
          });
          continue;
        }
        const tokenMode = String(token.authMode);
        if (tokenMode !== 'oauth_pkce' && tokenMode !== 'api_key') continue;
        if (token.expiresAt && Date.parse(token.expiresAt) <= now()) continue;
        const settings = (token as { settings?: Record<string, string> }).settings ?? {};
        out.push({
          connectorId: entry.id,
          via: tokenMode === 'api_key' ? 'api_key' : 'oauth',
          token: token.accessToken,
          settings: { ...settings },
          account: accountName(token.accountLabel, token.authMode),
          generation: deps.connectorStore.getGeneration(entry.id),
        });
      }
      return out;
    },
  };
}
