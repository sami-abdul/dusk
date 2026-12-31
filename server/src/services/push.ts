import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { BRAND, brandLink } from '@dusk/shared/brand';
import { isFlowCard } from '@dusk/shared/flow';
import { signInOf } from '@dusk/shared/t3-sign-ins';
import { TEST_ALERT_TAG, type AlertRefusal, type AlertSettings, type QuietHoursConfig, type TestAlertResult } from '@dusk/shared/types';
import { compareCardWhen, isNeededTodayOrOverdue, neededTogether, neededWords, remainingItemsOf, whenCardNeeded } from '@dusk/shared/when-needed';
import { isSignIn } from '../collectors/closing-card.js';
import type { Store } from '../db.js';
import { cutText, lineOf } from '../long-texts.js';
import { isQuietAt } from '../onboarding/quiet-hours.js';
import type { LetInAs } from '../own-devices.js';
import { personTimeZone } from '../person-time.js';
import { stands } from '../t3-host/asks.js';
import { linkedSource } from '../t3-host/linked-source.js';
import type { EnvironmentSource, InboxCard, RuntimeConfig } from '../types.js';
import { askDay, askedByDay, askedForItsDay, goesOn } from './alert-days.js';
import { extractDecisionProgress, hashDecisionItem } from './decisions.js';
import { PageAlerts, type Asked } from './page-alerts.js';

/**
 * Who a push service can write to about these alerts, as its standard asks. Apple refuses every alert
 * whose contact is not on a real domain, such as `operator@localhost`, so an iPhone never got one.
 */
export const ALERT_CONTACT = brandLink('source') ?? brandLink('website') ?? 'mailto:alerts@example.com';
/** How long a push service may take over one alert. */
const SEND_TIMEOUT_MS = 10_000;
/** How long the server waits for the push services when it stops. */
const STOP_WAITS_MS = 2_000;
/**
 * Google does not know a browser yet in the first seconds after it signed up, and says that it is gone.
 * So that answer counts only for a browser that signed up longer ago than this.
 */
const NEW_SIGN_UP_MS = 30_000;
/** How soon a test is sent again to a browser that is not known yet. */
const SEND_AGAIN_MS = 1_000;

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/**
 * Where browsers say that their alerts go. The server sends to these names and to no other, so nobody can
 * make it send to an address inside the person's own network. A dot in front stands for every name under
 * it. Any other entry is one whole name.
 */
const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.services.mozilla.com',
  'fcm.googleapis.com',
  '.fcm.googleapis.com',
  // Chromium gives this one unless it is Google's stable Chrome: as Debian ships it, Vivaldi, Chrome Beta.
  // Its source has it in components/push_messaging/push_messaging_constants.cc.
  'jmt17.google.com',
  '.notify.windows.com',
  'web.push.apple.com',
  '.push.apple.com',
  '.push.samsungosp.com',
];

export function isValidPushEndpoint(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || /^(\d+\.){3}\d+$/.test(host) || host.includes(':')) {
      return false;
    }
    return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) =>
      suffix.startsWith('.') ? host.endsWith(suffix) : host === suffix
    );
  } catch {
    return false;
  }
}

const PUSH_SERVICES: readonly (readonly [string, string])[] = [
  ['push.apple.com', 'Apple'],
  ['googleapis.com', 'Google'],
  ['jmt17.google.com', 'Google'],
  ['mozilla.com', 'Mozilla'],
  ['windows.com', 'Microsoft'],
  ['samsungosp.com', 'Samsung'],
];

/** The reason in a push service's answer, or nothing when it is a page or too long to show. */
function answerReason(body: unknown): string {
  let reason: unknown = body;
  try {
    const parsed = JSON.parse(String(body)) as Record<string, unknown> | null;
    reason = parsed?.reason ?? parsed?.message ?? parsed?.error;
  } catch {
    // Not JSON: Google answers in plain words.
  }
  const text = typeof reason === 'string' ? reason.trim() : '';
  return /^[\w .,:'()-]{1,120}$/.test(text) ? text : '';
}

/** Who runs the push service of a browser's address, such as `Apple`, or its host when nobody knows it. */
function pushServiceOf(endpoint: string): string {
  const host = new URL(endpoint).hostname.toLowerCase();
  return PUSH_SERVICES.find(([suffix]) => host === suffix || host.endsWith(`.${suffix}`))?.[1] ?? host;
}

/** What a push service said when it did not take an alert, without the browser's own address. */
export function alertRefusal(endpoint: string, err: unknown, at = new Date()): AlertRefusal {
  const service = pushServiceOf(endpoint);
  const { statusCode, body } = (err ?? {}) as { statusCode?: unknown; body?: unknown };
  const answer = typeof statusCode === 'number' ? `${statusCode} ${answerReason(body)}`.trim() : null;
  return { service, answer, at: at.toISOString() };
}

/** Cards that only list something of a tool, such as a pull request or an issue. No agent waits for an answer to one. */
const LISTED_KINDS: readonly InboxCard['kind'][] = ['linked_item', 'tracker_triage'];

/** Whether a card may alert now. What an agent asks always may, whatever words are in it. */
export function isTier1PushWorthy(
  card: InboxCard & Pick<News, 'day'>,
  nowDate: Date,
  quietHours: QuietHoursConfig
): { shouldSend: boolean; reason: string } {
  if (card.status !== 'open') {
    return { shouldSend: false, reason: 'not_open' };
  }
  if (LISTED_KINDS.includes(card.kind)) {
    return { shouldSend: false, reason: 'non_tier1_kind' };
  }
  // What an agent asks once it is done is low by itself. When its day has come, it stays silent only where the person or a rule wants that.
  const { closingState } = card.metadata ?? {};
  const isLowByItself = closingState === 'DONE' && !card.manualPriorityOverride && !card.appliedRuleIds?.length;
  if (card.priority === 'low' && !(card.day && isLowByItself)) {
    return { shouldSend: false, reason: 'low_priority' };
  }
  // As it comes, an agent that goes on waits only for a sign-in or a grant, whatever a rule says of the card. One that is done waits for nothing.
  if (!card.day && (closingState === 'DONE' || (closingState === 'RUNNING' && card.kind !== 'auth_grant'))) {
    return { shouldSend: false, reason: 'agent_does_not_wait' };
  }
  if (card.kind === 'connector_alert') {
    const checkId = String(card.metadata?.checkId ?? '');
    if (
      checkId &&
      !checkId.startsWith('connector:') &&
      !checkId.startsWith('linked:') &&
      !checkId.startsWith('vault-connector:') &&
      !checkId.startsWith('sub-auth:') &&
      checkId !== 'wattson:updater' &&
      checkId !== 'wattson:logins' &&
      checkId !== 't3:history-reader'
    ) {
      return { shouldSend: false, reason: 'non_connector_or_quota_health' };
    }
  }

  if (card.priority !== 'urgent' && isQuietAt(quietHours, nowDate)) {
    return { shouldSend: false, reason: 'quiet_hours' };
  }
  return { shouldSend: true, reason: 'tier1_alert' };
}

/** What an alert says of a card. Of what an agent asks without stopping it names what it is about: what has come to its day, or the sign-in. */
function alertWords(card: InboxCard & Pick<News, 'day' | 'due'>): { title: string; body: string } {
  const named = !goesOn(card) ? undefined : card.day ? card.due ?? card.items[0] : card.items.find(isSignIn);
  return named ? { title: `${card.threadTitle}: ${named.ask}`, body: named.ask } : { title: card.title, body: card.summary };
}

/** The key of a card's own alert in the push log. A card whose ask changed is a new alert. */
export const pushKey = (card: Pick<InboxCard, 'fingerprint' | 'askCreatedAt'>) => `${card.fingerprint}:${card.askCreatedAt}`;

/** One key per T3 ask, by its machine, thread and ask ID. */
export const askAlias = (environmentId: string, threadId: string, askId: string) => `t3-ask:${environmentId}:${threadId}:${askId}`;

/**
 * One key per T3 ask, whichever reader brought it: this device's history reader or a paired link. An
 * ask alerts once, even when this device is paired with itself and one reader takes over from the other.
 */
export function askPushAlias(card: InboxCard, localEnvironmentId: string): string | null {
  const env = card.metadata?.environment as Partial<EnvironmentSource> | undefined;
  if (env?.signIn) return null;
  const request = card.metadata?.t3RuntimeRequest as { requestId?: unknown } | undefined;
  const environmentId = env ? env.environmentId : localEnvironmentId;
  const threadId = env ? env.threadId : card.threadId;
  const askId = env ? env.askId : card.askMessageId ?? (typeof request?.requestId === 'string' ? request.requestId : signInOf(card)?.id ?? null);
  return environmentId && threadId && askId ? askAlias(environmentId, threadId, askId) : null;
}

/** The key a failed run's alert takes, under T3's ID of the run. */
export const runKey = (environmentId: string, threadId: string, runId: string) => `t3-run:${environmentId}:${threadId}:${runId}`;

/**
 * Every key a card's alert takes in the push log. A card alerts only while none of them is taken. A
 * failed run takes one by its ID, so it alerts once, whether T3's list or the agent's report on the
 * run is seen first.
 */
function alertKeys(card: InboxCard, localEnvironmentId: string): string[] {
  const env = card.metadata?.environment as Partial<EnvironmentSource> | undefined;
  const environmentId = env ? env.environmentId : localEnvironmentId;
  const threadId = env ? env.threadId : card.threadId;
  const runId = env?.runId ?? (typeof card.metadata?.runId === 'string' ? card.metadata.runId : null);
  const run = runId && environmentId && threadId ? runKey(environmentId, threadId, runId) : null;
  return [pushKey(card), askPushAlias(card, localEnvironmentId), run].filter((key) => key !== null);
}

/** The push log also keeps which asks wait for a day, and of which days an alert told. */
const waitsKey = (day: string, key: string) => `waits:${day}:${key}`;
const dayKey = (day: string, key: string) => `day:${day}:${key}`;
/** A card in the words of the question whose day has come. The person has heard of the others on it before. */
function namingDue(card: InboxCard, now: number): InboxCard & Pick<News, 'due'> {
  const { ask } = whenCardNeeded(card, now, personTimeZone() ?? undefined);
  if (!ask) return card;
  const words = card.threadTitle ? `${card.threadTitle}: ${ask.ask}` : ask.ask;
  return { ...card, title: words, summary: ask.ask, due: ask };
}
/**
 * What the person opened again or gave another day themself is no news to them. A later question on the same card is. `asked` are the
 * questions that the alert would be for.
 */
function isKnownSince(card: InboxCard, time: number, asked?: InboxCard['items']): boolean {
  const hashes = asked && new Set(asked.map((item) => hashDecisionItem(item)));
  const moves = Object.values(extractDecisionProgress(card).moved ?? {}).filter(({ itemHash }) => !hashes || hashes.has(itemHash));
  return [card.reopenedAt ?? '', ...moves.map(({ movedAt }) => movedAt)].some((at) => Date.parse(at) >= time);
}

/**
 * A card with what is new about it: what it asks, or that the day has come for which it asks it. `askCreatedAt` is
 * since when that is so, and `keys` are what its alert takes in the push log.
 */
interface News extends InboxCard {
  day?: string;
  /** The question that the alert names. The others stay where they are, for their answers go by their places. */
  due?: InboxCard['items'][number];
  keys: string[];
}

/** So many cards of one day are named in their alert. */
const NAMED = 4;

/** A browser that gets alerts, as the store has it. */
type SignedUpBrowser = ReturnType<Store['listPushSubscriptions']>[number];

/** The rule in front of the API, asked again about a browser it let in before. */
export interface AlertAccess {
  /** Whether it would still be let in, by what is known now. Null while nothing is. */
  still(mark: LetInAs): boolean | null;
  /** Finds out again when that is old. After it, `still` knows. */
  recheck(): Promise<void>;
}

/**
 * The first start of a version whose alerts leave nobody out. Earlier ones sent none for an ask about
 * a pull request, a merge or a deploy, and Apple refused every one of theirs.
 */
const NOBODY_LEFT_OUT_SINCE_KEY = 'alerts_leave_nobody_out_since';
/** The first start of a version that alerts when the day of an ask has come. What was due before it is no news. */
const DAYS_ALERT_SINCE_KEY = 'alerts_on_its_day_since';
/** What there was before the first start of a version that finds more in an agent's closing lines. */
const BEFORE_MORE_FINDS_KEY = 'before_more_finds';
/** What an agent needs stands in a list below this line, where no earlier version read it. */
const LISTED_BELOW = /^[^\w\n]*Needs operator:[^\w\n]*$/im;
/** The cards that alert together with the others of their machine, by their ID. */
const TOGETHER_KEY = 'alerts_together';

const wasAskedBefore = (card: Pick<InboxCard, 'askCreatedAt'>, time: string | null) => time !== null && Date.parse(card.askCreatedAt) < Date.parse(time);

export class PushService {
  private keys: VapidKeys | null = null;
  /** The last alert each browser's push service refused, until one gets through. */
  private readonly refusals = new Map<string, AlertRefusal>();
  private readonly nobodyLeftOutSince: string;
  private readonly daysAlertSince: string;
  /** When an earlier version last looked, or null without one, and its cards that nobody had been told of yet, such as in the quiet hours. */
  private readonly before: { lookedAt: string | null; untold: string[] };
  /** What the push services are asked now, until the answers are noted. */
  private readonly going = new Set<Promise<void>>();
  private isStopped = false;
  /** The open pages, which hear of a card first. */
  readonly openPages = new PageAlerts(
    (card) => this.stillWaits(card), (browser, cards) => this.notifies(browser, cards),
    (computer) => this.devices().filter((sub) => sub.computer === computer).map(({ endpoint }) => endpoint)
  );

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly dataDir: string | null,
    private readonly access: AlertAccess
  ) {
    const firstStart = (key: string, value = () => new Date().toISOString()) => {
      const kept = store.getMeta(key) ?? value();
      store.setMeta(key, kept);
      return kept;
    };
    this.nobodyLeftOutSince = firstStart(NOBODY_LEFT_OUT_SINCE_KEY);
    this.daysAlertSince = firstStart(DAYS_ALERT_SINCE_KEY);
    const isTold = (card: InboxCard) => alertKeys(card, config.t3EnvironmentId).some((key) => store.hasPushBeenSent(key));
    this.before = JSON.parse(firstStart(BEFORE_MORE_FINDS_KEY, () => JSON.stringify({
      lookedAt: store.getMeta('last_synced_at'),
      untold: [...store.listCards('open'), ...store.listCards('snoozed')].filter((card) => !isTold(card)).map(({ id }) => id),
    }))) as PushService['before'];
    this.initVapid();
  }

  private initVapid(): void {
    try {
      // An in-memory inbox should never load or create the persistent installation's keys.
      if (this.dataDir) fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
      const keyFile = this.dataDir && path.join(this.dataDir, 'vapid.json');
      if (keyFile && fs.existsSync(keyFile)) {
        this.keys = JSON.parse(fs.readFileSync(keyFile, 'utf8')) as VapidKeys;
      } else {
        const generated = webpush.generateVAPIDKeys();
        this.keys = { publicKey: generated.publicKey, privateKey: generated.privateKey };
        if (keyFile) fs.writeFileSync(keyFile, JSON.stringify(this.keys, null, 2), { mode: 0o600 });
      }
      webpush.setVapidDetails(ALERT_CONTACT, this.keys.publicKey, this.keys.privateKey);
    } catch (err) {
      console.warn('[push] VAPID init failed:', err);
      this.keys = null;
    }
  }

  getPublicKey(): string | null {
    return this.keys?.publicKey ?? null;
  }

  /** What may alert the person now, and when not. Null where nobody can change it. */
  alertSettings(): AlertSettings | null {
    return null;
  }

  /** When only an urgent card alerts: the hours this copy started with, until the person saves their own. */
  protected quietHours(): QuietHoursConfig {
    return this.config.quietHours;
  }

  /** The browsers that alerts go to: the ones that would still be let in. One not asked about yet counts. */
  private devices() {
    return this.store.listPushSubscriptions()
      .filter(({ letInAs }) => letInAs && this.access.still(letInAs) !== false);
  }

  get deviceCount(): number {
    return this.devices().length;
  }

  /**
   * The browsers that signed up with the access token, before each had a sign-in of its own. They go
   * on so that nobody misses an alert, and are in no list. One that signs in again is no more among them.
   */
  private fromBefore() {
    return this.devices().filter(({ letInAs }) => letInAs?.kind === 'token');
  }

  get oldAlerts(): number {
    return this.fromBefore().length;
  }

  /** Ends them, and says how many there were. */
  endOldAlerts(): number {
    const old = this.fromBefore();
    for (const { endpoint } of old) this.forget(endpoint);
    return old.length;
  }

  /** Finds out again who would be let in, when there is a browser to ask about. */
  async recheck(): Promise<void> {
    if (this.store.listPushSubscriptions().some(({ letInAs }) => letInAs)) await this.access.recheck();
  }

  /** The newest refusal of any browser's push service, or null while every alert gets through. */
  lastRefusal(): AlertRefusal | null {
    return [...this.refusals.values()].sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  }

  /** Whether this browser gets alerts, and why the last one did not reach it. */
  browserStatus(endpoint: string): { known: boolean; refusal: AlertRefusal | null } {
    const known = this.devices().some((sub) => sub.endpoint === endpoint);
    return { known, refusal: known ? this.refusals.get(endpoint) ?? null : null };
  }

  /** Sends no more alerts to this browser. */
  forget(endpoint: string): void {
    this.store.deletePushSubscription(endpoint);
    this.refusals.delete(endpoint);
  }

  /** Sends one alert to one browser. One whose sign-up is gone is forgotten, unless it is `new`. */
  private async deliver(sub: SignedUpBrowser, payload: string): Promise<'sent' | 'gone' | 'new' | AlertRefusal> {
    if (!isValidPushEndpoint(sub.endpoint)) {
      this.forget(sub.endpoint);
      return 'gone';
    }
    try {
      // With less urgency Apple and Google may hold an alert back while a phone or a computer saves power.
      await webpush.sendNotification(sub, payload, { timeout: SEND_TIMEOUT_MS, urgency: 'high' });
      this.refusals.delete(sub.endpoint);
      return 'sent';
    } catch (err: unknown) {
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        const age = Date.now() - Date.parse(sub.createdAt);
        // Below zero, somebody has set the clock back since.
        if (age >= 0 && age < NEW_SIGN_UP_MS) return 'new';
        this.forget(sub.endpoint);
        return 'gone';
      }
      const refusal = alertRefusal(sub.endpoint, err);
      const before = this.refusals.get(sub.endpoint);
      this.refusals.set(sub.endpoint, refusal);
      if (before?.answer !== refusal.answer) {
        console.warn(`[push] ${refusal.service} did not take an alert: ${refusal.answer ?? 'no answer'}`);
      }
      return refusal;
    }
  }

  /** The browsers these cards alert: the ones signed up when one of them came, so a new one gets no old cards. */
  private browsersFor(...cards: readonly Pick<InboxCard, 'kind' | 'askCreatedAt'>[]) {
    if (!this.keys) return [];
    return this.devices().filter((sub) => cards.some((card) => {
      // What was left out until the update stays so while it waits, or all of it rings at once.
      const leftOut = wasAskedBefore(card, this.nobodyLeftOutSince) && (card.kind === 'pr_review' || pushServiceOf(sub.endpoint) === 'Apple');
      return !leftOut && !wasAskedBefore(card, sub.createdAt);
    }));
  }

  /** Whether a notification of these cards goes to this browser. Where the last one was refused, this one probably is too. */
  private notifies(browser: string, cards: readonly Pick<InboxCard, 'kind' | 'askCreatedAt'>[]): boolean {
    return !this.refusals.has(browser) && this.browsersFor(...cards).some(({ endpoint }) => endpoint === browser);
  }

  /** Whether anybody would hear of one of these cards: a browser that gets alerts, or a page that is open. */
  private reachesSomebody(cards: readonly InboxCard[]): boolean {
    return this.browsersFor(...cards).length > 0 || cards.some((card) => this.openPages.hears(card));
  }

  /**
   * Whether an agent asked this in closing lines that an earlier version had read, and that version showed no card
   * for it. A linked machine can have been away until the update. Of what was asked there, that is only what no
   * earlier version read as a question: what an agent asks while it goes on or when it is done, and a list below an
   * empty line.
   */
  private isFoundLate(card: InboxCard): boolean {
    const state = card.metadata?.closingState;
    if (!state || !card.askMessageId || !wasAskedBefore(card, this.before.lookedAt) || this.before.untold.includes(card.id)) return false;
    return !linkedSource(card) || state === 'RUNNING' || state === 'DONE' || LISTED_BELOW.test(card.body);
  }

  /** Whether the person wants alerts for a card like this. */
  protected allows(_card: InboxCard): boolean { return true; }

  /**
   * What the person has not heard yet of a card. An ask for a later day says nothing before that day, and then only
   * where it was seen to wait for it, so that none tells of its day that told of itself the same day.
   */
  private newsOf(card: InboxCard, nowDate: Date): News | null {
    if (card.metadata?.flowAsk && !card.metadata.flowNotice) return null;
    const news = this.newsOfCard(card, nowDate);
    // Use the time of the alert, including that of a day missed while the inbox was away.
    const until = card.metadata?.flowQuietUntil;
    if (news && !(typeof until === 'number' && Date.parse(news.askCreatedAt) <= until)) return news;
    return this.newsOfLaterDay(card, nowDate);
  }

  /** A card that told of what it asks first can ask something else for a later day. That tells of itself on its day, by its own words. */
  private newsOfLaterDay(card: InboxCard, nowDate: Date): News | null {
    const asks = alertKeys(card, this.config.t3EnvironmentId);
    for (const part of askedByDay(card, nowDate.getTime())) {
      const day = askDay(part, nowDate.getTime(), this.quietHours());
      if (!day || day.waits || day.alertsAt > nowDate.getTime() || !asks.some((key) => this.store.hasPushBeenSent(waitsKey(day.names, key)))) continue;
      const keys = asks.map((key) => dayKey(day.names, key));
      const since = Math.max(day.alertsAt, Date.parse(card.askCreatedAt));
      if (typeof card.metadata?.flowQuietUntil === 'number' && since <= card.metadata.flowQuietUntil) continue;
      if (keys.some((key) => this.store.hasPushBeenSent(key)) || isKnownSince(card, since, part.items)) continue;
      return { ...namingDue(part, nowDate.getTime()), askCreatedAt: new Date(since).toISOString(), day: day.names, keys };
    }
    return null;
  }

  private newsOfCard(card: InboxCard, nowDate: Date): News | null {
    const asks = alertKeys(card, this.config.t3EnvironmentId);
    const isTaken = (key: string) => this.store.hasPushBeenSent(key);
    const day = askDay(card, nowDate.getTime(), this.quietHours());
    if (day?.waits) return null;
    const days = day ? asks.map((key) => dayKey(day.names, key)) : [];
    const moves = Object.values(extractDecisionProgress(card).moved ?? {});
    // A computer can sleep from the move on until that day, before a look at the cards noted that this one waits.
    const isMovedTo = ({ day: date, at, movedAt }: (typeof moves)[number]) =>
      (date === day!.names || (at !== null && Date.parse(at) === Date.parse(day!.names))) && Date.parse(movedAt) < day!.alertsAt;
    // Nor may anybody have looked at one that came for a later day while the server was off. What an agent asks in passing is silent as
    // it comes, so there the alert for a later day also goes out when that was due before the ask came.
    const inPassing = goesOn(card);
    const asked = Date.parse(card.askCreatedAt);
    const cameBefore = () => {
      const then = asks.some(isTaken) || moves.length > 0 ? null : askDay(card, asked, this.quietHours());
      return Boolean(inPassing ? then?.isLater : then?.waits) && then!.names === day!.names;
    };
    // A day from before the update is over, also for an ask that no earlier version had shown.
    const sinceUpdate = Math.max(Date.parse(this.daysAlertSince), this.isFoundLate(card) ? Date.parse(this.before.lookedAt!) : 0);
    const wasMissed = () => day!.alertsAt >= sinceUpdate && (moves.some(isMovedTo) || cameBefore());
    if (day && (asks.some((key) => isTaken(waitsKey(day.names, key))) || wasMissed())) {
      const isDue = day.alertsAt <= nowDate.getTime();
      if (isDue || (inPassing && day.isLate)) {
        const since = Math.max(isDue ? day.alertsAt : 0, asked);
        if (days.some(isTaken) || isKnownSince(card, since)) return null;
        const due = askedForItsDay(card, nowDate.getTime());
        // The title of a card is about its first question, which can be for a later day.
        const [first, ...others] = remainingItemsOf(due);
        const isNamed = others.length > 0 && (asks.some(isTaken) || whenCardNeeded(due, nowDate.getTime(), personTimeZone() ?? undefined).ask !== first);
        return { ...(isNamed ? namingDue(due, nowDate.getTime()) : due), askCreatedAt: new Date(since).toISOString(), day: day.names,
          keys: [...days, ...asks.filter((key) => !isTaken(key))] };
      }
      if (!day.isLate) return null;
    }
    if (isKnownSince(card, asked) || this.isFoundLate(card)) return null;
    // One that tells of itself because its day would be too late says nothing more on that day.
    return asks.some(isTaken) ? null : { ...card, keys: day?.isLate ? [...asks, ...days] : asks };
  }

  /** Whether news may go out now: a kind of card that the person wants alerts for, at an hour that is not quiet. */
  private mayGo(news: News, nowDate: Date, quietHours = this.quietHours()): boolean {
    return isTier1PushWorthy(news, nowDate, quietHours).shouldSend && this.allows(news);
  }

  /** Notes that the person knows what a card asks now, because they brought it back or raised it themself. It alerts for the next ask. */
  markTold(card: InboxCard): void {
    this.store.markPushSent(pushKey(card), card.id);
  }

  /**
   * Whether a card still asks what it asked when it was read, for the same day. One that is made anew for each page is not in the store.
   * Once the server stops nobody is told any more, also not by a page, and the next start alerts for it.
   */
  private stillWaits({ id, askCreatedAt, day }: Asked): boolean {
    if (this.isStopped) return false;
    const now = this.store.getCardById(id);
    if (!now) return true;
    const isFor = (asked: InboxCard) => {
      const asks = askDay(asked, Date.now(), this.quietHours());
      return !asks?.waits && (day ? asks?.names === day : now.askCreatedAt === askCreatedAt);
    };
    return now.status === 'open' && (isFor(now) || (day !== undefined && askedByDay(now, Date.now()).some(isFor)));
  }

  /** Whether an alert that arrives now may ring, such as on a computer that slept: not for a card somebody dealt with or moved to a later day, and not in the quiet hours. */
  mayRing(cardId: string, nowDate = new Date()): boolean {
    const card = this.store.getCardById(cardId);
    const quietHours = this.quietHours();
    const dayOf = (asked: InboxCard) => askDay(asked, nowDate.getTime(), quietHours);
    // One question can be due on the evening before while the card still waits for another. An offer without a day is no reason to ring.
    return (!card || (card.status === 'open' && (!dayOf(card)?.waits || askedByDay(card, nowDate.getTime()).some((part) => dayOf(part)?.waits === false)))) &&
      !isQuietAt(quietHours, nowDate);
  }

  /** Whether an alert would go out for this card now, by itself or with the others of its day, without claiming or sending anything. */
  wouldNotify(card: InboxCard, nowDate = new Date(), quietHours = this.quietHours()): boolean {
    const news = this.newsOf(card, nowDate);
    return Boolean(news && this.mayGo(news, nowDate, quietHours) && this.reachesSomebody([news]));
  }

  private grouped(): string[] {
    return JSON.parse(this.store.getMeta(TOGETHER_KEY) ?? '[]') as string[];
  }

  /**
   * Notes that these cards belong to what the agents of a machine asked while it was away, so that all of that
   * makes one alert. It is kept until somebody dealt with them, because the alert can wait for the last of them, for
   * the end of the quiet hours or for a browser that can be reached, also over a restart. One that is snoozed, or put
   * away while its thread waits for something else, comes back.
   */
  bringTogether(cards: readonly InboxCard[]): void {
    const waiting = this.grouped().filter((id) => {
      const card = this.store.getCardById(id);
      return card && (card.status === 'snoozed' || stands(card));
    });
    this.store.setMeta(TOGETHER_KEY, JSON.stringify([...new Set([...waiting, ...cards.map(({ id }) => id)])]));
  }

  /** Those cards of a machine that no alert has told of yet. */
  untold(environmentId: string, nowDate = new Date()): InboxCard[] {
    return this.grouped().flatMap((id) => this.store.getCardById(id) ?? [])
      .filter((card) => card.status === 'open' && linkedSource(card)?.environmentId === environmentId && this.dueOf(card, nowDate));
  }

  /** What a card asks, when it is still to alert of that, now or once the quiet hours are over. */
  private dueOf(card: InboxCard, nowDate: Date): News | null {
    const news = this.newsOf(card, nowDate);
    const isDue = news && !news.day && this.mayGo(news, nowDate, { ...this.quietHours(), enabled: false }) && this.reachesSomebody([news]);
    return isDue ? news : null;
  }

  /** Names the machine whose one alert tells of a card, or null for a card that alerts by itself. */
  toldWith(): (card: InboxCard) => string | null {
    const grouped = new Set(this.grouped());
    // By its ID, since two machines can have one name.
    return (card) => typeof card.metadata?.flowNotice === 'string' ? card.metadata.flowNotice :
      (grouped.has(card.id) && linkedSource(card)?.environmentId) || null;
  }

  /**
   * Splits cards into those that alert by themselves, those of each machine that alert together, and those whose day
   * has come. It notes which ones wait for their day, so that they alert then, also after a restart.
   */
  sortOut(cards: readonly InboxCard[], nowDate = new Date()): { alone: InboxCard[]; together: InboxCard[][]; ofTheDay: InboxCard[] } {
    const machineOf = this.toldWith();
    const quietHours = this.quietHours();
    const alone: InboxCard[] = [];
    const ofTheDay: InboxCard[] = [];
    const machines = new Map<string, InboxCard[]>();
    for (const card of cards) {
      const day = askDay(card, nowDate.getTime(), quietHours);
      const days = askedByDay(card, nowDate.getTime()).map((part) => askDay(part, nowDate.getTime(), quietHours));
      for (const names of new Set([day, ...days].flatMap((one) => (one?.waits ? one.names : [])))) {
        const keys = alertKeys(card, this.config.t3EnvironmentId).map((key) => waitsKey(names, key));
        if (!keys.some((key) => this.store.hasPushBeenSent(key))) for (const key of keys) this.store.markPushSent(key, card.id);
      }
      // The evening before an early deadline can come while another question still waits for later that evening.
      if ((day || days.length > 0) && this.newsOf(card, nowDate)?.day) {
        ofTheDay.push(card);
        continue;
      }
      if (day?.waits) continue;
      const machine = machineOf(card);
      if (!machine) alone.push(card);
      else machines.set(machine, [...(machines.get(machine) ?? []), card]);
    }
    const together = [...machines.values()];
    return { alone: [...alone, ...together.filter(({ length }) => length === 1).flat()], together: together.filter(({ length }) => length > 1), ofTheDay };
  }

  /** One alert for cards that a machine brought at once. The most urgent of them alerts, or else the newest, and says how many there are. */
  async notifyTogether(cards: readonly InboxCard[], nowDate = new Date()): Promise<boolean> {
    // In the quiet hours they wait as one alert too.
    const due = cards.flatMap((card) => this.dueOf(card, nowDate) ?? []).sort((a, b) =>
      Number(b.priority === 'urgent') - Number(a.priority === 'urgent') || Date.parse(b.askCreatedAt) - Date.parse(a.askCreatedAt));
    return due.length > 0 && this.mayGo(due[0], nowDate) && this.send(due, nowDate);
  }

  /** One alert for the cards whose day has come. It names them, and opens the one that stands first in the list. */
  async notifyOfDay(cards: readonly InboxCard[], nowDate = new Date()): Promise<boolean> {
    const when = (card: InboxCard) => whenCardNeeded(card, nowDate.getTime(), personTimeZone() ?? undefined);
    const due = cards.flatMap((card) => this.newsOf(card, nowDate) ?? []).filter((news) => news.day && this.mayGo(news, nowDate)).sort((a, b) =>
      Number(b.priority === 'urgent') - Number(a.priority === 'urgent') || compareCardWhen(when(a), when(b)));
    // What is due early tomorrow is an alert of its own beside one for today.
    const isToday = (card: InboxCard) => isNeededTodayOrOverdue(card, nowDate.getTime(), personTimeZone() ?? undefined);
    const told = await Promise.all([due.filter(isToday), due.filter((card) => !isToday(card))].map((cards) => cards.length > 0 && this.send(cards, nowDate)));
    return told.some(Boolean);
  }

  async notifyForCard(card: InboxCard, nowDate = new Date()): Promise<boolean> {
    const news = this.newsOf(card, nowDate);
    return Boolean(news && !news.day && this.mayGo(news, nowDate)) && this.send([news!], nowDate);
  }

  /**
   * Sends one alert that opens the first of these cards. When there are more, it says how many.
   * The open pages hear of it first: one that the person works in shows the card itself, and its browser gets no
   * notification.
   */
  private async send(cards: readonly News[], nowDate: Date): Promise<boolean> {
    // The caller reads a card again only when `wouldNotify` says yes. When it said no, the card goes
    // with a later sync, also if that changes while this one waits.
    const reachedNobody = !this.reachesSomebody(cards);
    await this.recheck();
    if (this.isStopped || reachedNobody || !this.reachesSomebody(cards)) return false;

    // The same ask can reach the inbox from this device's store and from its paired stream, at the
    // same moment. Only one of them gets the claim.
    const claims = cards.flatMap((one) => {
      const claim = this.store.claimPush(one.keys, one.id);
      return claim ? [{ one, claim }] : [];
    });
    const untold = new Set(claims);
    /** Notes it at the first one who heard, since the server can stop while another push service takes its time. */
    const heard = (told: readonly News[]) => {
      // A note that cannot be written holds up nothing else, and is not tried again and again with an alert each time.
      const now = claims.filter((claimed) => told.includes(claimed.one) && untold.delete(claimed));
      for (const { claim } of now) this.store.settlePush(claim, true);
    };
    try {
      if (claims[0]?.one === cards[0]) await this.tell(claims.map(({ one }) => one), !isQuietAt(this.quietHours(), nowDate), heard);
    } finally {
      // What nobody heard of goes with a later pass.
      for (const { claim } of untold) this.store.settlePush(claim, false);
    }
    return untold.size < claims.length;
  }

  /** Tells the open pages and the browsers of these cards, and says which ones somebody `heard` of. */
  private async tell(cards: readonly News[], mayRing: boolean, heard: (told: readonly News[]) => void): Promise<void> {
    const pages = await this.openPages.tell(cards, mayRing);
    // Somebody can deal with a card while the pages answer.
    const due = cards.filter((one) => this.stillWaits(one));
    if (due.length === 0) return;
    const subs = this.browsersFor(...due);
    const sent = Promise.all(subs.filter(({ endpoint }) => !pages.inUse.has(endpoint)).map(async (sub) => {
      const rings = sub.sound && mayRing && this.openPages.takesTurn(sub.endpoint, due);
      const shown = pages.unsureOf.has(sub.endpoint) ? this.openPages.wordFor(sub.endpoint, due) : undefined;
      const outcome = await this.deliver(sub, this.alertFor(due, !rings, shown));
      if (outcome === 'sent') heard(due);
      else if (rings) this.openPages.givesTurnBack(sub.endpoint, due);
    }));
    // It never fails, since nobody may be waiting for it.
    const noted: Promise<void> = sent.then(() => {}, () => {}).finally(() => this.going.delete(noted));
    this.going.add(noted);
    if (pages.inUse.size > 0 || (subs.length === 0 && pages.answered)) heard(due);
    await sent;
  }

  /** The server stops, and no alert starts any more. */
  stop(): void {
    this.isStopped = true;
  }

  /**
   * Waits until the push services have answered and that is noted. Without the note the next start alerts for the same ask again.
   * One that does not answer holds up nothing for longer than `STOP_WAITS_MS`.
   */
  async settled(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((done) => { timer = setTimeout(done, STOP_WAITS_MS); });
    await Promise.race([Promise.all(this.going), late]);
    clearTimeout(timer);
  }

  /** What a browser is sent. `silent` is always named: Safari on a Mac rings only when it is told not to be, and others ring when it is left out. With `shown` the browser says so once it showed it. */
  private alertFor(cards: readonly News[], silent: boolean, shown?: string): string {
    const [card] = cards;
    const zone = personTimeZone() ?? undefined;
    // What stands in the list of Flow is sent letter by letter
    const line = isFlowCard(card) ? cutText : lineOf;
    const names = cards.slice(0, NAMED).map((one) => (isFlowCard(one) ? cutText : lineOf)(alertWords(one).title, 80));
    const words = alertWords(card);
    const [title, body] =
      cards.length > 1 && card.day ? [`${cards.length} cards need you ${neededTogether(cards, Date.now(), zone)}`.trimEnd(), [...names, ...(cards.length > NAMED ? [`and ${cards.length - NAMED} more`] : [])].join('\n')]
      : cards.length > 1 && card.metadata.flowAsk ? [`${cards.length} questions in Flow`, line(words.body, 180)]
      : cards.length > 1 ? [`${linkedSource(card)?.environmentName}: ${cards.length} cards need you`, lineOf(words.title, 180)]
      : [words.title, line(card.day ? `${neededWords(card, Date.now(), zone)}. ${words.body}` : words.body, 180)];
    return JSON.stringify({
      // A push service refuses an alert of more than about 4,000 bytes.
      title: `${card.priority === 'urgent' ? '[Urgent] ' : ''}${line(title, 180)}`,
      body,
      cardId: card.id,
      // Relative, so each browser opens the card at the address it uses itself.
      url: `/?card=${encodeURIComponent(card.id)}`,
      tag: card.fingerprint,
      silent,
      shown,
    });
  }

  /** Sends a test, again and again while the push service does not know the browser yet. */
  private async deliverTest(sub: SignedUpBrowser, payload: string): Promise<'sent' | 'gone' | AlertRefusal> {
    for (;;) {
      const outcome = await this.deliver(sub, payload);
      if (outcome !== 'new') return outcome;
      await new Promise((done) => setTimeout(done, SEND_AGAIN_MS));
    }
  }

  /** Sends a test to one browser, or to every browser when none is named. */
  async sendTest(endpoint?: string): Promise<TestAlertResult> {
    if (!this.keys) return { sent: 0, failed: 0, refusal: null };
    await this.recheck();
    const subs = this.devices().filter((sub) => endpoint === undefined || sub.endpoint === endpoint);
    const payload = JSON.stringify({
      title: `Test alert from ${BRAND.name}`,
      body: 'Alerts work in this browser. A card that needs you looks like this.',
      url: '/',
      tag: TEST_ALERT_TAG,
      // The page that sent it rings itself, so a person hears what their cards will sound like.
      silent: true,
    });
    const outcomes = await Promise.all(subs.map((sub) => this.deliverTest(sub, payload)));
    const sent = outcomes.filter((outcome) => outcome === 'sent').length;
    const refusal = outcomes.find((outcome): outcome is AlertRefusal => typeof outcome === 'object') ?? null;
    return { sent, failed: outcomes.length - sent, refusal };
  }
}
