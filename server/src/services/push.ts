import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { BRAND, brandLink } from '@dusk/shared/brand';
import { signInOf } from '@dusk/shared/t3-sign-ins';
import { TEST_ALERT_TAG, type AlertRefusal, type AlertSettings, type QuietHoursConfig, type TestAlertResult } from '@dusk/shared/types';
import { isSignIn } from '../collectors/closing-card.js';
import type { Store } from '../db.js';
import { lineOf } from '../long-texts.js';
import { isQuietAt } from '../onboarding/quiet-hours.js';
import type { LetInAs } from '../own-devices.js';
import { stands } from '../t3-host/asks.js';
import { linkedSource } from '../t3-host/linked-source.js';
import type { EnvironmentSource, InboxCard, RuntimeConfig } from '../types.js';
import { PageAlerts } from './page-alerts.js';

/**
 * Who a push service can write to about these alerts, as its standard asks. Apple refuses every alert
 * whose contact is not on a real domain, such as `operator@localhost`, so an iPhone never got one.
 */
export const ALERT_CONTACT = brandLink('source') ?? brandLink('website') ?? 'mailto:alerts@example.com';
/** How long a push service may take over one alert. */
const SEND_TIMEOUT_MS = 10_000;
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
  card: InboxCard,
  nowDate: Date,
  quietHours: QuietHoursConfig
): { shouldSend: boolean; reason: string } {
  if (card.status !== 'open') {
    return { shouldSend: false, reason: 'not_open' };
  }
  if (LISTED_KINDS.includes(card.kind)) {
    return { shouldSend: false, reason: 'non_tier1_kind' };
  }
  if (card.priority === 'low') {
    return { shouldSend: false, reason: 'low_priority' };
  }
  // An agent that goes on waits only for a sign-in or a grant, whatever a rule says of the card. One that is done waits for nothing.
  const { closingState } = card.metadata ?? {};
  if (closingState === 'DONE' || (closingState === 'RUNNING' && card.kind !== 'auth_grant')) {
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

/** What an alert says of a card. An agent that goes on waits only for the sign-in among its questions. */
function alertWords(card: InboxCard): { title: string; body: string } {
  const signIn = card.metadata?.closingState === 'RUNNING' ? card.items.find(isSignIn) : undefined;
  return signIn ? { title: `${card.threadTitle}: ${signIn.ask}`, body: signIn.ask } : { title: card.title, body: card.summary };
}

/** The key of a card's own alert in the push log. A card whose ask changed is a new alert. */
export const pushKey = (card: Pick<InboxCard, 'fingerprint' | 'askCreatedAt'>) => `${card.fingerprint}:${card.askCreatedAt}`;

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
  return environmentId && threadId && askId ? `t3-ask:${environmentId}:${threadId}:${askId}` : null;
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
  const run = env?.runId && env.environmentId && env.threadId ? runKey(env.environmentId, env.threadId, env.runId) : null;
  return [pushKey(card), askPushAlias(card, localEnvironmentId), run].filter((key) => key !== null);
}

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
/** What there was before the first start of a version that finds more in an agent's closing lines. */
const BEFORE_MORE_FINDS_KEY = 'before_more_finds';
/** What an agent needs stands in a list below this line, where no earlier version read it. */
const LISTED_BELOW = /^[^\w\n]*Needs operator:[^\w\n]*$/im;
/** The cards that alert together with the others of their machine, by their ID. */
const TOGETHER_KEY = 'alerts_together';

const cameBefore = (card: Pick<InboxCard, 'askCreatedAt'>, time: string | null) => time !== null && Date.parse(card.askCreatedAt) < Date.parse(time);

export class PushService {
  private keys: VapidKeys | null = null;
  /** The last alert each browser's push service refused, until one gets through. */
  private readonly refusals = new Map<string, AlertRefusal>();
  private readonly nobodyLeftOutSince: string;
  /** When an earlier version last looked, or null without one, and its cards that nobody had been told of yet, such as in the quiet hours. */
  private readonly before: { lookedAt: string | null; untold: string[] };
  /** The open pages, which hear of a card first. */
  readonly openPages = new PageAlerts((card) => this.stillWaits(card), (browser, cards) => this.notifies(browser, cards));

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly dataDir: string | null,
    private readonly access: AlertAccess
  ) {
    const atFirstStart = (key: string, value: () => string) => {
      const kept = store.getMeta(key) ?? value();
      store.setMeta(key, kept);
      return kept;
    };
    this.nobodyLeftOutSince = atFirstStart(NOBODY_LEFT_OUT_SINCE_KEY, () => new Date().toISOString());
    this.before = JSON.parse(atFirstStart(BEFORE_MORE_FINDS_KEY, () => JSON.stringify({
      lookedAt: store.getMeta('last_synced_at'),
      untold: [...store.listCards('open'), ...store.listCards('snoozed')].filter((card) => !this.isTold(card)).map(({ id }) => id),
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
      const leftOut = cameBefore(card, this.nobodyLeftOutSince) && (card.kind === 'pr_review' || pushServiceOf(sub.endpoint) === 'Apple');
      return !leftOut && !cameBefore(card, sub.createdAt);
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
    if (!state || !card.askMessageId || !cameBefore(card, this.before.lookedAt) || this.before.untold.includes(card.id)) return false;
    return !linkedSource(card) || state === 'RUNNING' || state === 'DONE' || LISTED_BELOW.test(card.body);
  }

  /** Whether the person wants alerts for a card like this. */
  protected allows(_card: InboxCard): boolean { return true; }

  /** Whether somebody was told of what a card asks. */
  private isTold(card: InboxCard): boolean {
    return alertKeys(card, this.config.t3EnvironmentId).some((key) => this.store.hasPushBeenSent(key));
  }

  /** Whether nobody heard yet of what a card asks. What the person opened again themself is no news to them, and neither is what an update finds. */
  private isNews(card: InboxCard): boolean {
    if (card.reopenedAt && Date.parse(card.reopenedAt) >= Date.parse(card.askCreatedAt)) return false;
    return !this.isTold(card) && !this.isFoundLate(card);
  }

  /** Notes that the person knows what a card asks now, because they brought it back or raised it themself. It alerts for the next ask. */
  markTold(card: InboxCard): void {
    this.store.markPushSent(pushKey(card), card.id);
  }

  /** Whether a card still asks what it asked when it was read. One that is made anew for each page is not in the store. */
  private stillWaits({ id, askCreatedAt }: Pick<InboxCard, 'id' | 'askCreatedAt'>): boolean {
    const now = this.store.getCardById(id);
    return !now || (now.status === 'open' && now.askCreatedAt === askCreatedAt);
  }

  /** Whether an alert that arrives now may ring, such as on a computer that slept: not for a card somebody dealt with, and not in the quiet hours. */
  mayRing(cardId: string, nowDate = new Date()): boolean {
    const card = this.store.getCardById(cardId);
    return (!card || card.status === 'open') && !isQuietAt(this.quietHours(), nowDate);
  }

  /** Whether `notifyForCard` would send for this card now, without claiming or sending anything. */
  wouldNotify(card: InboxCard, nowDate = new Date(), quietHours = this.quietHours()): boolean {
    if (!this.allows(card)) return false;
    if (!isTier1PushWorthy(card, nowDate, quietHours).shouldSend) return false;
    return this.isNews(card) && this.reachesSomebody([card]);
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
      .filter((card) => card.status === 'open' && linkedSource(card)?.environmentId === environmentId && this.isDue(card, nowDate));
  }

  /** Whether a card is still to alert, now or once the quiet hours are over. */
  private isDue(card: InboxCard, nowDate: Date): boolean {
    return this.wouldNotify(card, nowDate, { ...this.quietHours(), enabled: false });
  }

  /** Names the machine whose one alert tells of a card, or null for a card that alerts by itself. */
  toldWith(): (card: InboxCard) => string | null {
    const grouped = new Set(this.grouped());
    // By its ID, since two machines can have one name.
    return (card) => (grouped.has(card.id) && linkedSource(card)?.environmentId) || null;
  }

  /** Splits cards into those that alert by themselves and those of each machine that alert together. */
  sortOut(cards: readonly InboxCard[]): { alone: InboxCard[]; together: InboxCard[][] } {
    const machineOf = this.toldWith();
    const alone: InboxCard[] = [];
    const machines = new Map<string, InboxCard[]>();
    for (const card of cards) {
      const machine = machineOf(card);
      if (!machine) alone.push(card);
      else machines.set(machine, [...(machines.get(machine) ?? []), card]);
    }
    const together = [...machines.values()];
    return { alone: [...alone, ...together.filter(({ length }) => length === 1).flat()], together: together.filter(({ length }) => length > 1) };
  }

  /** One alert for cards that a machine brought at once. The most urgent of them alerts, or else the newest, and says how many there are. */
  async notifyTogether(cards: readonly InboxCard[], nowDate = new Date()): Promise<boolean> {
    // In the quiet hours they wait as one alert too.
    const due = cards.filter((card) => this.isDue(card, nowDate)).sort((a, b) =>
      Number(b.priority === 'urgent') - Number(a.priority === 'urgent') || Date.parse(b.askCreatedAt) - Date.parse(a.askCreatedAt));
    return due.length > 0 && this.send(due, nowDate);
  }

  async notifyForCard(card: InboxCard, nowDate = new Date()): Promise<boolean> {
    return this.send([card], nowDate);
  }

  /**
   * Sends one alert that opens the first of these cards. When there are more, it says how many their machine brought.
   * The open pages hear of it first: one that the person works in shows the card itself, and its browser gets no
   * notification.
   */
  private async send(cards: readonly InboxCard[], nowDate: Date): Promise<boolean> {
    const [card] = cards;
    if (!this.allows(card)) return false;
    const verdict = isTier1PushWorthy(card, nowDate, this.quietHours());
    if (!verdict.shouldSend || !this.isNews(card)) return false;

    // The caller reads a card again only when `wouldNotify` says yes. When it said no, the card goes
    // with a later sync, also if that changes while this one waits.
    const reachedNobody = !this.reachesSomebody(cards);
    await this.recheck();
    if (reachedNobody || !this.reachesSomebody(cards)) return false;

    // The same ask can reach the inbox from this device's store and from its paired stream, at the
    // same moment. Only one of them gets the claim.
    const claims = cards.flatMap((one) => {
      const claim = this.store.claimPush(alertKeys(one, this.config.t3EnvironmentId), one.id);
      return claim ? [{ one, claim }] : [];
    });
    let told: readonly InboxCard[] = [];
    try {
      if (claims[0]?.one === card) told = await this.tell(claims.map(({ one }) => one), !isQuietAt(this.quietHours(), nowDate));
    } finally {
      // What nobody heard of goes with a later pass. It is given back first, so that a note that cannot be written holds up none of it.
      for (const { one, claim } of claims) if (!told.includes(one)) this.store.settlePush(claim, false);
      for (const { one, claim } of claims) if (told.includes(one)) this.store.settlePush(claim, true);
    }
    return told.length > 0;
  }

  /** Tells the open pages and the browsers of these cards. Returns the ones that somebody heard of. */
  private async tell(cards: readonly InboxCard[], mayRing: boolean): Promise<readonly InboxCard[]> {
    const pages = await this.openPages.tell(cards, mayRing);
    // Somebody can deal with a card while the pages answer.
    const due = cards.filter((one) => this.stillWaits(one));
    if (due.length === 0) return [];
    const subs = this.browsersFor(...due);
    const outcomes = await Promise.all(subs.filter(({ endpoint }) => !pages.inUse.has(endpoint)).map(async (sub) => {
      const rings = sub.sound && mayRing && this.openPages.takesTurn(sub.endpoint, due);
      const outcome = await this.deliver(sub, this.alertFor(due, !rings));
      if (rings && outcome !== 'sent') this.openPages.givesTurnBack(sub.endpoint, due);
      return outcome;
    }));
    const reached = outcomes.includes('sent') || pages.inUse.size > 0 || (subs.length === 0 && pages.answered);
    return reached ? due : [];
  }

  /** What a browser is sent. `silent` is always named: Safari on a Mac rings only when it is told not to be, and others ring when it is left out. */
  private alertFor(cards: readonly InboxCard[], silent: boolean): string {
    const [card] = cards;
    const words = alertWords(card);
    const { title, body } = cards.length > 1
      ? { title: `${linkedSource(card)?.environmentName}: ${cards.length} cards need you`, body: words.title } : words;
    return JSON.stringify({
      // A push service refuses an alert of more than about 4,000 bytes.
      title: `${card.priority === 'urgent' ? '[Urgent] ' : ''}${lineOf(title, 180)}`,
      body: lineOf(body, 180),
      cardId: card.id,
      // Relative, so each browser opens the card at the address it uses itself.
      url: `/?card=${encodeURIComponent(card.id)}`,
      tag: card.fingerprint,
      silent,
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
