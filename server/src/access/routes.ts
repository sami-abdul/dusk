import { isPhone, signInName, type AccessState, type PhoneCodeFate, type PhoneCodeResponse } from '@dusk/shared/types';
import { signInRequestSchema } from '@dusk/shared/schemas';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { tailscaleBin } from '../adapters/tailscale.js';
import type { ConnectorRouteDeps } from '../connectors/index.js';
import type { Store } from '../db.js';
import type { LivePages } from '../live-pages.js';
import type { OnboardingStore } from '../onboarding/index.js';
import type { LetInAs } from '../own-devices.js';
import type { PushService } from '../services/push.js';
import type { SyncEngine } from '../sync.js';
import { askerStillIn } from './asker.js';
import type { OwnAddress } from './own-address.js';
import { PhoneCode, sameText } from './phone-code.js';
import { encodeQr, qrRows } from './qr.js';
import type { SignIns } from './sign-ins.js';
import { WrongTries } from './wrong-tries.js';

export interface AccessRouteDeps {
  signIns: SignIns;
  address: OwnAddress;
  apiToken: string | null;
  /** Whom a request would be let in as without a sign-in, on a copy that has no access token. */
  withoutSignIn: (req: FastifyRequest) => Promise<LetInAs | null>;
  /** Answers a browser that is not let in, or no more. */
  refuse: (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>;
  push: Pick<PushService, 'oldAlerts' | 'endOldAlerts'>;
  store: Pick<Store, 'recordAudit'>;
  onboarding: Pick<OnboardingStore, 'phoneSignedIn'>;
  pages: Pick<LivePages, 'letGo'>;
  tools: Pick<ConnectorRouteDeps, 'endSignIns'>;
  sync: Pick<SyncEngine, 'announce'>;
}

/** How a phone or another browser signs in, and the list of those that did. */
export function registerAccessRoutes(app: FastifyInstance, deps: AccessRouteDeps): void {
  const { signIns, address, apiToken, withoutSignIn, refuse, push, store, onboarding, pages, tools, sync } = deps;
  const code = new PhoneCode();
  const wrong = new WrongTries(true);

  const state = (req: FastifyRequest): AccessState => ({
    signIns: signIns.list(signIns.accepts(req)),
    oldAlerts: push.oldAlerts,
    tailscaleOpens: !apiToken && tailscaleBin() !== null,
  });

  // The one route besides the health route that answers somebody who is not let in.
  app.post('/api/auth/session', async (req, reply) => {
    const sent = (req.body ?? {}) as Record<string, unknown>;
    // A page from before the update calls the access token `token`.
    const body = signInRequestSchema.parse(typeof sent.token === 'string' ? { typed: sent.token } : sent);
    // This can take seconds. From here to the answer everything happens at once, so that no other
    // request comes between the count, the code and the sign-in.
    const as = await withoutSignIn(req);
    // Nobody can guess the link's code, so it is never closed and never counted.
    if (body.typed !== undefined && wrong.closed(req)) {
      reply.header('Retry-After', '60');
      return reply.code(429).send({ error: 'Too many wrong tries. Wait a minute, then try again.' });
    }
    const found = code.find(body);
    // A used code still works for the page that used it, whose answer may have got lost, as long as it was not signed out.
    const usable = found && (!found.usedBy || found.usedBy === signIns.madeBy(body.tryId)) ? found : null;
    if (!usable && !(apiToken && body.typed !== undefined && sameText(body.typed, apiToken))) {
      if (body.typed !== undefined && !found) wrong.add(req, body.typed);
      return reply.code(401).send({
        error: body.link !== undefined || found
          ? 'This code was used already or is too old. Show a new one, then try again.'
          : `That does not work. Check the code${apiToken ? ' or the access token' : ''}, then try again.`,
      });
    }
    // This computer gets in without one, so signing it out would change nothing.
    if (as?.kind === 'computer') return { ok: true };
    const { device = 'other', browser = 'other' } = body;
    const made = signIns.make(req, { device, browser, tryId: body.tryId, tailscaleDevice: as?.value ?? null });
    if (usable) code.use(usable, { id: made.id, device, browser });
    if (usable && isPhone(device)) onboarding.phoneSignedIn();
    if (made.isNew) {
      store.recordAudit({
        action: 'signed_in', targetType: 'sign_in', targetId: made.id, summary: `${signInName({ device, browser })} signed in`,
        detail: usable ? 'With a code.' : 'With the access token.',
      });
      sync.announce();
    }
    reply.header('Set-Cookie', [
      signIns.cookie(made.secret, req, browser === 't3'),
      // The cookie from before the update opens nothing any more.
      'command_inbox_session=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0',
    ]);
    return { ok: true };
  });

  app.get('/api/access', async (req) => state(req));

  /** Finding the address can take seconds, so the rule is asked again before the code is handed out. */
  const codeAt = async (req: FastifyRequest, reply: FastifyReply, looking: ReturnType<OwnAddress['forPhone']>): Promise<PhoneCodeResponse | FastifyReply> => {
    const found = await looking;
    if (!askerStillIn()) return refuse(req, reply);
    if ('missing' in found) return { code: null, missing: found.missing };
    const { id, link, letters, until } = code.show();
    return {
      code: {
        id, address: found.address, typed: `${letters.slice(0, 4)}-${letters.slice(4)}`,
        secondsLeft: Math.round((until - Date.now()) / 1000),
        // What follows the # stays in the browser: no server and no proxy ever gets it.
        qr: qrRows(encodeQr(`${found.address}/#code=${link}`, { errorCorrection: 'M' })),
      },
      missing: null,
    };
  };

  app.post('/api/access/code', (req, reply) => codeAt(req, reply, address.forPhone()));

  // Who gets in at that address is decided like anywhere else.
  app.post('/api/access/address', (req, reply) => codeAt(req, reply, address.setUp()));

  app.get('/api/access/code/:id', async (req): Promise<PhoneCodeFate> => code.fate((req.params as { id: string }).id));

  app.delete('/api/access/sign-ins/:id', async (req) => {
    const { id } = req.params as { id: string };
    const ended = signIns.end(id);
    if (ended) {
      code.drop();
      // The link of a sign-in to a tool works without one of Dusk's own, and that browser may hold it.
      tools.endSignIns();
      // Alerts ask the same rule before each one, so there is nothing to clear for them.
      pages.letGo();
      store.recordAudit({ action: 'signed_out', targetType: 'sign_in', targetId: id, summary: `${signInName(ended)} signed out`, detail: null });
      sync.announce();
    }
    return state(req);
  });

  // The browsers behind these are in no list, so they cannot be signed out one by one.
  app.delete('/api/access/old-alerts', async (req) => {
    if (push.endOldAlerts()) {
      store.recordAudit({
        action: 'old_alerts_ended', targetType: 'sign_in', targetId: 'before-the-update', summary: 'Ended the alerts from before the update',
        detail: null,
      });
      sync.announce();
    }
    return state(req);
  });
}
