import type { DatabaseSync } from 'node:sqlite';
import { BRAND } from '@dusk/shared';
import {
  ConnectorHealthMonitor,
  createDefaultHealthProbeTransport,
  type HealthProbeTransport,
} from './health-monitor.js';
import { ConnectorSetup, type ConnectorSetupDeps } from './machine-check.js';
import { createSignIn, type SignInStandIns } from './sign-in/index.js';
import {
  OAuthPkceManager,
  type OAuthHttpTransport,
} from './oauth-pkce.js';
import { getConnectorCatalogEntry } from './catalog.js';
import { OutboundSendGuard, type LinkedAccountState } from './send-guard.js';
import { ConnectorStore } from './store.js';
import { EncryptedTokenStore } from './token-store.js';
import type { ConnectorRouteDeps } from './routes.js';
import type { ConnectorConnectionStatus } from './types.js';
import { createZohoAccount } from './zoho/account.js';
import { ZOHO_MAIL } from './zoho/oauth.js';

export * from './types.js';
export * from './catalog.js';
export * from './token-store.js';
export * from './store.js';
export * from './oauth-pkce.js';
export * from './send-guard.js';
export * from './health-monitor.js';
export * from './mcp-import.js';
export * from './routes.js';
export * from './url-secrets.js';
export * from './api-keys.js';
export * from './closed.js';
export * from './machine-check.js';

/**
 * Connector states that stop a send even while a token is stored, each with the reason shown to the
 * operator. `expired` also covers a token the provider rejected, as the health monitor files it.
 */
const BLOCKED_SEND_STATUSES: Partial<Record<ConnectorConnectionStatus, (name: string) => string>> = {
  expired: (name) => `${name} no longer accepts this session. Sign in again first.`,
  error: (name) => `${name} failed its last health check, so nothing can be sent through it until it recovers.`,
  disabled: (name) => `${name} is turned off, so nothing can be sent through it.`,
  disconnected: (name) => `${name} is not connected, so nothing can be sent through it.`,
};

export interface CreateConnectorRuntimeOptions {
  /** Called after the person disconnects a connector, so what read through it can be refreshed. */
  onDisconnected?: (connectorId: string) => void;
  /** Called after the person connects an account, so what waits there is read at once. */
  onConnected?: (connectorId: string) => void;
  /** Called after the person chose which workspace an account's items go to. */
  onRouted?: (connectorId: string) => void;
  /** Called after the person had an account checked and its service answered. */
  onChecked?: (connectorId: string) => void;
  /** Called after the person started a new file for keys and sign-ins. */
  onNewFile?: () => void;
  /** The workspace that takes what no other one claims, for the page that says where messages go. */
  defaultWorkspaceId?: () => string;
  db: DatabaseSync;
  /** Directory inside Dusk's own user data dir for encrypted vault & key (`null` for in-memory). */
  vaultDir: string | null;
  allowedOrigins: ReadonlySet<string>;
  defaultOrigin: string;
  /** Dusk's address on the computer it runs on, such as `http://127.0.0.1:8470`. */
  localOrigin?: string;
  masterKey?: Buffer;
  oauthTransport?: OAuthHttpTransport;
  probeTransport?: HealthProbeTransport;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** For the list of tools: the settings files, the GitHub CLI, the agent apps' files and what came in. */
  setup?: Pick<ConnectorSetupDeps, 'settingsFileHasKey' | 'settingsFileUsable' | 'ghSignIn' | 'ghAccount' | 'readAgentFiles' | 'read' | 'computer' | 'noSignIn'>;
  /** Stand-ins for the companies a person signs in at, for tests. */
  signIn?: SignInStandIns;
}

/**
 * Wires all Phase 4 consent-first Connector services with ZERO silent disk sweeps on boot.
 */
export function createConnectorRuntime(opts: CreateConnectorRuntimeOptions): ConnectorRouteDeps {
  const now = opts.now ?? (() => Date.now());
  const connectorStore = new ConnectorStore(opts.db);
  const tokenStore = new EncryptedTokenStore({
    vaultDir: opts.vaultDir,
    masterKey: opts.masterKey,
  });
  const probeTransport = opts.probeTransport ?? createDefaultHealthProbeTransport();
  const healthMonitor = new ConnectorHealthMonitor({
    connectorStore,
    tokenStore,
    probeTransport,
    now: opts.now,
    // Through the list of tools, so its rows follow every answer.
    ghSignIn: () => setup.ghSignIn(),
    settingsFileHasKey: opts.setup?.settingsFileHasKey,
    fileKeyWins: (connectorId) => setup.fileKeyWins(connectorId),
    checkSignIn: (connectorId, generation) => (connectorId === ZOHO_MAIL ? zoho.check(generation) : signIn.check(connectorId, generation)),
  });
  const oauthManager = new OAuthPkceManager({
    tokenStore,
    connectorStore,
    allowedOrigins: opts.allowedOrigins,
    transport: opts.oauthTransport,
    env: opts.env,
    now: opts.now,
    onReauthenticated: (connectorId) => {
      healthMonitor.clearRecoveryAlert(connectorId, true);
    },
    onDisconnected: (connectorId) => {
      healthMonitor.clearRecoveryAlert(connectorId, false);
      signIn.attempts.disconnected(connectorId);
      opts.onDisconnected?.(connectorId);
    },
    endSignIn: ({ connectorId }) => signIn.sessions.disconnected(connectorId),
  });
  const signIn = createSignIn({
    ...opts.signIn,
    connectorStore,
    tokenStore,
    now,
    allowedOrigins: opts.allowedOrigins,
    localOrigin: opts.localOrigin ?? opts.defaultOrigin,
    noSignIn: (id) => opts.setup?.noSignIn?.(id) ?? null,
    holdFileKey: (id) => setup.holdFileKey(id),
    onConnected: (id) => {
      healthMonitor.clearRecoveryAlert(id, false);
      opts.onConnected?.(id);
    },
  });

  const zoho = createZohoAccount({
    connectorStore, tokenStore, now, sessions: signIn.sessions, fetch: opts.signIn?.fetch ?? ((input, init) => fetch(input, init)), againMs: opts.signIn?.againMs,
  });

  // Older versions stored a made-up account for a tool this computer could not sign in to. Nothing was
  // ever read with one, so the tool is not connected. Its cards and a key in its settings file stay.
  // The key store leaves its stand-in out by itself: Dusk also starts when that store cannot be opened.
  for (const { id, authMode } of connectorStore.listConnectors()) {
    if (String(authMode) !== 'local_demo') continue;
    connectorStore.forgetAccount(id);
    healthMonitor.clearRecoveryAlert(id, false);
  }

  /** An account that has not expired and that the provider still accepts. */
  const linkedAccount = (connectorId: string, commsId?: string): LinkedAccountState => {
    const name = getConnectorCatalogEntry(connectorId)?.name ?? connectorId;
    const generation = connectorStore.getGeneration(connectorId);
    const meta = tokenStore.getTokenMetadata(connectorId, now());
    if (!meta.hasToken) {
      const mode = connectorStore.getConnector(connectorId)?.authMode;
      if (mode === 'gh_cli' || mode === 'settings_file') {
        const via = mode === 'gh_cli' ? 'the GitHub CLI' : `the key in ${connectorId}.env`;
        return { linked: false, account: null, generation, reason: `${name} is connected through ${via}, which ${BRAND.name} uses only to read. Connect it with sign-in to send.` };
      }
      return { linked: false, account: null, generation, reason: `${name} is not connected, so nothing can be sent through it.` };
    }
    if ((meta.authMode === 'api_key' && (connectorId === 'slack' || connectorId === 'missive')) || (meta.authMode === 'remote_oauth' && connectorId === ZOHO_MAIL)) {
      // The delivery step also checks the stored conversation, destination and account generation.
      if (!commsId?.startsWith(`linked:${connectorId}:`)) {
        return { linked: false, account: null, generation, reason: `${name} sends only replies. Open a message in Comms to reply.` };
      }
    } else if (meta.authMode === 'api_key') {
      return { linked: false, account: null, generation, reason: `${name} is connected with a key, which ${BRAND.name} uses only to read. Connect it with sign-in to send.` };
    } else if (meta.authMode === 'remote_oauth') {
      return { linked: false, account: null, generation, reason: `${name} is connected with a sign-in that only reads, so nothing can be sent through it.` };
    }
    if (meta.isExpired) {
      return { linked: false, account: null, generation, reason: `${name}'s session expired. Sign in again first.` };
    }
    // A token that has not expired can still be dead: the provider rejected it, as Slack does with
    // `invalid_auth`, or the last health check failed. Nothing is sent through it until it recovers.
    const state = connectorStore.getConnector(connectorId);
    const blocked = state ? BLOCKED_SEND_STATUSES[state.status] : undefined;
    if (blocked) return { linked: false, account: null, generation, reason: blocked(name) };
    // A new sign-in changes when the account was connected; a refresh does not.
    const connectedAt = state?.connectedAt ?? meta.obtainedAt ?? '';
    return { linked: true, account: `${meta.accountLabel ?? ''}|${connectedAt}`, generation };
  };
  const sendGuard = new OutboundSendGuard({ now: opts.now, linkedAccount });

  const setup = new ConnectorSetup({
    connectorStore,
    tokenStore,
    oauthManager,
    probeTransport,
    now: opts.now,
    leftover: (id) => signIn.sessions.leftover(id),
    zoho,
    ...opts.setup,
  });

  return {
    setup,
    connectorStore,
    tokenStore,
    oauthManager,
    healthMonitor,
    linkedAccount,
    sendGuard,
    signIn,
    zoho,
    endSignIns() {
      oauthManager.endAll();
      signIn.attempts.endAll();
    },
    onConnected: opts.onConnected,
    onRouted: opts.onRouted,
    onChecked: opts.onChecked,
    onNewFile: opts.onNewFile,
    defaultWorkspaceId: opts.defaultWorkspaceId,
    defaultOrigin: opts.defaultOrigin,
  };
}
