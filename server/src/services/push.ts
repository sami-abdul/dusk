import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { BRAND, brandLink } from '@dusk/shared/brand';
import type { AlertRefusal, AlertSettings, TestAlertResult } from '@dusk/shared/types';
import type { Store } from '../db.js';
import type { EnvironmentSource, InboxCard, RuntimeConfig } from '../types.js';

/**
 * Who a push service can write to about these alerts, as its standard asks. Apple refuses every alert
 * whose contact is not on a real domain, such as `operator@localhost`, so an iPhone never got one.
 */
export const ALERT_CONTACT = brandLink('source') ?? brandLink('website') ?? 'mailto:alerts@example.com';
/** How long a push service may take over one alert. */
const SEND_TIMEOUT_MS = 10_000;

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.services.mozilla.com',
  'fcm.googleapis.com',
  '.fcm.googleapis.com',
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

/** What a push service said when it did not take an alert, without the browser's own address. */
export function alertRefusal(endpoint: string, err: unknown, at = new Date()): AlertRefusal {
  const host = new URL(endpoint).hostname.toLowerCase();
  const service = PUSH_SERVICES.find(([suffix]) => host === suffix || host.endsWith(`.${suffix}`))?.[1] ?? host;
  const { statusCode, body } = (err ?? {}) as { statusCode?: unknown; body?: unknown };
  const answer = typeof statusCode === 'number' ? `${statusCode} ${answerReason(body)}`.trim() : null;
  return { service, answer, at: at.toISOString() };
}

export function isTier1PushWorthy(
  card: InboxCard,
  nowDate: Date,
  quietHoursPkt: { start: number; end: number }
): { shouldSend: boolean; reason: string } {
  if (card.status !== 'open') {
    return { shouldSend: false, reason: 'not_open' };
  }
  const tier1Kinds: InboxCard['kind'][] = [
    'decision',
    'auth_grant',
    'connector_alert',
    'outbound_draft',
    'failed_run',
  ];
  if (!tier1Kinds.includes(card.kind)) {
    return { shouldSend: false, reason: 'non_tier1_kind' };
  }
  if (card.priority === 'low') {
    return { shouldSend: false, reason: 'low_priority' };
  }
  if (card.kind === 'connector_alert') {
    const checkId = String(card.metadata?.checkId ?? '');
    if (
      checkId &&
      !checkId.startsWith('connector:') &&
      !checkId.startsWith('vault-connector:') &&
      !checkId.startsWith('sub-auth:') &&
      checkId !== 'wattson:updater' &&
      checkId !== 'wattson:logins' &&
      checkId !== 't3:history-reader'
    ) {
      return { shouldSend: false, reason: 'non_connector_or_quota_health' };
    }
  }

  // Quiet hours in Asia/Karachi (UTC+5), to the minute, where Urgent overrides quiet hours
  const pktHour = (((nowDate.getUTCHours() + 5) % 24) * 60 + nowDate.getUTCMinutes()) / 60;
  const inQuiet =
    quietHoursPkt.start > quietHoursPkt.end
      ? pktHour >= quietHoursPkt.start || pktHour < quietHoursPkt.end
      : pktHour >= quietHoursPkt.start && pktHour < quietHoursPkt.end;

  if (inQuiet && card.priority !== 'urgent') {
    return { shouldSend: false, reason: 'quiet_hours' };
  }
  return { shouldSend: true, reason: 'tier1_alert' };
}

/**
 * One key per T3 ask, whichever path brought it: this device's card store or a paired machine's
 * stream. An ask alerts once, even when this device is paired with itself.
 */
export function askPushAlias(card: InboxCard, localEnvironmentId: string): string | null {
  if (card.kind !== 'decision' && card.kind !== 'failed_run') return null;
  const env = card.metadata?.environment as Partial<EnvironmentSource> | undefined;
  if (env?.signIn) return null;
  const request = card.metadata?.t3RuntimeRequest as { requestId?: unknown } | undefined;
  const environmentId = env ? env.environmentId : localEnvironmentId;
  const threadId = env ? env.threadId : card.threadId;
  const askId = env ? env.askId : card.askMessageId ?? (typeof request?.requestId === 'string' ? request.requestId : null);
  return environmentId && threadId && askId ? `t3-ask:${environmentId}:${threadId}:${askId}` : null;
}

export class PushService {
  private keys: VapidKeys | null = null;
  /** The last alert each browser's push service refused, until one gets through. */
  private readonly refusals = new Map<string, AlertRefusal>();

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly dataDir: string | null
  ) {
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

  /** The newest refusal of any browser's push service, or null while every alert gets through. */
  lastRefusal(): AlertRefusal | null {
    return [...this.refusals.values()].sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  }

  /** Whether this browser gets alerts, and why the last one did not reach it. */
  browserStatus(endpoint: string): { known: boolean; refusal: AlertRefusal | null } {
    const known = this.store.listPushSubscriptions().some((sub) => sub.endpoint === endpoint);
    return { known, refusal: known ? this.refusals.get(endpoint) ?? null : null };
  }

  /** Sends no more alerts to this browser. */
  forget(endpoint: string): void {
    this.store.deletePushSubscription(endpoint);
    this.refusals.delete(endpoint);
  }

  /** Sends one alert to one browser. A browser whose sign-up is gone is forgotten. */
  private async deliver(
    sub: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string
  ): Promise<'sent' | 'gone' | AlertRefusal> {
    if (!isValidPushEndpoint(sub.endpoint)) {
      this.forget(sub.endpoint);
      return 'gone';
    }
    try {
      await webpush.sendNotification(sub, payload, { timeout: SEND_TIMEOUT_MS });
      this.refusals.delete(sub.endpoint);
      return 'sent';
    } catch (err: unknown) {
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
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

  /** The browsers a card alerts: the ones signed up when it came, so a new one gets no old cards. */
  private browsersFor(card: InboxCard) {
    const browsers = this.store.listPushSubscriptions();
    // A machine's sign-in card names the day the machine was added, not the day it was signed out.
    if ((card.metadata?.environment as Partial<EnvironmentSource> | undefined)?.signIn) return browsers;
    return browsers.filter((sub) => !(Date.parse(card.askCreatedAt) < Date.parse(sub.createdAt)));
  }

  /** Under which names an alert counts as sent. */
  private alertKeys(card: InboxCard): string[] {
    const alias = askPushAlias(card, this.config.t3EnvironmentId);
    return [`${card.fingerprint}:${card.askCreatedAt}`, ...(alias ? [alias] : [])];
  }

  /** Counts these cards as alerted without an alert, because the person has them in view already. */
  skip(cards: readonly InboxCard[]): void {
    for (const card of cards) this.store.claimPush(this.alertKeys(card), card.id);
  }

  /** Whether `notifyForCard` would send for this card now, without claiming or sending anything. */
  wouldNotify(card: InboxCard, nowDate = new Date()): boolean {
    if (!this.keys) return false;
    if (!isTier1PushWorthy(card, nowDate, this.config.quietHoursPkt).shouldSend) return false;
    if (this.alertKeys(card).some((key) => this.store.hasPushBeenSent(key))) return false;
    return this.browsersFor(card).length > 0;
  }

  async notifyForCard(card: InboxCard, nowDate = new Date()): Promise<boolean> {
    if (!this.keys) return false;
    const verdict = isTier1PushWorthy(card, nowDate, this.config.quietHoursPkt);
    if (!verdict.shouldSend) return false;

    // The same ask can reach the inbox from this device's store and from its paired stream, at the
    // same moment. The keys are claimed before the first await, so only one of them sends.
    const keys = this.alertKeys(card);
    if (keys.some((key) => this.store.hasPushBeenSent(key))) return false;

    const subs = this.browsersFor(card);
    if (subs.length === 0) return false;
    if (!this.store.claimPush(keys, card.id)) return false;

    const payload = JSON.stringify({
      title: `${card.priority === 'urgent' ? '[Urgent] ' : ''}${card.title}`,
      body: card.summary.slice(0, 180),
      cardId: card.id,
      // Relative, so each browser opens the card at the address it uses itself.
      url: `/?card=${encodeURIComponent(card.id)}`,
      tag: card.fingerprint,
    });

    const delivered = (await Promise.all(subs.map((sub) => this.deliver(sub, payload)))).includes('sent');
    // Nothing reached a device, so the claim is given back for a later pass.
    if (!delivered) this.store.releasePush(keys, card.id);
    return delivered;
  }

  /** Sends a test to one browser, or to every browser when none is named. */
  async sendTest(endpoint?: string): Promise<TestAlertResult> {
    const subs = this.keys
      ? this.store.listPushSubscriptions().filter((sub) => endpoint === undefined || sub.endpoint === endpoint)
      : [];
    const payload = JSON.stringify({
      title: `Test alert from ${BRAND.name}`,
      body: 'Alerts work in this browser. A card that needs you looks like this.',
      url: '/',
      tag: 'command-inbox-test',
    });
    const outcomes = await Promise.all(subs.map((sub) => this.deliver(sub, payload)));
    const sent = outcomes.filter((outcome) => outcome === 'sent').length;
    const refusal = outcomes.find((outcome): outcome is AlertRefusal => typeof outcome === 'object') ?? null;
    return { sent, failed: outcomes.length - sent, refusal };
  }
}
