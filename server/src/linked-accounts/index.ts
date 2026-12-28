import { emailAddressIn } from '@dusk/shared/comms-people';
import { OAuthPkceError } from '../connectors/oauth-pkce.js';
import { SETUP_SERVICE_ORDER } from '../connectors/api-keys.js';
import { CONNECTOR_CATALOG, getConnectorCatalogEntry } from '../connectors/catalog.js';
import { keptInFile, SignInsClosedError } from '../connectors/closed.js';
import type { ConnectorRouteDeps } from '../connectors/routes.js';
import { ZOHO_MAIL } from '../connectors/zoho/oauth.js';
import { signedInTracker } from '../collectors/signed-in-trackers.js';
import type { LinkedTrackerAccess } from '../collectors/trackers.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import { messageWorkspace } from './cards.js';
import { connectorCredentialSource } from './credentials.js';
import { collectLinkedAccounts, fetchLinkedHttp, refusedSummary, runGhApi, type LinkedCollectOptions, type LinkedFeedResult } from './feed.js';
import { messageReaders, messageServices, refused, type MessageServiceId } from './messages.js';
import { CODE_HOST_READERS, githubHeaders, linearAuthorization } from './readers.js';
import { withSignIns } from './signed-in.js';
import type { GhApi, LinkedCredential, LinkedCredentialSource, LinkedGitHub, LinkedHttp, LinkedHttpResponse, LinkedReader } from './types.js';
import type { WorkspaceRoute } from '../connectors/types.js';
import { zohoReader, type ZohoReaderDeps } from './zoho-mail.js';
import { zohoReading } from './zoho-reading.js';

export * from './types.js';
export * from './cards.js';
export * from './credentials.js';
export * from './feed.js';
export * from './intake.js';
export * from './readers.js';

/** What the account reads ask of linked accounts. */
export interface LinkedAccountsProvider {
  /** Every connector there is, connected or not. One without a reader can still wait for a new sign-in. */
  connectorIds(): readonly string[];
  /** Whether the person connected this account, also when it waits for a new sign-in. */
  linked(connectorId: string): boolean;
  /** Renew expired grants before the readers take their credential snapshots. */
  refreshExpired(only?: string): Promise<void>;
  /** Why the saved keys and sign-ins cannot be opened, and the connected tools whose one is there. Null when they can. */
  closed(): { error: SignInsClosedError; ids: string[] } | null;
  /**
   * Linear and Plane keys from linked accounts, for the tracker collectors, and the GitHub account, for
   * Workstreams. One whose key is in a file that cannot be opened waits, as for a new sign-in.
   */
  trackerAccess(): { linear: LinkedTrackerAccess | null; plane: LinkedTrackerAccess | null; github: LinkedGitHub | null };
  /** A connected chat or mail account, to read what it holds for a look. Null while there is none, or while it waits for a new sign-in. */
  reading(connectorId: MessageServiceId | typeof ZOHO_MAIL): LinkedReading | null;
  /** Reads the linked accounts, or one of them, and returns its cards, health and sign-in alerts. */
  collect(config: Pick<RuntimeConfig, 'workspaces'>, opts?: Pick<LinkedCollectOptions, 'only' | 'signal' | 'onRead'>): Promise<LinkedFeedResult>;
  /**
   * Records that a tracker refused a linked account's key, so it waits for a new sign-in. Given the
   * generation the read started on, it files nothing once the account has changed, and returns false.
   */
  reportRefused(connectorId: string, generation?: number): boolean;
  /** Records that an account answered a read, so a check that failed before says nothing any more. */
  reportRead(connectorId: string, generation: number): void;
  /** Lets the next read of this account ask its service, also when the last one failed a moment ago. */
  askAgain(connectorId: string): void;
  /** The connector's generation now. A read that started on another one belongs to a gone account. */
  generation(connectorId: string): number;
  /** Where every message of this account goes. Null for one whose items are filed one by one. */
  messageWorkspace(connectorId: string, config: Pick<RuntimeConfig, 'workspaces'>): string | null;
  /** The person's addresses in the connected Zoho mailbox, or null while none is connected. */
  ownMail?(): readonly string[] | null;
}

/** An account as a look reads it. It only ever asks, and marks nothing as seen. */
export interface LinkedReading {
  generation: number;
  /** The groups that the person gave the account's messages to. */
  route: WorkspaceRoute;
  /** The person's own addresses and names there. */
  own: { addresses: readonly string[]; names: readonly string[] };
  /** Asks for a path of the service. Fails when the account was disconnected or is another one by now. */
  ask(path: string, signal: AbortSignal, headers?: Record<string, string>): Promise<LinkedHttpResponse>;
  /** Whether the service no longer takes this sign-in. Settings and the inbox then say so, once. */
  isRefused(answer: LinkedHttpResponse): boolean;
  /** Of a Zoho mailbox: the folder of what the person sent, and whether a mail is known to stay unread when its text is read. */
  mailbox?: { sent: string; staysUnread: boolean };
}

export interface LinkedAccountsOptions {
  openMessages?: () => CommsItem[];
  /** The stored mails of the Zoho mailbox, and one of them with its text. */
  storedMail?: Pick<ZohoReaderDeps, 'stored' | 'item'>;
  now?: () => number;
  http?: LinkedHttp;
  ghApi?: GhApi;
  /** More readers by connector id, such as chat and mail. They join the code-host readers. */
  readers?: Readonly<Record<string, LinkedReader>>;
  credentials?: LinkedCredentialSource;
  /** The longest one account's read may take. Tests shorten it. */
  limitMs?: number;
  /** How long a reply can be taken back. Tests shorten it. */
  undoMs?: number;
  /** Known addresses and names of the person, used locally to distinguish To vs Cc on mail. */
  ownIdentity?: () => { addresses: readonly string[]; names: readonly string[] };
}

export function createLinkedAccountsProvider(
  runtime: Pick<ConnectorRouteDeps, 'connectorStore' | 'tokenStore' | 'healthMonitor' | 'oauthManager'> & Partial<Pick<ConnectorRouteDeps, 'signIn' | 'zoho'>>,
  opts: LinkedAccountsOptions = {}
): LinkedAccountsProvider {
  const { signIn, zoho } = runtime;
  const credentials =
    opts.credentials ?? connectorCredentialSource({ connectorStore: runtime.connectorStore, tokenStore: runtime.tokenStore, now: opts.now });
  const ownFor = (id: string) => {
    const conn = runtime.connectorStore.getConnector(id);
    const meta = (conn?.metadata?.me ?? {}) as { name?: string | null; address?: string | null };
    const extra = opts.ownIdentity?.() ?? { addresses: [], names: [] };
    const addresses = [
      ...(meta.address ? [meta.address] : []),
      ...(conn?.accountLabel ? [emailAddressIn(conn.accountLabel) ?? ''] : []),
      ...extra.addresses,
    ].filter(Boolean);
    const names = [
      ...(meta.name ? [meta.name] : []),
      ...extra.names,
    ].filter(Boolean);
    return { addresses, names };
  };
  const readers: Record<string, LinkedReader> = {
    ...(signIn ? withSignIns(CODE_HOST_READERS, signIn) : CODE_HOST_READERS),
    ...messageReaders(id => runtime.connectorStore.getGeneration(id), opts.openMessages, ownFor),
    ...(zoho ? { [ZOHO_MAIL]: zohoReader({
      zoho, stored: () => [], item: () => null, ...opts.storedMail, generation: () => runtime.connectorStore.getGeneration(ZOHO_MAIL),
      names: () => ownFor(ZOHO_MAIL).names, now: opts.now ?? Date.now,
    }) } : {}),
    ...opts.readers,
  };
  const closed: LinkedAccountsProvider['closed'] = () => {
    const error = runtime.tokenStore.closed();
    return error && { error, ids: SETUP_SERVICE_ORDER.filter((id) => keptInFile(runtime.connectorStore.getConnector(id))) };
  };
  /** Whether an account waits for a new sign-in, or for the file its key or sign-in is in. */
  const waits = (connectorId: string) =>
    runtime.connectorStore.getConnector(connectorId)?.status === 'expired' || closed()?.ids.includes(connectorId) === true;
  /** One account's credential. None while the file it is in cannot be opened. */
  const credentialOf = (id: string): LinkedCredential | undefined => {
    try {
      return credentials.list(id).find((one) => one.connectorId === id);
    } catch (err) {
      if (err instanceof SignInsClosedError) return undefined;
      throw err;
    }
  };
  /** A tracker with no key to send: a browser sign-in, or an account that waits for a new one. */
  const withoutKey = (tracker: 'linear' | 'plane', cred: LinkedCredential | undefined): LinkedTrackerAccess | null => {
    if (signIn && cred?.via === 'sign_in' && cred.generation !== undefined) {
      return { generation: cred.generation, signedIn: signedInTracker(signIn, tracker, cred.generation) };
    }
    return waits(tracker) ? { waiting: true, generation: runtime.connectorStore.getGeneration(tracker) } : null;
  };
  const { http = fetchLinkedHttp, ghApi = runGhApi } = opts;
  const attempted = new Map<string, string>();
  const provider: LinkedAccountsProvider = {
    connectorIds: () => CONNECTOR_CATALOG.map((entry) => entry.id),
    linked(connectorId) {
      const status = runtime.connectorStore.getConnector(connectorId)?.status ?? 'disconnected';
      return status !== 'disconnected' && status !== 'disabled';
    },
    async refreshExpired(only) {
      // Refresh before the tracker and messaging readers take their credential snapshots.
      // A missing or rejected refresh token still goes through the sign-in alert path.
      await Promise.all(CONNECTOR_CATALOG.map(async entry => {
        if (only !== undefined && entry.id !== only) return;
        const state = runtime.connectorStore.getConnector(entry.id);
        if (!entry.oauth?.supportsRefresh || state?.authMode !== 'oauth_pkce' ||
            (state.status !== 'connected' && state.status !== 'expired')) return;
        const token = runtime.tokenStore.getToken(entry.id);
        if (token?.refreshToken && token.expiresAt && Date.parse(token.expiresAt) <= (opts.now ?? Date.now)()) {
          // Do not retry a refused grant on every poll. A new sign-in or expiry permits renewal.
          const grant = runtime.connectorStore.getGeneration(entry.id) + ':' + token.expiresAt;
          if (attempted.get(entry.id) === grant) return;
          attempted.set(entry.id, grant);
          try {
            await runtime.oauthManager.refreshToken(entry.id);
          } catch (err) {
            const refused = err instanceof OAuthPkceError &&
              (err.details?.providerError === 'invalid_grant' || err.code === 'SCOPE_ESCALATION');
            if (!refused) attempted.delete(entry.id);
          }
        }
      }));
    },
    closed,
    ownMail() {
      const status = runtime.connectorStore.getConnector(ZOHO_MAIL)?.status;
      return !status || status === 'disconnected' || status === 'disabled' ? null : zoho?.notes()?.own ?? null;
    },
    trackerAccess() {
      const [linear, plane, github] = ['linear', 'plane', 'github'].map(credentialOf);
      const githubRoute = () => runtime.connectorStore.getWorkspaceRoute('github');
      const linearAuth = linearAuthorization(linear);
      return {
        linear: linearAuth ? { authorization: linearAuth, generation: linear?.generation } : withoutKey('linear', linear),
        plane: plane?.token
          ? {
              generation: plane.generation,
              headers: (plane.via === 'oauth'
                ? { Authorization: `Bearer ${plane.token}` }
                : { 'X-API-Key': plane.token }) as Record<string, string>,
              baseUrl: plane.settings.baseUrl,
              workspace: plane.settings.workspace,
            }
          : withoutKey('plane', plane),
        github: github
          ? {
              generation: github.generation,
              route: githubRoute(),
              async ask(query) {
                if (runtime.connectorStore.getGeneration('github') !== github.generation) throw new Error('GitHub was disconnected');
                return github.via === 'gh_cli'
                  ? ghApi('graphql', undefined, query)
                  : http({ url: 'https://api.github.com/graphql', method: 'POST', headers: githubHeaders(github), body: JSON.stringify({ query }) });
              },
            }
          : waits('github') ? { generation: runtime.connectorStore.getGeneration('github'), route: githubRoute() } : null,
      };
    },
    reportRefused(connectorId, generation) {
      const summary = refusedSummary(connectorId);
      if (generation === undefined) {
        runtime.healthMonitor.fileRecoveryAlert(connectorId, 'token_revoked', summary);
        return true;
      }
      return runtime.healthMonitor.fileRecoveryAlertIfCurrent(connectorId, generation, 'token_revoked', summary);
    },
    reading(connectorId) {
      const account = waits(connectorId) ? undefined : credentialOf(connectorId);
      const { token, generation } = account ?? {};
      if (generation === undefined) return null;
      if (connectorId === ZOHO_MAIL) {
        return zoho ? zohoReading(zoho, {
          generation, route: runtime.connectorStore.getWorkspaceRoute(connectorId), own: ownFor(connectorId), report: () => provider.reportRefused(connectorId, generation),
        }) : null;
      }
      if (!token) return null;
      const isSame = () => runtime.connectorStore.getGeneration(connectorId) === generation;
      return {
        generation, route: runtime.connectorStore.getWorkspaceRoute(connectorId), own: ownFor(connectorId),
        async ask(path, signal, headers) {
          if (!isSame()) throw new Error('The account was disconnected');
          const answer = await http({
            url: messageServices[connectorId] + path, method: 'GET', headers: { ...headers, Authorization: `Bearer ${token}` }, signal,
          });
          if (!isSame()) throw new Error('The account was disconnected');
          return answer;
        },
        isRefused(answer) {
          if (!refused(connectorId, answer)) return false;
          provider.reportRefused(connectorId, generation);
          return true;
        },
      };
    },
    reportRead(connectorId, generation) {
      runtime.healthMonitor.clearFailedCheck(connectorId, generation);
    },
    askAgain(connectorId) {
      if (connectorId === ZOHO_MAIL) zoho?.askAgain();
      signIn?.askAgain(connectorId);
    },
    generation(connectorId) {
      return runtime.connectorStore.getGeneration(connectorId);
    },
    messageWorkspace(connectorId, config) {
      if (getConnectorCatalogEntry(connectorId)?.category !== 'client_and_team_comms') return null;
      return messageWorkspace(config, runtime.connectorStore.getWorkspaceRoute(connectorId));
    },
    // Async, so a throw here, such as an unreadable token vault, rejects instead of ending the caller.
    async collect(config, { only, signal, onRead } = {}) {
      // An account connected again since its alert, such as with a new key, no longer waits.
      for (const alert of runtime.healthMonitor.listRecoveryAlertCards()) {
        if (only !== undefined && alert.connectorId !== only) continue;
        const state = runtime.connectorStore.getConnector(alert.connectorId);
        const connectedMs = state?.connectedAt ? Date.parse(state.connectedAt) : NaN;
        if (state?.status === 'connected' && connectedMs > Date.parse(alert.createdAt)) {
          runtime.healthMonitor.clearRecoveryAlert(alert.connectorId, true);
        }
      }
      // Marks tokens that ran out, so their sign-in alerts are current before the read.
      if (only === undefined) runtime.healthMonitor.scanAllConnectors();
      else runtime.healthMonitor.scanConnector(only);
      return collectLinkedAccounts(config, {
        credentials,
        readers,
        knownConnectorIds: CONNECTOR_CATALOG.map((e) => e.id),
        signInAlerts: () =>
          runtime.healthMonitor.listRecoveryAlertCards().map((a) => ({ connectorId: a.connectorId, summary: a.summary })),
        onAuthFailed: (id, summary, generation) => {
          if (generation === undefined) {
            runtime.healthMonitor.fileRecoveryAlert(id, 'token_revoked', summary);
            return true;
          }
          return runtime.healthMonitor.fileRecoveryAlertIfCurrent(id, generation, 'token_revoked', summary);
        },
        generation: (id) => runtime.connectorStore.getGeneration(id),
        route: (id) => runtime.connectorStore.getWorkspaceRoute(id),
        http,
        ghApi,
      }, undefined, { only, signal, onRead, limitMs: opts.limitMs });
    },
  };
  return provider;
}
