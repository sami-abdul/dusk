import type { SignInStartResponse, SignInStatus } from '@dusk/shared/types';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { BrowserValue, ReturnAnswer, ReturnQuery, SignInAttempts } from './attempts.js';
import { brokenPage, openPage, PAGE_HEADERS, renderPage, returnPage, type SignInPage } from './pages.js';
import { isSignInServiceId, type SignInServiceId } from './services.js';

/**
 * The two addresses a browser opens by itself, so they answer without Dusk's own sign-in. Each needs
 * its own proof: the link holds a secret that only a signed-in page is given, and the way back needs
 * the state of that trip and the cookie of the browser that made it. Without them, both only say so.
 */
export const SIGN_IN_OPEN_ROUTE = '/api/connectors/:id/sign-in/open';
export const SIGN_IN_RETURN_ROUTE = '/api/connectors/:id/sign-in/return';

/** How long the way back waits for the end before the page says that Dusk is still busy. */
const WAIT_MS = 20_000;
/** As long as one trip to the company's page may take. */
const COOKIE_SEC = 15 * 60;
const cookieName = (attempt: string) => `command_inbox_signin_${attempt}`;

const startSchema = z.object({ origin: z.string().min(1).max(300) }).strict();
const pasteSchema = z.object({ address: z.string().min(1).max(8_192) }).strict();

const openPath = (id: SignInServiceId, ticket: string) => `/api/connectors/${id}/sign-in/open?ticket=${encodeURIComponent(ticket)}`;

function serviceOf(req: FastifyRequest): SignInServiceId | null {
  const { id } = req.params as { id: string };
  return isSignInServiceId(id) ? id : null;
}

/** One value for each name in the query. A name that comes twice counts as not sent. */
function queryOf(req: FastifyRequest): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).filter(([, value]) => typeof value === 'string')) as Record<string, string>;
}

function browserValue(req: FastifyRequest): BrowserValue {
  const cookies = (req.headers.cookie ?? '').split(';').map((part) => part.trim());
  return (attempt) => {
    const start = `${cookieName(attempt)}=`;
    return cookies.find((cookie) => cookie.startsWith(start))?.slice(start.length);
  };
}

/** Whether a person opened this address, not a browser that loads a link ahead of a press. */
function isVisit(req: FastifyRequest): boolean {
  const header = (name: string) => String(req.headers[name] ?? '').toLowerCase();
  if (header('sec-purpose').includes('prefetch') || header('purpose').includes('prefetch')) return false;
  return ['', 'navigate'].includes(header('sec-fetch-mode'));
}

function sendPage(reply: FastifyReply, page: SignInPage) {
  const { html, headers } = renderPage(page);
  return reply.code(page.status).headers(headers).send(html);
}

async function within<T>(work: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const waited = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(late), ms);
  });
  return Promise.race([work, waited]).finally(() => clearTimeout(timer));
}

export function registerSignInRoutes(app: FastifyInstance, { attempts, waitMs = WAIT_MS }: { attempts: SignInAttempts; waitMs?: number }): void {
  /** A page route: always a page in plain words, and never an address or a message in the log. */
  const page = (route: string, answer: (id: SignInServiceId, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    app.get(route, { logLevel: 'silent' }, async (req, reply) => {
      const id = serviceOf(req);
      if (!id) return reply.code(404).headers(PAGE_HEADERS).send({ error: 'There is no sign-in for this tool.' });
      if (!isVisit(req)) return reply.code(204).headers(PAGE_HEADERS).send();
      try {
        return await answer(id, req, reply);
      } catch (error) {
        console.warn(`[sign-in] the page for ${id} failed: ${error instanceof Error ? error.name : 'unknown'}`);
        return sendPage(reply, brokenPage(id));
      }
    });

  // GET /api/connectors/:id/sign-in/open: the panel's link, which goes on to the company's page
  page(SIGN_IN_OPEN_ROUTE, async (id, req, reply) => {
    const { ticket } = queryOf(req);
    const answer = await attempts.open(id, ticket, browserValue(req));
    if (answer.show === 'company') {
      const secure = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      reply.header(
        'Set-Cookie',
        `${cookieName(answer.cookie.attempt)}=${answer.cookie.value}; HttpOnly; SameSite=Lax; Path=/api/connectors; Max-Age=${COOKIE_SEC}${secure}`
      );
      if (!answer.explain) return reply.code(303).headers(PAGE_HEADERS).header('Location', answer.address).send();
    }
    return sendPage(reply, openPage(id, answer, openPath(id, ticket ?? '')));
  });

  // GET /api/connectors/:id/sign-in/return: where the company sends the browser back to
  page(SIGN_IN_RETURN_ROUTE, async (id, req, reply) => {
    const { state, code, error, iss } = queryOf(req);
    const query: ReturnQuery = { state, code, error, iss };
    const answer = await within<ReturnAnswer>(attempts.comeBack(id, query, browserValue(req)), waitMs, { show: 'finishing' });
    return sendPage(reply, returnPage(id, answer, (ticket) => openPath(id, ticket)));
  });

  // POST /api/connectors/:id/sign-in: a link for the panel, for the address Dusk is open at
  app.post('/api/connectors/:id/sign-in', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const id = serviceOf(req);
    if (!id) return reply.code(404).send({ error: 'There is no sign-in for this tool.' });
    const { origin } = startSchema.parse(req.body ?? {});
    const { attempt, ticket, status, endsAt } = attempts.start(id, origin);
    return { attempt, openPath: openPath(id, ticket), endsAt, status } satisfies SignInStartResponse;
  });

  // GET /api/connectors/:id/sign-in/:attempt: how far that sign-in is, for the panel
  app.get('/api/connectors/:id/sign-in/:attempt', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const id = serviceOf(req);
    if (!id) return reply.code(404).send({ error: 'There is no sign-in for this tool.' });
    return attempts.status(id, (req.params as { attempt: string }).attempt) satisfies SignInStatus;
  });

  // POST /api/connectors/:id/sign-in/:attempt/return: the address of a page that opened on no other device
  app.post('/api/connectors/:id/sign-in/:attempt/return', { logLevel: 'silent' }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const id = serviceOf(req);
    if (!id) return reply.code(404).send({ error: 'There is no sign-in for this tool.' });
    const { address } = pasteSchema.parse(req.body ?? {});
    const { attempt } = req.params as { attempt: string };
    const late: SignInStatus = { ...attempts.status(id, attempt), state: 'finishing', message: null };
    return within(attempts.paste(id, attempt, address), waitMs, late) satisfies Promise<SignInStatus>;
  });
}
