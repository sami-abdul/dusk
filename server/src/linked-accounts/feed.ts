import { BRAND } from '@dusk/shared/brand';
import type { HealthCheck } from '@dusk/shared/types';
import { classifyStoredCommsItem, withOwnMessages } from '../collectors/comms.js';
import { namesOf } from '../comms/own-messages.js';
import { alertCard } from '../services/alert-cards.js';
import type { RuntimeConfig } from '../types.js';
import {
  connectorName,
  linkedAccountMark,
  linkedHealthCheck,
  linkedItemFingerprint,
  linkedItemCard,
  linkedItemWorkspace,
  messageWorkspace,
  unreadHealthCheck,
  type NewCard,
} from './cards.js';
import type {
  GhApi,
  LinkedCredential,
  LinkedCredentialSource,
  LinkedHttp,
  LinkedReader,
  LinkedReadFrom,
  OldLinkedCard,
} from './types.js';
import type { WorkspaceRoute } from '../connectors/types.js';
import { runGhApi } from '../adapters/gh-api.js';
import { askedWaitMs } from '../connectors/sign-in/http.js';
import { LESS_OFTEN, lessOftenWords } from '../connectors/sign-in/words.js';
import { timedRead } from './timed-read.js';

export const MAX_ITEMS_PER_ACCOUNT = 30;
/** The longest one request may take, and the longest every request of one account together. */
export const REQUEST_TIMEOUT_MS = 20_000;
const ACCOUNT_TIMEOUT_MS = 60_000;
const SLACK_BUDGET_MS = 4_000;
export { runGhApi };

export interface LinkedFeedResult {
  afterStored?: () => void;
  cards: NewCard[];
  comms?: import('../types.js').CommsItem[];
  scanned?: Map<string, string[]>;
  health: HealthCheck[];
  alertCards: NewCard[];
  /** Every item read this pass, shown as a card or not. A card whose item is here stays open. */
  seenFingerprints: Set<string>;
  /** Connectors whose stale cards may close: read whole this pass, or no longer linked. */
  settledConnectorIds: Set<string>;
  /** Connectors whose stale cards may close once their lists have come like this for a while. */
  unsureConnectorIds: Set<string>;
  /** For a connector read whole this pass, the account and the sites. One no longer linked has none. */
  readFrom: Map<string, LinkedReadFrom>;
  /** Connectors waiting for a new sign-in now. Any other sign-in card from this feed may close. */
  signInConnectorIds: Set<string>;
  /** The generation each connector read, or raised as waiting, was on when this pass took it. */
  generations: Map<string, number>;
  /**
   * Connectors that were disconnected or linked to another account during the read. Nothing of
   * theirs is published this pass, and their cards, sign-in card included, stay as they were.
   */
  changedConnectorIds: Set<string>;
  /** Fingerprints earlier versions gave items read this pass, by the fingerprint they have now, and what tells the item's card. */
  legacyFingerprints: Map<string, OldLinkedCard>;
  /** How the read of each account asked this pass ended. */
  outcomes: Map<string, ReadOutcome>;
}

/** How a read ended, for the tool's own row. */
export interface ReadOutcome {
  /** Whether it brought what waits there. One that had to leave something out did. */
  read: boolean;
  /** What the row says beside the count, or in place of it: what is missing, or why nothing came. */
  words?: string;
  /** How long the service asks to be left alone. */
  waitMs?: number;
}

export interface LinkedFeedDeps {
  credentials: LinkedCredentialSource;
  /** Readers by connector id. A connector with none is not read here. */
  readers: Readonly<Record<string, LinkedReader>>;
  /** Every connector id the catalog knows, to close cards of accounts no longer linked. */
  knownConnectorIds: readonly string[];
  /** Connectors that wait for a new sign-in, from the connector store's sign-in alerts. */
  signInAlerts: () => { connectorId: string; summary: string }[];
  /**
   * Records that a service refused a credential, so Settings, Connectors shows it too. Given the
   * generation the read started on, it files nothing once that has changed, and returns false.
   */
  onAuthFailed?: (connectorId: string, summary: string, generation?: number) => boolean | void;
  /** The connector's generation now. Without it, no read counts as changed. */
  generation?: (connectorId: string) => number;
  route: (connectorId: string) => WorkspaceRoute;
  http?: LinkedHttp;
  ghApi?: GhApi;
}

/** Fetch with a time limit and no redirects. The answer's body is JSON or null. */
export const fetchLinkedHttp: LinkedHttp = async (req) => {
  const limit = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const res = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    redirect: req.reportRedirect ? 'manual' : 'error',
    signal: req.signal ? AbortSignal.any([req.signal, limit]) : limit,
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    if (limit.aborted) throw limit.reason;
    if (req.signal?.aborted) throw req.signal.reason;
    body = null;
  }
  const total = res.headers.get('x-total');
  return {
    status: res.status, body, retryAfterMs: askedWaitMs(res.headers, Date.now(), res.status) ?? undefined,
    total: total && /^\d+$/.test(total) ? Number(total) : undefined,
  };
};

/** One account's read, stopped when its time is up or the caller no longer wants it. */
function readAccount(
  reader: LinkedReader, cred: LinkedCredential, ctx: Parameters<LinkedReader>[1], limitMs: number | undefined, outer?: AbortSignal
) {
  return timedRead(
    limitMs ?? (cred.connectorId === 'slack' ? SLACK_BUDGET_MS : ACCOUNT_TIMEOUT_MS),
    (signal) => reader(cred, {
      signal,
      async http(req) {
        signal.throwIfAborted();
        const result = await ctx.http({ ...req, signal });
        signal.throwIfAborted();
        return result;
      },
      async ghApi(path) {
        signal.throwIfAborted();
        const result = await ctx.ghApi(path, signal);
        signal.throwIfAborted();
        return result;
      },
    }),
    outer
  );
}

export function refusedSummary(connectorId: string): string {
  return `${connectorName(connectorId)} no longer accepts this sign-in. Sign in again in Settings, Tools.`;
}

export interface LinkedCollectOptions {
  /** Reads this account alone and says nothing about any other. */
  only?: string;
  /** Stops the read. The result then says it could not be read. */
  signal?: AbortSignal;
  /** The longest one account may take. */
  limitMs?: number;
  /** Told of each read as it starts. `ended` settles once that read has really stopped, also one that was given up. */
  onRead?: (ended: Promise<void>) => void;
}

/**
 * Reads every linked account that has a reader and turns what needs the user into cards. One
 * account's failure never touches another's cards. Nothing here logs a credential or an answer.
 */
export async function collectLinkedAccounts(
  config: Pick<RuntimeConfig, 'workspaces'> & Partial<Pick<RuntimeConfig, 'operatorNames' | 'operatorEmail' | 'me'>>,
  deps: LinkedFeedDeps,
  nowIso = new Date().toISOString(),
  { only, signal, limitMs, onRead }: LinkedCollectOptions = {}
): Promise<LinkedFeedResult> {
  const asked = (id: string) => only === undefined || id === only;
  const cards: NewCard[] = [];
  const comms: import('../types.js').CommsItem[] = [];
  const health: HealthCheck[] = [];
  const alertCards: NewCard[] = [];
  const settled = new Set<string>();
  const unsure = new Set<string>();
  const readFrom = new Map<string, LinkedReadFrom>();
  const scanned = new Map<string, string[]>();
  const seen = new Set<string>();
  const generations = new Map<string, number>();
  const changed = new Set<string>();
  const acknowledgements = new Map<string, () => void>();
  const legacy = new Map<string, OldLinkedCard>();
  const outcomes = new Map<string, ReadOutcome>();
  const ctx = { http: deps.http ?? fetchLinkedHttp, ghApi: deps.ghApi ?? runGhApi };

  const signIn = new Set<string>();
  const raiseSignIn = (connectorId: string, summary: string) => {
    signIn.add(connectorId);
    const check = linkedHealthCheck(connectorId, 'broken', summary, nowIso);
    health.push(check);
    alertCards.push(alertCard(config, check));
  };

  const waiting = new Map(deps.signInAlerts().filter((a) => asked(a.connectorId)).map((a) => [a.connectorId, a.summary]));
  const waitingGenerations = new Map([...waiting.keys()].flatMap((id) => (deps.generation ? [[id, deps.generation(id)] as const] : [])));
  const creds = deps.credentials.list(only).filter((c) => asked(c.connectorId) && deps.readers[c.connectorId] && !waiting.has(c.connectorId));
  const linkedIds = new Set(creds.map((c) => c.connectorId));

  const reads = await Promise.all(
    creds.map(async (cred: LinkedCredential) => {
      try {
        const read = readAccount(deps.readers[cred.connectorId], cred, ctx, limitMs, signal);
        onRead?.(read.ended);
        return { cred, res: await read.answer };
      } catch (err) {
        return { cred, res: { items: [], error: (err as Error).name === 'TimeoutError' ? 'timed out' : 'could not be read' } };
      }
    })
  );

  for (const { cred, res } of reads) {
    const id = cred.connectorId;
    // The user disconnected or linked another account while this one was read: what it read, or
    // a refusal of its old credential, says nothing about the account linked now.
    if (cred.generation !== undefined && deps.generation && deps.generation(id) !== cred.generation) {
      changed.add(id);
      continue;
    }
    if (cred.generation !== undefined) generations.set(id, cred.generation);
    // A tool this host does not have: nothing to show and nothing to close.
    if (res.unavailable) continue;
    if (res.authFailed) {
      const summary = refusedSummary(id);
      if (deps.onAuthFailed?.(id, summary, cred.generation) === false) {
        changed.add(id);
        generations.delete(id);
        continue;
      }
      raiseSignIn(id, summary);
      continue;
    }
    const why = res.error === LESS_OFTEN ? lessOftenWords(connectorName(id)) : res.why;
    outcomes.set(id, { read: !res.error, words: res.error ? why : res.note, waitMs: res.waitMs });
    if (res.error) {
      health.push({ ...unreadHealthCheck(id, res.error, nowIso), detail: why ?? null });
      continue;
    }
    if (res.afterStored) acknowledgements.set(id, res.afterStored);
    const route = deps.route(id);
    const account = linkedAccountMark(cred);
    // Slack already bounds channels and history. Cutting that page again can hide an ask. A mailbox names each mail that waits.
    const items = id === 'slack' || id === 'zoho-mail' ? res.items : res.items.slice(0, MAX_ITEMS_PER_ACCOUNT);
    let count = 0;
    for (const item of items) {
      const workspace = item.comms ? messageWorkspace(config, route) : linkedItemWorkspace(config, route, item);
      const card = linkedItemCard(item, workspace, nowIso, account);
      if (item.comms) {
        const team = config.workspaces.find(ws => ws.id === workspace)?.teamMemberNames;
        const who = { ...config, operatorNames: config.operatorNames ?? [] };
        const row = withOwnMessages({ ...item.comms, workspace }, who);
        if (classifyStoredCommsItem(row, namesOf(who), team).state !== 'needs_reply') continue;
        seen.add(card.fingerprint);
        comms.push(row);
        card.metadata.commsId = item.comms.id;
        card.body += '\n\n' + item.comms.preview;
        card.items = [];
      }
      cards.push(card);
      count++;
    }
    // Every tracker or code-host item read counts as still open, shown as a card or not. A message
    // counts only while it still waits on a reply. A list the service cut short is no proof that a
    // missing item cleared.
    for (const item of res.items) {
      if (item.comms) continue;
      const fingerprint = linkedItemFingerprint(item);
      seen.add(fingerprint);
      // Without a link nothing tells two sites apart whose addresses differ only in letter case, so
      // only the id that named no site is tried.
      const olds = [item.legacyExternalId, ...(item.url ? item.legacyExternalIds ?? [] : [])]
        .filter((old): old is string => Boolean(old))
        .map((old) => linkedItemFingerprint({ ...item, externalId: old }))
        .filter((old) => old !== fingerprint);
      if (olds.length) legacy.set(fingerprint, { fingerprints: olds, url: item.url, title: `${item.reason}: ${item.title}` });
    }
    for (const externalId of res.keepIds ?? []) seen.add(linkedItemFingerprint({ connectorId: id, externalId }));
    count += res.items.filter((item) => !item.comms).length - items.filter((item) => !item.comms).length;
    if (res.scanned) scanned.set(id, res.scanned);
    else if (!res.truncated) {
      (res.unsure ? unsure : settled).add(id);
      // Only a whole list says that the item of a card the person closed is gone.
      if (!res.unsure) readFrom.set(id, { scope: res.scope, account });
    }
    const summary = count === 1 ? '1 item needs you.' : `${count} items need you.`;
    health.push({ ...linkedHealthCheck(
      id, res.partial ? 'degraded' : 'ok', res.note ? `${summary} ${res.note}` : summary, nowIso,
      // A sign-in is read another way than a key. An account that has its key needs no other.
      `${BRAND.name} tries again by itself.${cred.via === 'sign_in' && id !== 'zoho-mail' ? ` If this stays, connect ${connectorName(id)} with a key.` : ''}`
    ), lastSuccessAt: nowIso });
  }

  // Every account waiting for a new sign-in reaches Needs You, read here or by a tracker collector.
  // One connected again or disconnected during the reads no longer waits, so its sign-in card closes.
  for (const [id, summary] of waiting) {
    const generation = waitingGenerations.get(id);
    if (generation !== undefined && deps.generation && deps.generation(id) !== generation) continue;
    if (generation !== undefined) generations.set(id, generation);
    raiseSignIn(id, summary);
  }
  // An account that was disconnected or turned off takes its cards with it.
  for (const id of deps.knownConnectorIds) {
    if (asked(id) && deps.readers[id] && !linkedIds.has(id) && !waiting.has(id)) settled.add(id);
  }

  return {
    cards, comms, scanned, health, alertCards, settledConnectorIds: settled, unsureConnectorIds: unsure, readFrom,
    seenFingerprints: seen, signInConnectorIds: signIn,
    generations, changedConnectorIds: changed, legacyFingerprints: legacy, outcomes,
    afterStored() {
      for (const [id, acknowledge] of acknowledgements) if (!changed.has(id)) acknowledge();
    },
  };
}
