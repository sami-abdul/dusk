import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Store } from './db.js';
import { alertSettingsInForce, applyPersonZone } from './onboarding/apply.js';
import { alertAllows, type OnboardingStore } from './onboarding/store.js';
import { alertSettingsPatchSchema } from './onboarding/types.js';
import type { LetInAs } from './own-devices.js';
import { isValidPushEndpoint, type PushService } from './services/push.js';
import type { SyncEngine } from './sync.js';
import type { RuntimeConfig } from './types.js';

export interface AlertRouteDeps {
  store: Store;
  config: RuntimeConfig;
  onboarding: OnboardingStore;
  push: PushService;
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
    const before = alertSettingsInForce(config, onboarding.committedPreferences());
    const saved = onboarding.saveAlerts(patch, before);
    applyPersonZone(saved);
    const snapshot = sync.emitSnapshot();
    // What came while its kind was off waits in the inbox. Only what comes next alerts.
    push.skip(snapshot.cards.filter(({ kind }) => !alertAllows(before.alerts, kind) && alertAllows(saved.alerts, kind)));
    return { ok: true, snapshot };
  });

  /** Every open page asks this again whenever it is let in, so the answer holds no state. */
  app.post('/api/push/subscribe', async (req, reply) => {
    const body = browser
      .extend({ keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }) })
      .parse(req.body);
    if (!isValidPushEndpoint(body.endpoint)) {
      return reply
        .code(400)
        .send({ error: 'Push subscription endpoint must be a standard HTTPS browser push service' });
    }
    const changed = store.savePushSubscription({
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      userAgent: req.headers['user-agent'] ?? null,
      letInAs: await letInAs(req),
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

  app.post('/api/push/test', async (req) => {
    const result = await push.sendTest(browser.partial().parse(req.body ?? {}).endpoint);
    // A browser that is gone, or a refusal that came or went, shows in every window.
    sync.announce();
    return result;
  });
}
