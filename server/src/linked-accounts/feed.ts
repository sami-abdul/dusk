import { execFile } from 'node:child_process';
import type { HealthCheck } from '@dusk/shared/types';
import type { RuntimeConfig } from '../types.js';
import {
  connectorName,
  linkedHealthCheck,
  linkedItemCard,
  linkedItemWorkspace,
  signInAlertCard,
  type NewCard,
} from './cards.js';
import type {
  GhApi,
  LinkedCredential,
  LinkedCredentialSource,
  LinkedHttp,
  LinkedReader,
} from './types.js';
import type { WorkspaceRoute } from '../connectors/types.js';

const MAX_ITEMS_PER_ACCOUNT = 30;
const READ_TIMEOUT_MS = 10_000;

export interface LinkedFeedResult {
  cards: NewCard[];
  health: HealthCheck[];
  alertCards: NewCard[];
  /** Connectors whose stale cards may close: read whole this pass, or no longer linked. */
  settledConnectorIds: Set<string>;
  /** Connectors waiting for a new sign-in now. Any other sign-in card from this feed may close. */
  signInConnectorIds: Set<string>;
}

export interface LinkedFeedDeps {
  credentials: LinkedCredentialSource;
  /** Readers by connector id. A connector with none is not read here. */
  readers: Readonly<Record<string, LinkedReader>>;
  /** Every connector id the catalog knows, to close cards of accounts no longer linked. */
  knownConnectorIds: readonly string[];
  /** Connectors that wait for a new sign-in, from the connector store's sign-in alerts. */
  signInAlerts: () => { connectorId: string; summary: string }[];
  /** Records that a service refused a credential, so Settings, Connectors shows it too. */
  onAuthFailed?: (connectorId: string, summary: string) => void;
  route: (connectorId: string) => WorkspaceRoute;
  http?: LinkedHttp;
  ghApi?: GhApi;
}

/** Fetch with a time limit and no redirects. The answer's body is JSON or null. */
export const fetchLinkedHttp: LinkedHttp = async (req) => {
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    redirect: 'error',
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
};

/** `gh api <path>` with the GitHub CLI's own sign-in. The token never leaves `gh`. */
export const runGhApi: GhApi = (path) =>
  new Promise((resolve) => {
    execFile(
      'gh',
      ['api', '--include', path],
      { timeout: READ_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (error, stdout) => {
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err && err.code === 'ENOENT') return resolve(null);
        const text = String(stdout);
        const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(text)?.[1] ?? (err ? 500 : 200));
        const split = text.search(/\r?\n\r?\n/);
        let body: unknown = null;
        try {
          body = JSON.parse(split >= 0 ? text.slice(split).trim() : text);
        } catch {
          body = null;
        }
        resolve({ status, body });
      }
    );
  });

function refusedSummary(connectorId: string): string {
  return `${connectorName(connectorId)} no longer accepts this sign-in. Sign in again in Settings, Connectors.`;
}

/**
 * Reads every linked account that has a reader and turns what needs the user into cards. One
 * account's failure never touches another's cards. Nothing here logs a credential or an answer.
 */
export async function collectLinkedAccounts(
  config: Pick<RuntimeConfig, 'workspaces'>,
  deps: LinkedFeedDeps,
  nowIso = new Date().toISOString()
): Promise<LinkedFeedResult> {
  const cards: NewCard[] = [];
  const health: HealthCheck[] = [];
  const alertCards: NewCard[] = [];
  const settled = new Set<string>();
  const alertWorkspace = config.workspaces[1]?.id ?? config.workspaces[0]?.id ?? 'workspace-b';
  const ctx = { http: deps.http ?? fetchLinkedHttp, ghApi: deps.ghApi ?? runGhApi };

  const signIn = new Set<string>();
  const raiseSignIn = (connectorId: string, summary: string) => {
    signIn.add(connectorId);
    health.push(linkedHealthCheck(connectorId, 'broken', summary, nowIso));
    alertCards.push(signInAlertCard(connectorId, summary, alertWorkspace, nowIso));
  };

  const waiting = new Map(deps.signInAlerts().map((a) => [a.connectorId, a.summary]));
  const creds = deps.credentials.list().filter((c) => deps.readers[c.connectorId] && !waiting.has(c.connectorId));
  const linkedIds = new Set(creds.map((c) => c.connectorId));

  const reads = await Promise.all(
    creds.map(async (cred: LinkedCredential) => {
      try {
        return { cred, res: await deps.readers[cred.connectorId](cred, ctx) };
      } catch (err) {
        return { cred, res: { items: [], error: (err as Error).name === 'TimeoutError' ? 'timed out' : 'could not be read' } };
      }
    })
  );

  for (const { cred, res } of reads) {
    const id = cred.connectorId;
    if (res.authFailed) {
      const summary = refusedSummary(id);
      deps.onAuthFailed?.(id, summary);
      raiseSignIn(id, summary);
      continue;
    }
    if (res.error) {
      health.push(linkedHealthCheck(id, 'degraded', `${connectorName(id)} ${res.error}. Its cards stay as they were.`, nowIso));
      continue;
    }
    const route = deps.route(id);
    const items = res.items.slice(0, MAX_ITEMS_PER_ACCOUNT);
    for (const item of items) cards.push(linkedItemCard(item, linkedItemWorkspace(config, route, item), nowIso));
    settled.add(id);
    const count = items.length;
    health.push(
      linkedHealthCheck(id, 'ok', count === 1 ? '1 item needs you.' : `${count} items need you.`, nowIso)
    );
  }

  // Every account waiting for a new sign-in reaches Needs You, read here or by a tracker collector.
  for (const [id, summary] of waiting) raiseSignIn(id, summary);
  // An account that was disconnected or turned off takes its cards with it.
  for (const id of deps.knownConnectorIds) {
    if (deps.readers[id] && !linkedIds.has(id) && !waiting.has(id)) settled.add(id);
  }

  return { cards, health, alertCards, settledConnectorIds: settled, signInConnectorIds: signIn };
}
