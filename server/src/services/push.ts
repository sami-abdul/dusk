import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { BRAND } from '@dusk/shared/brand';
import type { Store } from '../db.js';
import type { LetInAs } from '../own-devices.js';
import type { EnvironmentSource, InboxCard, RuntimeConfig } from '../types.js';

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

  // Quiet hours in Asia/Karachi (UTC+5), where Urgent overrides quiet hours
  const pktHour = (nowDate.getUTCHours() + 5) % 24;
  const inQuiet =
    quietHoursPkt.start > quietHoursPkt.end
      ? pktHour >= quietHoursPkt.start || pktHour < quietHoursPkt.end
      : pktHour >= quietHoursPkt.start && pktHour < quietHoursPkt.end;

  if (inQuiet && card.priority !== 'urgent') {
    return { shouldSend: false, reason: 'quiet_hours' };
  }
  return { shouldSend: true, reason: 'tier1_alert' };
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
  const askId = env ? env.askId : card.askMessageId ?? (typeof request?.requestId === 'string' ? request.requestId : null);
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

/** The rule in front of the API, asked again about a browser it let in before. */
export interface AlertAccess {
  /** Whether it would still be let in, by what is known now. Null while nothing is. */
  still(mark: LetInAs): boolean | null;
  /** Finds out again when that is old. After it, `still` knows. */
  recheck(): Promise<void>;
}

export class PushService {
  private keys: VapidKeys | null = null;

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly dataDir: string | null,
    private readonly access: AlertAccess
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
      webpush.setVapidDetails(
        'mailto:operator@localhost',
        this.keys.publicKey,
        this.keys.privateKey
      );
    } catch (err) {
      console.warn('[push] VAPID init failed:', err);
      this.keys = null;
    }
  }

  getPublicKey(): string | null {
    return this.keys?.publicKey ?? null;
  }

  /** The browsers that alerts go to: the ones that would still be let in. One not asked about yet counts. */
  private devices() {
    return this.store.listPushSubscriptions()
      .filter(({ letInAs }) => letInAs && this.access.still(letInAs) !== false);
  }

  get deviceCount(): number {
    return this.devices().length;
  }

  /** Finds out again who would be let in, when there is a browser to ask about. */
  async recheck(): Promise<void> {
    if (this.store.listPushSubscriptions().some(({ letInAs }) => letInAs)) await this.access.recheck();
  }

  /** Whether `notifyForCard` would send for this card now, without claiming or sending anything. */
  wouldNotify(card: InboxCard, nowDate = new Date()): boolean {
    if (!this.keys) return false;
    if (!isTier1PushWorthy(card, nowDate, this.config.quietHoursPkt).shouldSend) return false;
    if (alertKeys(card, this.config.t3EnvironmentId).some((key) => this.store.hasPushBeenSent(key))) return false;
    return this.deviceCount > 0;
  }

  async notifyForCard(card: InboxCard, nowDate = new Date()): Promise<boolean> {
    if (!this.keys) return false;
    const verdict = isTier1PushWorthy(card, nowDate, this.config.quietHoursPkt);
    if (!verdict.shouldSend) return false;

    // The caller reads a card again only when `wouldNotify` says yes. When it said no, the card goes
    // with a later sync, also if that changes while this one waits.
    const keys = alertKeys(card, this.config.t3EnvironmentId);
    if (keys.some((key) => this.store.hasPushBeenSent(key))) return false;
    const reachedNobody = this.deviceCount === 0;
    await this.recheck();
    if (reachedNobody) return false;

    // The same ask can reach the inbox from this device's store and from its paired stream, at the
    // same moment. Only one of them gets the claim.
    const subs = this.devices();
    if (subs.length === 0) return false;
    if (!this.store.claimPush(keys, card.id)) return false;

    const payload = JSON.stringify({
      title: `${card.priority === 'urgent' ? '[Urgent] ' : ''}${card.title}`,
      body: card.summary.slice(0, 180),
      cardId: card.id,
      // Without a host, so that it opens where this browser has the app, whatever address that is.
      url: `/?card=${encodeURIComponent(card.id)}`,
      tag: card.fingerprint,
    });

    let delivered = false;
    for (const sub of subs) {
      if (!isValidPushEndpoint(sub.endpoint)) {
        this.store.deletePushSubscription(sub.endpoint);
        continue;
      }
      try {
        await webpush.sendNotification(sub, payload);
        delivered = true;
      } catch (err: unknown) {
        const status = (err as { statusCode?: number })?.statusCode;
        if (status === 404 || status === 410) {
          this.store.deletePushSubscription(sub.endpoint);
        }
      }
    }
    // Nothing reached a device, so the claim is given back for a later pass.
    if (!delivered) this.store.releasePush(keys, card.id);
    return delivered;
  }

  async sendTest(): Promise<{ sent: number; failed: number }> {
    if (!this.keys) return { sent: 0, failed: 0 };
    await this.recheck();
    const subs = this.devices();
    let sent = 0;
    let failed = 0;
    const payload = JSON.stringify({
      title: `${BRAND.name}: Tier-1 Push Ready`,
      body: 'Only unresolved human blockers and broken connectors will alert here.',
      url: '/',
      tag: 'command-inbox-test',
    });
    for (const sub of subs) {
      if (!isValidPushEndpoint(sub.endpoint)) {
        this.store.deletePushSubscription(sub.endpoint);
        failed++;
        continue;
      }
      try {
        await webpush.sendNotification(sub, payload);
        sent++;
      } catch (err: unknown) {
        failed++;
        const status = (err as { statusCode?: number })?.statusCode;
        if (status === 404 || status === 410) {
          this.store.deletePushSubscription(sub.endpoint);
        }
      }
    }
    return { sent, failed };
  }
}
