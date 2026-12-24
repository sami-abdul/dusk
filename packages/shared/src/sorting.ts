/**
 * Queue order, urgency, deadlines and the numbers on the navigation badges. Pure functions: the
 * server and the browser have to agree on what is next and how many items need attention.
 */

import type {
  CommsItem, DashboardSnapshot, HealthCheck, InboxCard, MachineHealth, NeedsOperatorItem, RunFailure, SubscriptionStatus, T3Health, TidyingFault,
  Workstream,
} from './types.js';

export type UrgencyLevel = 'urgent' | 'high' | 'normal' | 'low';

export interface DueChipInfo {
  label: string;
  tone: 'overdue' | 'soon' | 'later';
  ms: number | null;
}

export interface OpenCardSection {
  id: 'urgent' | 'due' | 'waiting';
  label: string;
  cards: InboxCard[];
}

/** Extracts the answered decision index map whether stored under `{ askMessageId, items }` or flat. */
export function getAnsweredDecisionMap(
  card: Pick<InboxCard, 'askMessageId' | 'metadata'>
): Record<string, unknown> {
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  if ('items' in obj && obj.items && typeof obj.items === 'object') {
    const storedAskId = typeof obj.askMessageId === 'string' ? obj.askMessageId : null;
    const currentAskId = card.askMessageId ?? null;
    if (storedAskId !== currentAskId) return {};
    return obj.items as Record<string, unknown>;
  }
  return obj;
}

/** Returns only the decision items that have not yet been answered on the current ask. */
export function getRemainingDecisionItems(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>
): InboxCard['items'] {
  const items = Array.isArray(card.items) ? card.items : [];
  if (items.length === 0) return [];
  const answered = getAnsweredDecisionMap(card);
  const hasAnswered = Object.keys(answered).length > 0;
  return items.filter(
    (item, idx) =>
      Boolean(item && typeof item === 'object') && (!hasAnswered || !(String(idx) in answered))
  );
}

type DueCard = Pick<InboxCard, 'dueAt' | 'items'> &
  Partial<Pick<InboxCard, 'askMessageId' | 'metadata' | 'defaultDeadlinePkt'>>;

/** Whether the person moved this item to a day that is still more than a day away. */
export const isPutOff = ({ needed, deadlineAt }: Pick<NeedsOperatorItem, 'needed' | 'deadlineAt'>, nowMs = Date.now()): boolean =>
  needed?.saidBy === 'person' && Date.parse(deadlineAt ?? '') - nowMs > 86_400_000;

/**
 * The open items whose time counts for their card. One that the person moved to a later day says nothing for the others: while
 * one without a day is open, the card waits now.
 */
export function dueItems<Item extends Pick<NeedsOperatorItem, 'needed' | 'deadlineAt' | 'deadlinePkt'>>(open: readonly Item[], nowMs = Date.now()): Item[] {
  const items = open.filter((item) => Boolean(item && typeof item === 'object'));
  const waits = items.some((item) => !isPutOff(item, nowMs) && !item.deadlineAt);
  return waits ? items.filter((item) => !isPutOff(item, nowMs)) : items;
}

/** Use the same clock and its own label for the badge, queue, and rail. */
function effectiveDeadline(card: DueCard, nowMs: number): { ms: number | null; label: string | null } {
  const rawItems = Array.isArray(card.items) ? card.items : [];
  const items = getRemainingDecisionItems({
    askMessageId: card.askMessageId, metadata: card.metadata ?? {}, items: rawItems,
  });
  let ms: number | null = null;
  let label: string | null = null;
  function consider(at: string | null | undefined, pkt: string | null | undefined) {
    const timestamp = at ? Date.parse(at) : NaN;
    if (Number.isFinite(timestamp) && (ms === null || timestamp < ms)) {
      ms = timestamp;
      label = pkt ?? null;
    }
    if (pkt === 'Now' && (ms === null || nowMs < ms)) {
      ms = nowMs;
      label = 'Now';
    }
  }
  // dueAt can be a cached roll-up of an already answered decision.
  if (!rawItems.length) {
    consider(card.dueAt, card.defaultDeadlinePkt);
  } else {
    for (const item of dueItems(items, nowMs)) consider(item.deadlineAt, item.deadlinePkt);
    // Some older cards have a clock only at card level.
    if (
      items.length > 0 &&
      !rawItems.some((item) => Boolean(item && typeof item === 'object' && item.deadlineAt))
    ) {
      consider(card.dueAt, null);
    }
  }
  return { ms, label };
}

export function getNearestDueMs(card: DueCard, nowMs = Date.now()): number | null {
  return effectiveDeadline(card, nowMs).ms;
}

/** How long T3 may take to have an agent go on once the limit that stopped it is over. */
const GOES_ON_WITHIN_MS = 2 * 60_000;

/** Whether a failed run waits for nobody, because T3 has its agent go on by itself once a limit is over. */
export function goesOnByItself(
  { kind, metadata }: Pick<InboxCard, 'kind'> & Partial<Pick<InboxCard, 'metadata'>>, nowMs = Date.now()
): boolean {
  const { goesOn, limitEndsAt } = (metadata?.failure ?? {}) as Partial<RunFailure>;
  return kind === 'failed_run' && Boolean(goesOn && limitEndsAt && nowMs < Date.parse(limitEndsAt) + GOES_ON_WITHIN_MS);
}

/** Cards that offer something and tell of no fault: a plan for tidying, or a machine to connect. Whoever wants none of it may be done with them. */
const OFFERS = new Set<unknown>(['pick-tidying-plan', 'maintenance-plan', 'connect-machine']);
export const isOffer = ({ metadata }: Partial<Pick<InboxCard, 'metadata'>>) => OFFERS.has(metadata?.checkId);

export function getUrgencyLevel(
  card: Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>> & Pick<InboxCard, 'priority' | 'kind' | 'dueAt' | 'items'>,
  nowMs = Date.now()
): UrgencyLevel {
  if (card.priority === 'urgent') {
    return 'urgent';
  }
  const dueMs = getNearestDueMs(card, nowMs);
  if (
    card.priority === 'high' ||
    // A fault stays high, also when a rule lowers everything from its tool.
    (card.kind === 'connector_alert' && !isOffer(card)) ||
    (card.kind === 'failed_run' && !goesOnByItself(card, nowMs)) ||
    (dueMs !== null && dueMs - nowMs <= 6 * 3600 * 1000)
  ) {
    return 'high';
  }
  return card.priority === 'low' ? 'low' : 'normal';
}

function formatDurationCompact(absMs: number): string {
  const mins = Math.max(1, Math.round(absMs / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return `${hrs}h`;
  const days = Math.round(hrs / 24);
  return `${days}d`;
}

interface DueFormatters {
  day: Intl.DateTimeFormat;
  weekday: Intl.DateTimeFormat;
  clock: Intl.DateTimeFormat;
}
const dueFormatters = new Map<string, DueFormatters>();

/** Formatters for one zone. Without a zone they use the zone the code runs in: in a browser, the viewer's. */
function formattersFor(timeZone?: string): DueFormatters {
  const key = timeZone ?? '';
  let found = dueFormatters.get(key);
  if (!found) {
    found = {
      day: new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' }),
      weekday: new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }),
      clock: new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    };
    dueFormatters.set(key, found);
  }
  return found;
}

/** The due chip for a card, with days and times in `timeZone`, the viewer's own zone unless one is named. */
export function formatDueChip(card: DueCard, nowMs = Date.now(), timeZone?: string): DueChipInfo {
  const { ms: dueMs, label } = effectiveDeadline(card, nowMs);
  if (dueMs === null) return { label: 'No deadline', tone: 'later', ms: null };
  const delta = dueMs - nowMs;
  if (delta < 0) return { label: `Overdue ${formatDurationCompact(-delta)}`, tone: 'overdue', ms: dueMs };
  if (delta === 0) return { label: 'Now', tone: 'soon', ms: dueMs };

  // Date-only asks have a sort time, but the operator never specified that clock.
  const dateOnly = label && !/:|\d\s*(?:am|pm)\b/i.test(label);
  const zone = formattersFor(timeZone);
  const today = delta < 86400_000 && zone.day.format(dueMs) === zone.day.format(nowMs);
  const day = today ? 'Today' : dateOnly || delta >= 6 * 86400_000 ? zone.day.format(dueMs) : zone.weekday.format(dueMs);
  return {
    label: dateOnly ? `Due ${day}` : `Due ${day} ${zone.clock.format(dueMs)}`,
    tone: delta <= 86400_000 ? 'soon' : 'later',
    ms: dueMs,
  };
}

export function formatElapsedShort(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };
const SECTION_LABELS = { due: 'Due', urgent: 'Urgent', waiting: 'Waiting' } as const;

function queueSection(card: InboxCard, dueMs: number | null): OpenCardSection['id'] {
  if (dueMs !== null) return 'due';
  return card.priority === 'urgent' ? 'urgent' : 'waiting';
}

export function sortOpenCards(cards: InboxCard[], nowMs = Date.now()): InboxCard[] {
  const ranks = { due: 0, urgent: 1, waiting: 2 };
  return cards.map((card) => {
    const dueMs = getNearestDueMs(card, nowMs);
    const ask = Date.parse(card.askCreatedAt);
    return {
      card, group: ranks[queueSection(card, dueMs)], due: dueMs ?? Infinity,
      priority: PRIORITY_ORDER[card.priority], ask: Number.isFinite(ask) ? ask : Infinity,
    };
  }).sort((a, b) =>
    a.group - b.group || a.due - b.due || a.priority - b.priority || a.ask - b.ask ||
    a.card.id.localeCompare(b.card.id)
  ).map(({ card }) => card);
}

/** Preserve the sorted queue so visible rows and keyboard navigation agree. */
export function groupOpenCards(sortedCards: InboxCard[], nowMs = Date.now()): OpenCardSection[] {
  const sections: OpenCardSection[] = [];
  for (const card of sortedCards) {
    const id = queueSection(card, getNearestDueMs(card, nowMs));
    if (sections.at(-1)?.id !== id) sections.push({ id, label: SECTION_LABELS[id], cards: [] });
    sections.at(-1)!.cards.push(card);
  }
  return sections;
}

export interface WorkstreamBlockingMeta {
  primaryCard: InboxCard | null;
  due: DueChipInfo | null;
}

/** Resolves each thread's highest-priority open blocking card and its matching fulfillment due chip. */
export function getWorkstreamBlockingMap(
  cards: InboxCard[],
  nowMs = Date.now()
): Map<string, WorkstreamBlockingMeta> {
  const byThread = new Map<string, InboxCard[]>();
  for (const card of cards) {
    if (!card || card.status !== 'open' || !card.threadId) continue;
    const list = byThread.get(card.threadId);
    if (list) list.push(card);
    else byThread.set(card.threadId, [card]);
  }
  const result = new Map<string, WorkstreamBlockingMeta>();
  for (const [threadId, threadCards] of byThread) {
    const primaryCard = sortOpenCards(threadCards, nowMs)[0] ?? null;
    result.set(threadId, {
      primaryCard,
      due: primaryCard ? formatDueChip(primaryCard, nowMs) : null,
    });
  }
  return result;
}

/**
 * Sorts `Blocked on you` workstreams in the exact same deadline priority order as `Needs you`:
 * overdue -> now -> future -> undated (urgent/failed before waiting), older-first tie-break.
 */
export function sortBlockedWorkstreams(
  workstreams: Workstream[],
  cards: InboxCard[],
  nowMs = Date.now()
): Workstream[] {
  const blockingByThread = getWorkstreamBlockingMap(cards, nowMs);
  const ranks = { due: 0, urgent: 1, waiting: 2 };
  return workstreams
    .map((ws) => {
      const primary = blockingByThread.get(ws.threadId)?.primaryCard ?? null;
      const dueMs = primary ? getNearestDueMs(primary, nowMs) : null;
      const group =
        dueMs !== null
          ? ranks.due
          : primary?.priority === 'urgent' || ws.status === 'failed'
            ? ranks.urgent
            : ranks.waiting;
      const priority = primary
        ? PRIORITY_ORDER[primary.priority]
        : ws.status === 'failed'
          ? PRIORITY_ORDER.urgent
          : PRIORITY_ORDER.normal;
      const failedRank = ws.status === 'failed' ? 0 : 1;
      const rawTime = primary ? Date.parse(primary.askCreatedAt) : Date.parse(ws.lastActivityAt);
      const ask = Number.isFinite(rawTime) ? rawTime : Infinity;
      return { ws, group, due: dueMs ?? Infinity, priority, failedRank, ask };
    })
    .sort(
      (a, b) =>
        a.group - b.group ||
        a.due - b.due ||
        a.priority - b.priority ||
        a.ask - b.ask ||
        a.failedRank - b.failedRank ||
        a.ws.id.localeCompare(b.ws.id)
    )
    .map(({ ws }) => ws);
}

// ---- People waiting on the operator ----

/**
 * The one rule behind the Comms rail badge, the server count and the default "Waiting on you"
 * tab: a real person wrote last and no reply has gone out. The collector decides who counts as
 * a real person (not a bot, a bulk sender, a closing "thanks", or a call record).
 */
export function isWaitingOnOperator(item: Pick<CommsItem, 'direction' | 'state'>): boolean {
  return item.direction === 'inbound' && item.state === 'needs_reply';
}

/** A drafted outbound message that still needs the operator to send and confirm it. */
export function isPendingDraft(item: Pick<CommsItem, 'direction' | 'state'>): boolean {
  return item.direction === 'outbound_draft' && item.state === 'pending_review';
}

// ---- Navigation badges ----

export type BadgeTone = 'crimson' | 'amber' | 'cobalt';

export type HealthSeverity = 'urgent' | 'high' | 'ok';

/**
 * What is wrong with T3, one entry for each thing the person can do something about: it is not
 * connected, it runs another profile, it does not answer on this computer, or a machine must be
 * connected again. Another machine that is only offline is no fault: a laptop that sleeps is normal.
 */
export type T3Fault =
  | { kind: 'missing' | 'other_profile' }
  | { kind: 'silent' | 'refused'; machine: MachineHealth };

export function t3Faults(t3: T3Health | undefined): T3Fault[] {
  if (!t3) return [];
  const faults: T3Fault[] = [];
  // With another profile this computer's own machine cannot answer, and none may be left.
  if (t3.otherProfile) faults.push({ kind: 'other_profile' });
  else if (t3.state === 'missing') faults.push({ kind: 'missing' });
  for (const machine of t3.machines) {
    if (machine.thisDevice && (t3.otherProfile || !machine.silent)) continue;
    if (machine.state === 'refused') faults.push({ kind: 'refused', machine });
    // With its history read, its threads still show. None can be answered until it is back.
    else if (machine.thisDevice) faults.push({ kind: 'silent', machine });
  }
  return faults;
}

export interface ActionableHealthSummary {
  /** What is wrong with T3 (critical). */
  t3Faults: T3Fault[];
  /** Connectors in `broken` state (critical). */
  faultyConnectors: HealthCheck[];
  /** Connectors in `degraded` state (warning). */
  degradedConnectors: HealthCheck[];
  /** Connectors in `unknown` / unchecked state (warning). */
  unknownConnectors: HealthCheck[];
  /** Combined degraded + unknown connectors. */
  nonOkConnectors: HealthCheck[];
  /** Broken subscription auth health checks (`sub-auth:*` or aggregate `wattson:logins`). */
  reauthChecks: HealthCheck[];
  /** Signed-out subscriptions not already represented by a specific `sub-auth:*` check. */
  signedOutSubscriptions: SubscriptionStatus[];
  /** The plan picked for tidying while it cannot run (warning), unless its account is among the signed-out ones. */
  tidyingFault: TidyingFault | null;
  /** Severe issue count: T3 faults + broken connectors + re-auth checks + uncovered signed-out accounts. */
  criticalCount: number;
  /** Warning issue count: degraded connectors + unknown connectors + the plan for tidying. */
  warningCount: number;
  /** Exact total count of issues visible on the Health view banner and Health left-rail badge. */
  count: number;
  /** Severity matching the Health banner: 'urgent' (crimson), 'high' (amber), or 'ok' (hidden). */
  severity: HealthSeverity;
  /** Left-rail badge tone: 'crimson' for urgent, 'amber' for high/ok. */
  tone: BadgeTone;
  /** Labels for critical alerts only (T3, broken connectors, signed-out accounts). */
  criticalLabels: string[];
  /** Labels for every issue counted on the Health view (critical first, then degraded/unknown). */
  labels: string[];
}

/** The row of a signed-out plan that T3 on a machine told of. The plans of the operator's own kit go by their name. */
const FROM_T3 = 'sub-auth:@';
export const planCheckId = (machine: string, plan: string) => `${FROM_T3}${machine}/${plan}`;
/** The machine such a row is about, by its ID. Null for any other row. */
export const planMachine = (checkId: string): string | null =>
  checkId.startsWith(FROM_T3) ? checkId.slice(FROM_T3.length).split('/')[0] : null;

export function isActionableHealthCheck(
  check: Pick<HealthCheck, 'id' | 'category' | 'state'>
): boolean {
  if (check.state !== 'broken') return false;
  if (check.category === 'connector') return true;
  if (check.id.startsWith('sub-auth:') || check.id === 'wattson:logins') return true;
  return false;
}

export function isNonOkConnectorCheck(
  check: Pick<HealthCheck, 'category' | 'state'>
): boolean {
  return (
    check.category === 'connector' &&
    (check.state === 'degraded' || check.state === 'unknown')
  );
}

/** Whether an error text says that a service refused the key or the sign-in. */
export function isTrackerAuthError(errorMsg: string | null | undefined): boolean {
  if (!errorMsg) return false;
  return /\b(?:http\s*(?:401|403)|status\s*(?:401|403)|unauthorized|forbidden|invalid\s+(?:api\s+)?(?:key|token)|(?:token|key|session)\s+expired|revoked|authentication\s+failed|bad\s+credentials)\b/i.test(
    errorMsg
  );
}

/**
 * Single source of truth shared by the list on Health, its left-rail badge and the strip:
 * - Critical (`urgent` / crimson): what is wrong with T3 + broken connectors + signed-out accounts
 *   (deduplicated against `sub-auth:*` and aggregate `wattson:logins`).
 * - Warning (`high` / amber): degraded connectors + unknown/unchecked connectors + the plan picked for
 *   tidying while it cannot run.
 * - Other quota-limited subscriptions (`state === 'limited'`) and host/fleet notes never raise Health.
 * - Count is 0 (badge hidden) only when every connector is confirmed `ok` and all accounts signed in.
 */
export function getActionableHealthSummary(
  snapshot: Pick<DashboardSnapshot, 'health' | 'subscriptions' | 't3' | 'tidyingFault'> | null
): ActionableHealthSummary {
  if (!snapshot) {
    return {
      t3Faults: [],
      faultyConnectors: [],
      degradedConnectors: [],
      unknownConnectors: [],
      nonOkConnectors: [],
      reauthChecks: [],
      signedOutSubscriptions: [],
      tidyingFault: null,
      criticalCount: 0,
      warningCount: 0,
      count: 0,
      severity: 'ok',
      tone: 'amber',
      criticalLabels: [],
      labels: [],
    };
  }

  const faultyConnectors: HealthCheck[] = [];
  const degradedConnectors: HealthCheck[] = [];
  const unknownConnectors: HealthCheck[] = [];
  const rawReauthChecks: HealthCheck[] = [];

  for (const h of snapshot.health) {
    if (isActionableHealthCheck(h)) {
      if (h.id.startsWith('sub-auth:') || h.id === 'wattson:logins') {
        rawReauthChecks.push(h);
      } else {
        faultyConnectors.push(h);
      }
      continue;
    }
    if (h.category === 'connector') {
      if (h.state === 'degraded') degradedConnectors.push(h);
      else if (h.state === 'unknown') unknownConnectors.push(h);
    }
  }

  // `wattson:logins` is about this computer, so a plan that T3 on another machine told of does not stand for it.
  const hasSpecificSubAuth = rawReauthChecks.some((h) => h.id.startsWith('sub-auth:') && !planMachine(h.id));
  const reauthChecks = hasSpecificSubAuth
    ? rawReauthChecks.filter((h) => h.id !== 'wattson:logins')
    : rawReauthChecks;
  const identifiedSignedOut = snapshot.subscriptions.filter(
    (s) =>
      s.state === 'signed_out' &&
      !reauthChecks.some((h) => h.id === `sub-auth:${s.name}`)
  );
  // Keep aggregate wattson:logins only when no individual signed-out account can be identified
  const effectiveReauthChecks =
    identifiedSignedOut.length > 0
      ? reauthChecks.filter((h) => h.id !== 'wattson:logins')
      : reauthChecks;
  const signedOutSubscriptions = identifiedSignedOut;

  const faults = t3Faults(snapshot.t3);
  const nonOkConnectors = [...degradedConnectors, ...unknownConnectors];
  const { tidyingFault = null } = snapshot;
  const picked = tidyingFault?.plan?.providerInstanceId ?? '';
  const account = snapshot.subscriptions.find((s) => s.providerId === picked);
  const here = snapshot.t3?.machines.find((machine) => machine.thisDevice)?.id ?? '';
  const rows = new Set([planCheckId(here, picked), ...(account ? [`sub-auth:${account.name}`] : [])]);
  const accountListed = (account !== undefined && signedOutSubscriptions.includes(account)) ||
    effectiveReauthChecks.some((h) => rows.has(h.id));
  const tidying = accountListed ? null : tidyingFault;
  const criticalCount =
    faults.length + effectiveReauthChecks.length + faultyConnectors.length + signedOutSubscriptions.length;
  const warningCount = nonOkConnectors.length + (tidying ? 1 : 0);
  const count = criticalCount + warningCount;
  const severity: HealthSeverity =
    criticalCount > 0 ? 'urgent' : warningCount > 0 ? 'high' : 'ok';
  const tone: BadgeTone = criticalCount > 0 ? 'crimson' : 'amber';

  const criticalLabels = [
    ...faults.map((fault) => ('machine' in fault ? fault.machine.name : 'T3')),
    ...effectiveReauthChecks.map((h) => h.name),
    ...faultyConnectors.map((h) => h.name),
    ...signedOutSubscriptions.map((s) => `${s.name} needs sign-in`),
  ];
  const labels = [
    ...criticalLabels,
    ...degradedConnectors.map((h) => `${h.name} (degraded)`),
    ...unknownConnectors.map((h) => `${h.name} (unchecked)`),
    ...(tidying ? ['Tidying'] : []),
  ];

  return {
    t3Faults: faults,
    faultyConnectors,
    degradedConnectors,
    unknownConnectors,
    nonOkConnectors,
    reauthChecks: effectiveReauthChecks,
    signedOutSubscriptions,
    tidyingFault: tidying,
    criticalCount,
    warningCount,
    count,
    severity,
    tone,
    criticalLabels,
    labels,
  };
}

export function isSnapshotStale(
  syncedAt: string | null | undefined,
  nowMs = Date.now(),
  thresholdMs = 5 * 60_000
): boolean {
  if (!syncedAt) return true;
  const ms = Date.parse(syncedAt);
  if (!Number.isFinite(ms) || ms <= 0) return true;
  return nowMs - ms > thresholdMs;
}
