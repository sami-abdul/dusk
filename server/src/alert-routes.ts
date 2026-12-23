import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Store } from './db.js';
import { alertSettingsInForce, applyQuietHours } from './onboarding/apply.js';
import { alertAllows, type OnboardingStore } from './onboarding/store.js';
import { alertSettingsPatchSchema } from './onboarding/types.js';
import { isValidPushEndpoint, type PushService } from './services/push.js';
import type { DashboardSnapshot, RuntimeConfig } from './types.js';

export interface AlertRouteDeps {
  store: Store;
  config: RuntimeConfig;
  onboarding: OnboardingStore;
  push: PushService;
  /** Sends the new state to every open window and returns it. */
  announce: () => DashboardSnapshot;
}

const browser = z.object({ endpoint: z.string().url().max(2000) });

/**
 * What may alert the person and when, as Settings changes it, and which browsers get alerts. A
 * browser is known by the address its push service gave it. That address is enough to alert the
 * browser, so no answer here ever holds one.
 */
export function registerAlertRoutes(app: FastifyInstance, deps: AlertRouteDeps): void {
  const { store, config, onboarding, push, announce } = deps;

  app.patch('/api/alerts', async (req) => {
    const patch = alertSettingsPatchSchema.parse(req.body);
    const before = alertSettingsInForce(config, onboarding.committedPreferences());
    const saved = onboarding.saveAlerts(patch, before);
    applyQuietHours(config, saved);
    const snapshot = announce();
    // What came while its kind was off waits in the inbox. Only what comes next alerts.
    push.skip(snapshot.cards.filter(({ kind }) => !alertAllows(before.alerts, kind) && alertAllows(saved.alerts, kind)));
    return { ok: true, snapshot };
  });

  app.post('/api/push/subscribe', async (req, reply) => {
    const body = browser
      .extend({ keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }) })
      .parse(req.body);
    if (!isValidPushEndpoint(body.endpoint)) {
      return reply
        .code(400)
        .send({ error: 'Push subscription endpoint must be a standard HTTPS browser push service' });
    }
    store.savePushSubscription({
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      userAgent: req.headers['user-agent'] ?? null,
    });
    return { ok: true, snapshot: announce() };
  });

  app.post('/api/push/unsubscribe', async (req) => {
    push.forget(browser.parse(req.body).endpoint);
    return { ok: true, snapshot: announce() };
  });

  /** Whether the browser that asks is signed up. */
  app.post('/api/push/status', async (req) => push.browserStatus(browser.parse(req.body).endpoint));

  app.post('/api/push/test', async (req) => {
    const result = await push.sendTest(browser.partial().parse(req.body ?? {}).endpoint);
    // A browser that is gone, or a refusal that came or went, shows in every window.
    announce();
    return result;
  });
}
