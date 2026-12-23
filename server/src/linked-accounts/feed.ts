import type { HealthCheck } from '@dusk/shared/types';
import { classifyStoredCommsItem } from '../collectors/comms.js';
import { fallbackWorkspaceId } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import {
  connectorName,
  linkedHealthCheck,
  linkedItemFingerprint,
  linkedItemCard,
  linkedItemWorkspace,
  readSummary,
  signInAlertCard,
  type NewCard,
} from './cards.js';
import type {
  GhApi,
  LinkedCredential,
  LinkedCredentialSource,
  LinkedHttp,
  LinkedReader,
  LinkedReadResult,
  Renewal,
} from './types.js';
import type { WorkspaceRoute } from '../connectors/types.js';
import { runGhApi } from '../adapters/gh-api.js';
import { jsonHttp } from './ask.js';
import { timedRead } from './timed-read.js';

const MAX_ITEMS_PER_ACCOUNT = 30;
/** The longest every request of one account may take together. */
const ACCOUNT_TIMEOUT_MS = 60_000;
const SLACK_BUDGET_MS = 4_000;
export { runGhApi };

/** How one account's read went, for what is said about it over time. */
export interface ReadReport {
  /** Whether it took in everything the service lists, apart from items it could name and not use. */
  whole: boolean;
  /** Set when items without a name are all that keeps it from being whole. */
  unnamedOnly: boolean;
  /** Whether the service answered at all. */
  reached: boolean;
  /** How long the service asked to be left alone. */
  waitMs?: number;
}

export interface LinkedFeedResult {
  /** Settles once every read behind this result has really stopped, also one that ran out of time. */
  ended?: Promise<unknown>;
  afterStored?: () => void;
  cards: NewCard[];
  comms?: import('../types.js').CommsItem[];
  scanned?: Map<string, string[]>;
  health: HealthCheck[];
  /** How each connector that was read went. One that waits for a new sign-in is not among them. */
  reads: Map<string, ReadReport>;
  alertCards: NewCard[];
  /** Every item read this pass, shown as a card or not. A card whose item is here stays open. */
  seenFingerprints: Set<string>;
  /** Connectors whose stale cards may close: read whole this pass, or no longer linked. */
  settledConnectorIds: Set<string>;
  /** For a settled connector read on one site, the start of that site's item ids. */
  settledScopes: Map<string, string>;
  /** Connectors waiting for a new sign-in now. Any other sign-in card from this feed may close. */
  signInConnectorIds: Set<string>;
  /** The generation each connector read, or raised as waiting, was on when this pass took it. */
  generations: Map<string, number>;
  /**
   * Connectors that were disconnected or linked to another account during the read. Nothing of
   * theirs is published this pass, and their cards, sign-in card included, stay as they were.
   */
  changedConnectorIds: Set<string>;
  /** Fingerprints an earlier version gave items read this pass, by the fingerprint they have now. */
  legacyFingerprints: Map<string, { fingerprint: string; fingerprints?: string[]; url: string }>;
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
  /** Renews a sign-in its service refused. */
  renew?: (connectorId: string) => Promise<Renewal>;
  /** The connector's generation now. Without it, no read counts as changed. */
  generation?: (connectorId: string) => number;
  route: (connectorId: string) => WorkspaceRoute;
  http?: LinkedHttp;
  ghApi?: GhApi;
}

/** The door to every service but the trackers. */
export const fetchLinkedHttp: LinkedHttp = jsonHttp((...args) => fetch(...args));

/** One account's read, stopped when its time is up or the caller no longer wants it. */
function readAccount(
  reader: LinkedReader, cred: LinkedCredential, ctx: Parameters<LinkedReader>[1], limitMs: number | undefined, outer?: AbortSignal
) {
  let reached = false;
  const read = timedRead(
    limitMs ?? (cred.connectorId === 'slack' ? SLACK_BUDGET_MS : ACCOUNT_TIMEOUT_MS),
    (signal) => {
      const until = async <T>(send: () => Promise<T>) => {
        signal.throwIfAborted();
        const answer = await send();
        signal.throwIfAborted();
        reached ||= answer !== null;
        return answer;
      };
      return reader(cred, {
        signal,
        http: (req) => until(() => ctx.http({ ...req, signal })),
        ghApi: (path) => until(() => ctx.ghApi(path, signal)),
      });
    },
    outer
  );
  return { ...read, reached: () => reached };
}

export function refusedSummary(connectorId: string): string {
  return `${connectorName(connectorId)} no longer accepts this sign-in. Sign in again in Settings, Connectors.`;
}

export interface LinkedCollectOptions {
  /** Reads this account alone and says nothing about any other. */
  only?: string;
  /** Stops the read. The result then says it could not be read. */
  signal?: AbortSignal;
  /** The longest one account may take. */
  limitMs?: number;
}

/** What is filed for an account whose read brought nothing, and says why. Its cards stay as they were. */
export function failedFeed(connectorId: string, error: string, reached: boolean, nowIso = new Date().toISOString()): LinkedFeedResult {
  return {
    cards: [], alertCards: [], seenFingerprints: new Set(), settledConnectorIds: new Set(), settledScopes: new Map(),
    signInConnectorIds: new Set(), generations: new Map(), changedConnectorIds: new Set(), legacyFingerprints: new Map(),
    reads: new Map([[connectorId, { whole: false, unnamedOnly: false, reached }]]),
    health: [failedRow(connectorId, error, nowIso)],
  };
}

function failedRow(connectorId: string, error: string, nowIso: string): HealthCheck {
  return linkedHealthCheck(connectorId, 'degraded', `${connectorName(connectorId)} ${error}. Its cards stay as they were.`, nowIso);
}

/**
 * Reads every linked account that has a reader and turns what needs the user into cards. One
 * account's failure never touches another's cards. Nothing here logs a credential or an answer.
 */
export async function collectLinkedAccounts(
  config: Pick<RuntimeConfig, 'workspaces'> & Partial<Pick<RuntimeConfig, 'operatorNames'>>,
  deps: LinkedFeedDeps,
  nowIso = new Date().toISOString(),
  { only, signal, limitMs }: LinkedCollectOptions = {}
): Promise<LinkedFeedResult> {
  const asked = (id: string) => only === undefined || id === only;
  const cards: NewCard[] = [];
  const comms: import('../types.js').CommsItem[] = [];
  const health: HealthCheck[] = [];
  const reports = new Map<string, ReadReport>();
  const alertCards: NewCard[] = [];
  const settled = new Set<string>();
  const settledScopes = new Map<string, string>();
  const scanned = new Map<string, string[]>();
  const seen = new Set<string>();
  const generations = new Map<string, number>();
  const changed = new Set<string>();
  const acknowledgements = new Map<string, () => void>();
  const legacy = new Map<string, { fingerprint: string; fingerprints?: string[]; url: string }>();
  const alertWorkspace = fallbackWorkspaceId(config);
  const ctx = { http: deps.http ?? fetchLinkedHttp, ghApi: deps.ghApi ?? runGhApi };

  const signIn = new Set<string>();
  const raiseSignIn = (connectorId: string, summary: string) => {
    signIn.add(connectorId);
    health.push(linkedHealthCheck(connectorId, 'broken', summary, nowIso));
    alertCards.push(signInAlertCard(connectorId, summary, alertWorkspace, nowIso));
  };

  const waiting = new Map(deps.signInAlerts().filter((a) => asked(a.connectorId)).map((a) => [a.connectorId, a.summary]));
  const waitingGenerations = new Map([...waiting.keys()].flatMap((id) => (deps.generation ? [[id, deps.generation(id)] as const] : [])));
  const creds = deps.credentials.list(only).filter((c) => asked(c.connectorId) && deps.readers[c.connectorId] && !waiting.has(c.connectorId));
  const linkedIds = new Set(creds.map((c) => c.connectorId));

  const ended: Promise<void>[] = [];
  const readOnce = async (cred: LinkedCredential): Promise<{ cred: LinkedCredential; res: LinkedReadResult; reached: boolean }> => {
    const read = readAccount(deps.readers[cred.connectorId], cred, ctx, limitMs, signal);
    ended.push(read.ended);
    try {
      return { cred, res: await read.answer, reached: read.reached() };
    } catch (err) {
      const error = (err as Error).name === 'TimeoutError' ? 'did not answer in time' : 'could not be read';
      return { cred, res: { items: [], error }, reached: read.reached() };
    }
  };
  const reads = await Promise.all(creds.map(async (cred) => {
    const first = await readOnce(cred);
    if (!first.res.authFailed || cred.via !== 'oauth' || !deps.renew) return first;
    // A sign-in can run out during a read. A renewed one gets one more try before anyone is asked.
    const renewal = await deps.renew(cred.connectorId);
    if (renewal === 'later') return { ...first, res: { items: [], error: 'could not be reached' } };
    const renewed = renewal === 'new' ? deps.credentials.list(cred.connectorId).find((c) => c.connectorId === cred.connectorId) : undefined;
    return renewed ? readOnce(renewed) : first;
  }));

  for (const { cred, res, reached } of reads) {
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
    const { cutShort, skippedIds = [], unnamed = 0, waitMs } = res;
    const complete = !res.error && !cutShort;
    reports.set(id, {
      whole: complete && unnamed === 0, unnamedOnly: complete && unnamed > 0 && !res.truncated && !res.scanned, reached, waitMs,
    });
    if (res.error) {
      health.push(failedRow(id, res.error, nowIso));
      continue;
    }
    if (res.afterStored) acknowledgements.set(id, res.afterStored);
    const route = deps.route(id);
    // Slack already bounds channels and history. Cutting that page again can hide an ask.
    const items = id === 'slack' ? res.items : res.items.slice(0, MAX_ITEMS_PER_ACCOUNT);
    let count = 0;
    for (const item of items) {
      // Only the account route may place mail in an isolated workspace. Ignore sender-controlled text.
      const workspace = item.comms
        ? (route.mode === 'selected' ? route.workspaceIds[0] : undefined) ?? alertWorkspace
        : linkedItemWorkspace(config, route, item);
      const card = linkedItemCard(item, workspace, nowIso);
      if (item.comms) {
        const team = config.workspaces.find(ws => ws.id === workspace)?.teamMemberNames;
        const row = { ...item.comms, workspace };
        if (classifyStoredCommsItem(row, config.operatorNames, team).state !== 'needs_reply') continue;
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
      if (item.url) {
        const olds = [item.legacyExternalId, ...(item.legacyExternalIds ?? [])]
          .filter((old): old is string => Boolean(old))
          .map((old) => linkedItemFingerprint({ ...item, externalId: old }))
          .filter((old) => old !== fingerprint);
        if (olds.length) legacy.set(fingerprint, { fingerprint: olds[0], fingerprints: olds, url: item.url });
      }
    }
    for (const externalId of skippedIds) seen.add(linkedItemFingerprint({ connectorId: id, externalId }));
    count += res.items.filter((item) => !item.comms).length - items.filter((item) => !item.comms).length;
    if (res.scope) settledScopes.set(id, res.scope);
    if (res.scanned) scanned.set(id, res.scanned);
    else if (!res.truncated && !cutShort && unnamed === 0) settled.add(id);
    const holds = count === 1 ? '1 item needs you.' : `${count} items need you.`;
    health.push(linkedHealthCheck(
      id, cutShort || unnamed > 0 || skippedIds.length > 0 ? 'degraded' : 'ok', readSummary(connectorName(id), holds, res), nowIso
    ));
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
    ended: Promise.all(ended),
    cards, comms, scanned, health, reads: reports, alertCards, settledConnectorIds: settled, settledScopes, seenFingerprints: seen, signInConnectorIds: signIn,
    generations, changedConnectorIds: changed, legacyFingerprints: legacy,
    afterStored() {
      for (const [id, acknowledge] of acknowledgements) if (!changed.has(id)) acknowledge();
    },
  };
}

/**
 * Takes out of `res` everything read for a connector whose generation moved since its read started:
 * cards, message rows, health, sign-in alerts, and its claim that missing items cleared. The sync
 * calls it again right before it keeps each part, because it waits on other reads in between.
 * Returns the connectors taken out.
 */
export function dropChangedAccounts(res: LinkedFeedResult, generation: (connectorId: string) => number): Set<string> {
  const dropped = new Set<string>();
  for (const [id, gen] of res.generations) if (generation(id) !== gen) dropped.add(id);
  if (!dropped.size) return dropped;
  const ownedBy = (fingerprint: string) => /^linked:([^:]+):/.exec(fingerprint)?.[1] ?? '';
  for (const id of dropped) {
    res.generations.delete(id);
    res.changedConnectorIds.add(id);
    res.settledConnectorIds.delete(id);
    res.settledScopes.delete(id);
    res.signInConnectorIds.delete(id);
    res.scanned?.delete(id);
  }
  res.cards = res.cards.filter((card) => !dropped.has(String(card.metadata.linkedConnectorId ?? '')));
  if (res.comms) res.comms = res.comms.filter((row) => !dropped.has(row.linkedReply?.connectorId ?? ownedBy(row.id)));
  res.health = res.health.filter((h) => !dropped.has(h.id.replace(/^linked:/, '')));
  res.alertCards = res.alertCards.filter((card) => !dropped.has(String(card.metadata.checkId ?? '').replace(/^linked:/, '')));
  for (const fingerprint of [...res.seenFingerprints]) if (dropped.has(ownedBy(fingerprint))) res.seenFingerprints.delete(fingerprint);
  for (const fingerprint of [...res.legacyFingerprints.keys()]) if (dropped.has(ownedBy(fingerprint))) res.legacyFingerprints.delete(fingerprint);
  return dropped;
}
