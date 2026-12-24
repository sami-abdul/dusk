import { alertWords, closesByItself, type AlertInfo } from '@dusk/shared/alerts';
import { isTrackerAuthError } from '../collectors/health.js';
import { fallbackWorkspaceId } from '../config.js';
import type { Store } from '../db.js';
import { wasNotRead } from '../linked-accounts/cards.js';
import type { HealthCheck, InboxCard, RuntimeConfig } from '../types.js';

/** Alerts: which checks need the person, the card each one gets, and when that card closes. */

/** `auth_grant` asks for a new sign-in. `connector_alert` says that something does not work. */
export type AlertKind = 'auth_grant' | 'connector_alert';
export type AlertCard = Omit<InboxCard, 'updatedAt'>;

const transient = /\b(?:429|rate[- ]?limit(?:ed|ing)?|too many requests|quota (?:exhausted|exceeded)|read less often)\b/i;
const login =
  /\b(?:sign[ -]?in|signed[ _-]?out|401|403|unauthori[sz]ed|invalid_grant|re-?auth(?:entication|enticate)?|log[ -]?in\s+(?:expired|required|failed|needed)|session\s+(?:expired|invalid|revoked)|auth(?:entication)?\s+(?:expired|failed|invalid|required)|(?:access|refresh|oauth|api|auth)\s+token\s+(?:expired|invalid|revoked|missing)|cookie\s+(?:expired|invalid|missing))\b/i;

/** Whether a text says that a sign-in ran out or was refused. */
export const asksForSignIn = (text: string) => login.test(text);

/** Whether a text says that a limit was reached. Such a limit ends by itself. */
export const isLimit = (text: string) => transient.test(text);

/** Whether a check is a limit that passes by itself, which is no alert. */
export const passesByItself = (check: HealthCheck) =>
  check.state !== 'broken' && isLimit([check.summary, check.detail].join(' '));

/** A tool the person connected. Its own reads decide when it is broken: at once when it refused, else only after a while. */
export const isOwnTool = (checkId: string) => /^(?:linked:(?!collection$)|connector:(?:linear|plane)$)/.test(checkId);

/** What a check asks of the person, or null when it is no alert, or nobody can tell from its words. */
export function alertKind(check: HealthCheck): AlertKind | null {
  if (check.state === 'ok' || passesByItself(check)) return null;
  const broken = check.state === 'broken';
  if (check.id.startsWith('sub-auth:') || (broken && check.id === 'wattson:logins')) return 'auth_grant';
  if (isOwnTool(check.id)) {
    if (!broken) return null;
    // Its words can say "sign-in" while nothing was refused, as in "does not let this sign-in read".
    const refused = check.id.startsWith('linked:') ? !wasNotRead(check) : isTrackerAuthError(check.summary);
    return refused ? 'auth_grant' : 'connector_alert';
  }
  const evidence = [check.summary, check.detail].join(' ');
  if (asksForSignIn(evidence) && !check.id.startsWith('t3:')) return 'auth_grant';
  if (broken || (check.category === 'connector' &&
      /\b(?:broken|disconnected|unreachable|connection (?:failed|refused)|unable to connect)\b/i.test(evidence))) {
    return 'connector_alert';
  }
  return null;
}

/** The card for one check. Every path that finds the same check broken makes the same card, so it is filed once. */
export function alertCard(
  config: Pick<RuntimeConfig, 'workspaces'>, check: HealthCheck, kind: AlertKind = alertKind(check) ?? 'connector_alert'
): AlertCard {
  const id = `auto-health:${check.id}`;
  const { who, title, line, steps, fix } = alertWords(check, kind === 'auth_grant');
  const alert: AlertInfo = { fix, since: check.lastSuccessAt };
  return {
    id, fingerprint: id, source: 'health', sourceRef: `health:${check.id}`,
    workspace: fallbackWorkspaceId(config),
    kind, priority: 'urgent', basePriority: 'urgent', score: kind === 'auth_grant' ? 116 : 118,
    title, summary: line, body: [line, steps].filter(Boolean).join('\n\n'),
    status: 'open', askCreatedAt: Number.isFinite(Date.parse(check.lastCheckedAt)) ? check.lastCheckedAt : new Date().toISOString(),
    threadId: null, threadLink: null, threadTitle: null, askMessageId: null, dueAt: null,
    sender: who, channel: 'Health', buriedTurns: 0, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
    items: [{ ask: title, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
    appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    metadata: { checkId: check.id, checkName: check.name, alert },
  };
}

/** The alerts of `alerts` whose check still needs the person, each worded from the check as it is now. */
export function immediateHealthCards(
  config: Pick<RuntimeConfig, 'workspaces'>, checks: readonly HealthCheck[], alerts: readonly Pick<InboxCard, 'metadata'>[]
): AlertCard[] {
  const raised = new Set(alerts.map((card) => card.metadata.checkId));
  return checks.flatMap((check) => {
    const kind = raised.has(check.id) ? alertKind(check) : null;
    return kind ? [alertCard(config, check, kind)] : [];
  });
}

const RECOVERED = { resolutionNote: 'recovered_automatically' };

/** Closes the alerts whose check is good again. Returns how many. */
export function resolveRecoveredHealth(store: Store): number {
  const recovered = new Set(store.listHealthChecks().filter((c) => c.state === 'ok').map((c) => c.id));
  const subUpdatedMs = new Map<string, number>();
  for (const sub of store.listSubscriptions()) {
    const key = 'sub-auth:' + sub.name;
    const hasQuotaProof =
      sub.fiveHourPct !== null ||
      sub.sevenDayPct !== null ||
      sub.fiveHourResetsAt !== null ||
      sub.sevenDayResetsAt !== null;
    if ((sub.state === 'can_serve' && sub.canServe) || (sub.state === 'limited' && hasQuotaProof)) {
      recovered.add(key);
      subUpdatedMs.set(key, Date.parse(sub.updatedAt));
    } else {
      recovered.delete(key);
    }
  }
  let count = 0;
  for (const key of recovered) {
    const card = store.getCardById('auto-health:' + key);
    if (!card || card.resolutionNote === RECOVERED.resolutionNote) continue;
    if (subUpdatedMs.has(key)) {
      const observedMs = subUpdatedMs.get(key)!;
      const askMs = Date.parse(card.askCreatedAt);
      if (Number.isFinite(observedMs) && Number.isFinite(askMs) && observedMs < askMs) {
        continue;
      }
    }
    store.updateCardStatus(card.id, 'done', RECOVERED);
    count++;
  }
  return count;
}

/** For how long each source of checks could not be read, by the start of its cards' `sourceRef`, and up to when that was counted. */
const UNREAD_KEY = 'unread_sources_v1';
const DAY_MS = 24 * 3600_000;
/** Passes come twice a minute. A longer time without one is a computer that was off, and says nothing about a source. */
const OFF_MS = 3600_000;
/** How often the count is written down. */
const COUNT_MS = 5 * 60_000;

/**
 * Those of the sources that failed now which nobody could read for a day. What such a source said last
 * counts no more: its program may be gone from this computer, and most alerts have no Done.
 */
export function longUnread(store: Store, failed: readonly string[], nowMs = Date.now()): ReadonlySet<string> {
  const stored = store.getMeta(UNREAD_KEY) ?? '{}';
  let before: Record<string, { ms: number; upTo: number } | undefined> = {};
  try {
    before = JSON.parse(stored) ?? {};
  } catch {
    // Counted from now.
  }
  const unread = Object.fromEntries(failed.map((source) => {
    const known = before[source] ?? { ms: 0, upTo: nowMs };
    const passed = nowMs - known.upTo;
    if (known.ms > DAY_MS || (passed >= 0 && passed < COUNT_MS)) return [source, known];
    return [source, { ms: known.ms + (passed > 0 && passed <= OFF_MS ? passed : 0), upTo: nowMs }];
  }));
  if (JSON.stringify(unread) !== stored) store.setMeta(UNREAD_KEY, JSON.stringify(unread));
  return new Set(failed.filter((source) => unread[source].ms > DAY_MS));
}

/**
 * Closes the alerts whose check is gone: an account that was removed, or a program this computer no
 * longer has. Nobody could close them otherwise, since most alerts have no Done. `keep` names the checks
 * that say nothing now, because their source could not be read or something else closes their card.
 */
export function closeAlertsWithoutCheck(store: Store, keep: (checkId: string) => boolean): void {
  const known = new Set(store.listHealthChecks().map((check) => check.id));
  for (const sub of store.listSubscriptions()) if (sub.state === 'signed_out') known.add(`sub-auth:${sub.name}`);
  for (const card of [...store.listCards('open'), ...store.listCards('snoozed')]) {
    const checkId = card.metadata.checkId;
    if (typeof checkId !== 'string' || !closesByItself(card) || known.has(checkId) || keep(checkId)) continue;
    store.updateCardStatus(card.id, 'done', RECOVERED);
  }
}
