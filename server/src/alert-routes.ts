import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BRAND } from '@dusk/shared/brand';
import { pageAlertAnswerSchema, unshownRequestSchema } from '@dusk/shared/schemas';
import type { Unshown } from '@dusk/shared/types';
import { computerOf } from './access/where-from.js';
import type { Store } from './db.js';
import { alertSettingsInForce, applyPersonZone, type OnboardingAwarePushService } from './onboarding/apply.js';
import type { OnboardingStore } from './onboarding/store.js';
import { alertSettingsPatchSchema } from './onboarding/types.js';
import type { LetInAs } from './own-devices.js';
import { isValidPushEndpoint } from './services/push.js';
import type { SyncEngine } from './sync.js';
import type { RuntimeConfig } from './types.js';

export interface AlertRouteDeps {
  store: Store;
  config: RuntimeConfig;
  onboarding: OnboardingStore;
  push: OnboardingAwarePushService;
  /** Who a request is let in as. A browser that signs up keeps it, so the same rule can be asked again. */
  letInAs: (req: FastifyRequest) => Promise<LetInAs | null>;
  sync: Pick<SyncEngine, 'announce' | 'emitSnapshot'>;
}

const browser = z.object({ endpoint: z.string().url().max(2000) });

/**
 * What may alert the person and when, as Settings changes it, and which browsers get alerts. A
 * browser is known by the address its push service gave it. That address is enough to alert the
 * browser, so no answer here ever holds one.
 */
export function registerAlertRoutes(app: FastifyInstance, deps: AlertRouteDeps): void {
  const { store, config, onboarding, push, letInAs, sync } = deps;

  app.patch('/api/alerts', async (req) => {
    const patch = alertSettingsPatchSchema.parse(req.body);
    applyPersonZone(onboarding.saveAlerts(patch, alertSettingsInForce(config, onboarding.committedPreferences())));
    push.choicesChanged();
    return { ok: true, snapshot: sync.emitSnapshot() };
  });

  /** What an open page says to the `alert` event. It hears what to do once all of them answered. */
  app.post('/api/alerts/page', (req) => push.openPages.answer(pageAlertAnswerSchema.parse(req.body), computerOf(req)));

  /** A page in T3's window asks what no browser on its computer showed a notification for. It tells of that itself. */
  app.post('/api/alerts/page/unshown', async (req, reply) => {
    const { id, browser: page } = unshownRequestSchema.parse(req.body);
    const due = await push.openPages.unshown(id, page);
    return due ? ({ due } satisfies Unshown) : reply.code(404).send({ error: 'That alert is over.' });
  });

  /** Every open page asks this again whenever it is let in, so the answer holds no state. */
  app.post('/api/push/subscribe', async (req, reply) => {
    const body = browser
      .extend({ keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }), sound: z.boolean().optional() })
      .parse(req.body);
    if (!isValidPushEndpoint(body.endpoint)) {
      // For whoever looks into it: the page only says that this browser cannot.
      console.warn(`[push] a browser gets its alerts from ${new URL(body.endpoint).host}, which is not on the list`);
      return reply.code(400).send({ error: `${BRAND.name} does not know the service that brings alerts to this browser.` });
    }
    const changed = store.savePushSubscription({
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      userAgent: req.headers['user-agent'] ?? null,
      letInAs: await letInAs(req),
      computer: computerOf(req),
      sound: body.sound,
    });
    if (changed) sync.announce();
    return { ok: true };
  });

  app.post('/api/push/unsubscribe', async (req) => {
    push.forget(browser.parse(req.body).endpoint);
    sync.announce();
    return { ok: true };
  });

  /** Whether the browser that asks is signed up. */
  app.post('/api/push/status', async (req) => push.browserStatus(browser.parse(req.body).endpoint));

  /** A browser asks before it rings, since an alert can reach a computer that slept long after somebody dealt with the card. */
  app.get('/api/push/may-ring', async (req) => ({ ring: push.mayRing(z.object({ card: z.string().max(500) }).parse(req.query).card) }));

  /** A browser says that it showed a notification, by the word that came with it. */
  app.post('/api/push/shown', async (req) => {
    push.openPages.shown(z.object({ word: z.string().max(100) }).parse(req.body).word);
    return { ok: true };
  });

  app.post('/api/push/test', async (req) => {
    const result = await push.sendTest(browser.partial().parse(req.body ?? {}).endpoint);
    // A browser that is gone, or a refusal that came or went, shows in every window.
    sync.announce();
    return result;
  });
}
