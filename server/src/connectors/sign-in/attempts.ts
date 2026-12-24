import crypto from 'node:crypto';
import type { SignInState, SignInStatus } from '@dusk/shared/types';
import { deriveCodeChallenge, generateCodeVerifier, generateOAuthState } from '../oauth-pkce.js';
import type { ConnectorStore } from '../store.js';
import type { EncryptedTokenStore } from '../token-store.js';
import type { StoredAppRegistration, StoredSignIn } from '../types.js';
import { ServiceError } from './http.js';
import { authorizeAddress, exchangeCode, findIssuer, registerApp, writesBeyond, type Grant, type Issuer, type OAuthDeps } from './oauth.js';
import type { SignedInPerson } from './reading.js';
import { SERVICE_READS } from './service-reads.js';
import type { SignedInReads } from './reads.js';
import { isLoopbackUrl, type SignInService, type SignInServiceId } from './services.js';
import type { SignInSessions, SignInToken } from './sessions.js';
import { companyName, problemWords, toolName, type SignInProblem } from './words.js';

/**
 * Sign-ins under way. A panel asks for one when it opens, which calls nobody. A press opens Dusk's
 * own link, which registers this install when it has to and goes on to the company's page. The person
 * comes back to Dusk's return page, or pastes that page's address when the browser could not open it.
 * All of it is kept in memory: a restart ends what is under way, and the person presses again.
 */

const ATTEMPT_MS = 60 * 60_000;
const FLOW_MS = 15 * 60_000;
const MOST_ATTEMPTS = 64;
const MOST_FLOWS = 4;
/** A press this long after one that brought nothing back: the company may have shown an error page. */
const STUCK_MS = 20_000;
const ISSUER_FRESH_MS = 10 * 60_000;
/** The first read may take this long before the person is told that they are signed in. */
const FIRST_READ_MS = 15_000;

/** Goes in an address or a cookie, and cannot be guessed. */
const secret = () => crypto.randomBytes(32).toString('base64url');

export function sameSecret(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const returnPath = (id: SignInServiceId) => `/api/connectors/${id}/sign-in/return`;

/** Ends a sign-in with a reason the person can act on. */
class SignInFailed extends Error {
  constructor(readonly problem: SignInProblem) {
    super(`The sign-in ended with: ${problem}`);
    this.name = 'SignInFailed';
  }
}

/** A request about a sign-in that cannot be answered as asked, in words for the person. */
export class SignInRequestError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
    this.name = 'SignInRequestError';
  }
}

/** A registration that was turned down, which can be for its return address. Not every service gives the standard's own reason. */
const turnedDown = (error: unknown) =>
  error instanceof ServiceError && (error.problem === 'return_address' || error.problem === 'refused');

/** One trip to the company's page and back. */
interface Flow {
  /** Names the cookie of this trip. Each has its own, so two presses at once take nothing from each other. */
  id: string;
  state: string;
  verifier: string;
  redirectUri: string;
  issuer: Issuer;
  app: StoredAppRegistration;
  /** What the browser that went there holds in its cookie. */
  browser: string;
  endsAt: number;
  /** Set once its state was used. */
  finishing: Promise<void> | null;
}

interface Attempt {
  id: string;
  service: SignInServiceId;
  /** In the panel's link. It proves that the link came from a signed-in Dusk. */
  ticket: string;
  /** Dusk's address as the person has it open. */
  origin: string;
  startedAt: number;
  flows: Flow[];
  state: SignInState;
  back: SignInStatus['back'];
  problem: SignInProblem | null;
  account: string | null;
  /** Names its last good end. The panel goes on with one sign-in after a Disconnect, and that end is news again. */
  done: string;
  /** The last press that nothing came back from yet, and how many went by like that. */
  pressedAt: number | null;
  stuck: number;
}

export interface SignInAttemptsDeps extends OAuthDeps {
  services: Readonly<Record<SignInServiceId, SignInService>>;
  sessions: SignInSessions;
  reads: SignedInReads;
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  /** The addresses Dusk is open at, such as `http://127.0.0.1:8470`. */
  allowedOrigins: ReadonlySet<string>;
  /** Dusk's address on the computer it runs on. */
  localOrigin: string;
  /** Why a sign-in could not bring in this tool's items here, or null when it can. */
  noSignIn: (id: string) => string | null;
  /** A key in the tool's settings file no longer wins over this account. */
  holdFileKey: (id: string) => void;
  /** Called once the new account is stored. */
  onConnected: (id: string) => void;
}

/** What the browser is shown or where it goes next. */
export type OpenAnswer =
  | { show: 'company'; address: string; explain: boolean; cookie: { trip: string; value: string } }
  | { show: 'too_old' | 'finishing' }
  | { show: 'connected'; account: string | null }
  | { show: 'failed'; problem: SignInProblem };

export type ReturnAnswer =
  | { show: 'nothing' | 'unknown' | 'other_browser' | 'finishing' }
  | { show: 'connected'; account: string | null; done: string }
  | { show: 'failed'; problem: SignInProblem; again: string };

export interface ReturnQuery {
  state?: string;
  code?: string;
  error?: string;
  iss?: string;
}

/** What the browser holds for one trip, from its cookie. */
export type BrowserValue = (trip: string) => string | undefined;

export class SignInAttempts {
  private readonly attempts = new Map<string, Attempt>();
  private readonly issuers = new Map<SignInServiceId, { issuer: Issuer; readAt: number }>();
  private readonly registering = new Map<string, Promise<StoredAppRegistration>>();
  /** Services that turned Dusk's `https` address down since the start. */
  private readonly onlyLocal = new Set<SignInServiceId>();
  /** The last sign-in being stored, by service, so two never store at once. */
  private readonly storing = new Map<SignInServiceId, Promise<void>>();
  /** How often all of them were ended. */
  private ends = 0;

  constructor(private readonly deps: SignInAttemptsDeps) {}

  /** Makes a link for the panel. Nobody outside is asked anything before it is opened. */
  start(id: SignInServiceId, origin: string): { attempt: string; ticket: string; status: SignInStatus; endsAt: string } {
    if (!this.deps.allowedOrigins.has(origin)) throw new SignInRequestError(400, 'Open this page at the address you use for it, and try again.');
    const reason = this.deps.noSignIn(id);
    if (reason) throw new SignInRequestError(409, `${reason}.`);
    this.deps.tokenStore.assertOpen();
    this.dropOld();
    const attempt = this.underWay(id, origin) ?? this.begin(id, origin);
    if (attempt.state === 'ready') attempt.back = this.returnsHere(id, origin) ? 'here' : 'paste';
    return { attempt: attempt.id, ticket: attempt.ticket, status: this.statusOf(attempt), endsAt: new Date(attempt.startedAt + ATTEMPT_MS).toISOString() };
  }

  private begin(id: SignInServiceId, origin: string): Attempt {
    if (this.attempts.size >= MOST_ATTEMPTS) this.attempts.delete(this.attempts.keys().next().value!);
    const attempt: Attempt = {
      id: secret(), ticket: secret(), service: id, origin, startedAt: this.deps.now(), flows: [],
      state: 'ready', back: 'paste', problem: null, account: null, done: '', pressedAt: null, stuck: 0,
    };
    this.attempts.set(attempt.id, attempt);
    return attempt;
  }

  /**
   * A sign-in that a panel at the same address goes on with. A phone may throw Dusk's page away while
   * the person is on the company's page, and the address they copied there must still fit.
   */
  private underWay(id: SignInServiceId, origin: string): Attempt | undefined {
    return [...this.attempts.values()].reverse().find((one) => one.service === id && one.origin === origin && (
      one.state === 'finishing' || (one.state === 'waiting' && one.flows.length > 0)
      || (one.state === 'ready' && this.deps.now() - one.startedAt < ATTEMPT_MS / 2)
    ));
  }

  status(id: SignInServiceId, attemptId: string): SignInStatus {
    return this.statusOf(this.attempt(id, attemptId));
  }

  /** The panel's link was opened: finds the way to the company's page. */
  async open(id: SignInServiceId, ticket: string | undefined): Promise<OpenAnswer> {
    this.dropOld();
    const attempt = [...this.attempts.values()].find((one) => one.service === id && sameSecret(ticket, one.ticket));
    if (!attempt) return { show: 'too_old' };
    if (attempt.state === 'connected') return { show: 'connected', account: attempt.account };
    if (attempt.state === 'finishing') return { show: 'finishing' };
    if (attempt.pressedAt !== null && this.deps.now() - attempt.pressedAt >= STUCK_MS) attempt.stuck++;
    // Said at once: finding the way can take seconds, and the panel must not show the last trouble meanwhile.
    Object.assign(attempt, { state: 'waiting', problem: null });
    try {
      const issuer = await this.issuer(id);
      const expected = attempt.back;
      const way = await this.wayBack(attempt, issuer);
      // Ended meanwhile, so what the company sends back would find nothing.
      if (!this.attempts.has(attempt.id)) return { show: 'too_old' };
      const flow: Flow = {
        id: secret(), state: generateOAuthState(), verifier: generateCodeVerifier(), redirectUri: way.redirectUri, issuer, app: way.app,
        browser: secret(), endsAt: this.deps.now() + FLOW_MS, finishing: null,
      };
      attempt.flows = [...attempt.flows, flow].slice(-MOST_FLOWS);
      attempt.back = way.back;
      attempt.pressedAt = this.deps.now();
      return {
        show: 'company',
        address: authorizeAddress(this.deps.services[id], issuer, {
          clientId: way.app.clientId, redirectUri: way.redirectUri, state: flow.state, challenge: deriveCodeChallenge(flow.verifier),
        }),
        // The panel said something else before the press.
        explain: way.back !== expected,
        cookie: { trip: flow.id, value: flow.browser },
      };
    } catch (error) {
      const problem = problemOf(error);
      // A trip in another tab may have come back meanwhile. Its end counts.
      if (attempt.state === 'waiting') Object.assign(attempt, { state: 'failed', problem });
      return this.attempts.has(attempt.id) ? { show: 'failed', problem } : { show: 'too_old' };
    }
  }

  /** The company sent a browser back. Only the browser that went there may finish the sign-in. */
  async comeBack(id: SignInServiceId, query: ReturnQuery, browser: BrowserValue): Promise<ReturnAnswer> {
    if (!query.state) return { show: 'nothing' };
    const found = this.flow(id, query.state);
    if (!found) return { show: 'unknown' };
    const { attempt, flow } = found;
    if (!sameSecret(browser(flow.id), flow.browser)) return { show: 'other_browser' };
    await this.finish(attempt, flow, query);
    return this.answerOf(attempt);
  }

  /** The person pasted the address of the return page, because their browser could not open it. */
  async paste(id: SignInServiceId, attemptId: string, text: string): Promise<SignInStatus> {
    const attempt = this.attempt(id, attemptId);
    const company = companyName(id);
    let address: URL;
    try {
      const trimmed = text.trim();
      address = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    } catch {
      throw new SignInRequestError(400, 'That is not an address. Copy the whole address of the last page, from its start to its end.');
    }
    if (address.pathname !== returnPath(id)) {
      throw new SignInRequestError(400, `That is not the last page. Agree on ${company}'s page first, then copy the address of the page that did not open.`);
    }
    const query = Object.fromEntries(address.searchParams) as ReturnQuery;
    const flow = attempt.flows.find((one) => sameSecret(query.state, one.state) && one.redirectUri === address.origin + address.pathname);
    if (!flow) throw new SignInRequestError(400, `That address is from another sign-in. Press the button, and copy the address of the page you get then.`);
    await this.finish(attempt, flow, query);
    return this.statusOf(attempt);
  }

  /** The person disconnected the tool: who is still on the company's page has to press again. */
  disconnected(id: string): void {
    for (const attempt of this.attempts.values()) {
      if (attempt.service !== id) continue;
      attempt.flows = attempt.flows.filter((flow) => flow.finishing);
      if (attempt.state === 'waiting' || attempt.state === 'connected') attempt.state = 'ready';
      Object.assign(attempt, { pressedAt: null, stuck: 0, account: null });
    }
  }

  /** Ends all of them: their links open nothing, one that came back already stores nothing, and whoever wants to go on presses again. */
  endAll(): void {
    this.attempts.clear();
    this.ends++;
  }

  // ---- What is kept ----

  private attempt(id: SignInServiceId, attemptId: string): Attempt {
    this.dropOld();
    const attempt = this.attempts.get(attemptId);
    if (attempt?.service !== id) throw new SignInRequestError(404, 'This sign-in is no longer open. Press the button again.');
    return attempt;
  }

  private flow(id: SignInServiceId, state: string): { attempt: Attempt; flow: Flow } | null {
    this.dropOld();
    for (const attempt of this.attempts.values()) {
      const flow = attempt.service === id ? attempt.flows.find((one) => sameSecret(state, one.state)) : undefined;
      if (flow) return { attempt, flow };
    }
    return null;
  }

  private dropOld(): void {
    const now = this.deps.now();
    for (const [key, attempt] of this.attempts) {
      attempt.flows = attempt.flows.filter((flow) => flow.finishing || flow.endsAt > now);
      // Who pressed in the last minutes may still come back.
      const awaited = attempt.state === 'finishing' || (attempt.state === 'waiting' && attempt.flows.length > 0);
      if (attempt.startedAt + ATTEMPT_MS <= now && !awaited) this.attempts.delete(key);
    }
  }

  private statusOf({ service, state, back, problem, account }: Attempt): SignInStatus {
    return { state, back, account, message: problem && problemWords(service, problem) };
  }

  private answerOf(attempt: Attempt): ReturnAnswer {
    if (attempt.state === 'connected') return { show: 'connected', account: attempt.account, done: attempt.done };
    if (attempt.state === 'failed') return { show: 'failed', problem: attempt.problem ?? 'not_understood', again: attempt.ticket };
    // Pressed again since: the page of an earlier trip has nothing left to finish.
    return { show: attempt.state === 'finishing' ? 'finishing' : 'unknown' };
  }

  // ---- To the company's page ----

  private async issuer(id: SignInServiceId): Promise<Issuer> {
    const known = this.issuers.get(id);
    if (known && this.deps.now() - known.readAt < ISSUER_FRESH_MS) return known.issuer;
    const issuer = await findIssuer(this.deps, this.deps.services[id]);
    this.issuers.set(id, { issuer, readAt: this.deps.now() });
    return issuer;
  }

  /** Whether the company can send this browser straight back to Dusk, as far as is known. */
  private returnsHere(id: SignInServiceId, origin: string): boolean {
    const own = new URL(origin);
    return isLoopbackUrl(own) || (own.protocol === 'https:' && this.deps.services[id].httpsReturn && !this.onlyLocal.has(id));
  }

  /** Where the company sends the person back to, and this install's registration with that address on it. */
  private async wayBack(attempt: Attempt, issuer: Issuer): Promise<{ redirectUri: string; app: StoredAppRegistration; back: SignInStatus['back'] }> {
    const { service: id, origin } = attempt;
    const here = origin + returnPath(id);
    const local = isLoopbackUrl(new URL(origin));
    let httpsRefused = false;
    if (!local && attempt.back === 'here' && this.returnsHere(id, origin)) {
      const name = `${id}:https`;
      const known = this.deps.tokenStore.getRegistration(name);
      // Pressed again with a registration from this very attempt: the address itself may be the trouble.
      if (!(attempt.stuck > 0 && known && Date.parse(known.registeredAt) >= attempt.startedAt)) {
        try {
          return { redirectUri: here, back: 'here', app: await this.registration(name, attempt, issuer, here, [here]) };
        } catch (error) {
          if (!turnedDown(error)) throw error;
          httpsRefused = true;
        }
      }
    }
    const { port } = new URL(this.deps.localOrigin);
    const redirectUri = local ? here : this.deps.localOrigin + returnPath(id);
    // Both names of this computer, so opening Dusk by the other one needs no second registration.
    const both = ['127.0.0.1', 'localhost'].map((host) => `http://${host}:${port}${returnPath(id)}`);
    const app = await this.registration(`${id}:loopback`, attempt, issuer, redirectUri, [...new Set([...both, redirectUri])]);
    // Noted only now: a service that turns every registration down says nothing about the address.
    if (httpsRefused) this.onlyLocal.add(id);
    return { redirectUri, app, back: local ? 'here' : 'paste' };
  }

  /** This install's registration, made once and used from then on. */
  private async registration(name: string, attempt: Attempt, issuer: Issuer, needed: string, addresses: string[]): Promise<StoredAppRegistration> {
    const running = this.registering.get(name);
    if (running) {
      const app = await running;
      if (app.redirectUris.includes(needed)) return app;
    }
    const known = this.deps.tokenStore.getRegistration(name);
    const works = known?.issuer === issuer.issuer && known.redirectUris.includes(needed)
      && (!known.endsAt || Date.parse(known.endsAt) > this.deps.now() + FLOW_MS);
    // A company that no longer knows this install says so on its own page, where Dusk cannot see it.
    // The sign then is a press that brought nothing back, and one new registration answers it.
    if (known && works && !(attempt.stuck > 0 && Date.parse(known.registeredAt) < attempt.startedAt)) return known;
    const service = this.deps.services[attempt.service];
    const making = registerApp(this.deps, service, issuer, addresses)
      .catch((error: unknown) => {
        if (!turnedDown(error) || addresses.length < 2) throw error;
        return registerApp(this.deps, service, issuer, [needed]);
      })
      .then((app) => {
        this.deps.tokenStore.setRegistration(name, app);
        return app;
      })
      .finally(() => this.registering.delete(name));
    this.registering.set(name, making);
    return making;
  }

  // ---- Back from the company's page ----

  /** Uses a flow once. Whoever comes with it again waits for the same end. */
  private finish(attempt: Attempt, flow: Flow, query: ReturnQuery): Promise<void> {
    if (flow.finishing) return flow.finishing;
    if (attempt.state === 'connected') return Promise.resolve();
    // Agreed in two tabs: the first one counts.
    const running = attempt.flows.find((one) => one.finishing && attempt.state === 'finishing');
    if (running) return running.finishing!;
    // Taken before the wait for another sign-in, so a Disconnect or a signing out during that wait counts too.
    const disconnects = this.deps.connectorStore.getDisconnectCount(attempt.service);
    const { ends } = this;
    Object.assign(attempt, { state: 'finishing', problem: null, pressedAt: null, stuck: 0 });
    const before = this.storing.get(attempt.service) ?? Promise.resolve();
    flow.finishing = before.then(() => this.connect(attempt, flow, query, disconnects, ends)).then(
      (account) => {
        Object.assign(attempt, { state: 'connected', account, done: secret() });
      },
      (error: unknown) => {
        // Whatever else went wrong, a signing out ended the link that would try again.
        Object.assign(attempt, { state: 'failed', problem: this.ends !== ends ? 'signed_out' : problemOf(error) });
      }
    );
    this.storing.set(attempt.service, flow.finishing);
    return flow.finishing;
  }

  private async connect(attempt: Attempt, flow: Flow, query: ReturnQuery, disconnects: number, ends: number): Promise<string> {
    const { service: id } = attempt;
    const service = this.deps.services[id];
    const { connectorStore } = this.deps;
    // Whose answer this is comes first. A service that says it names itself must do so.
    if (query.iss !== undefined ? query.iss !== flow.issuer.issuer : flow.issuer.namesItself) throw new SignInFailed('not_understood');
    if (query.error || !query.code) {
      if (query.error === 'access_denied') throw new SignInFailed('said_no');
      if (query.error === 'unauthorized_client' || query.error === 'invalid_client') this.forget(id, flow);
      throw new SignInFailed(query.error && Object.hasOwn(RETURNED_ERRORS, query.error) ? RETURNED_ERRORS[query.error] : 'not_understood');
    }
    // An earlier session that is just being ended, as after a Disconnect, ends before the new one is
    // made: some services end every session of a person with one of them.
    await this.deps.sessions.settled(id);
    // Signed out during those waits: no session is made that would only have to be ended again.
    if (this.ends !== ends) throw new SignInFailed('signed_out');
    // The same for one that could not be saved.
    this.deps.tokenStore.assertOpen();
    const generation = connectorStore.getGeneration(id);
    let grant: Grant;
    try {
      grant = await exchangeCode(this.deps, service, flow.issuer.tokenUrl, flow.app, { code: query.code, redirectUri: flow.redirectUri, verifier: flow.verifier });
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      if (error.problem === 'unknown_app') this.forget(id, flow);
      throw new SignInFailed(error.problem === 'refused' ? 'too_late' : problemOf(error));
    }
    const signIn: StoredSignIn = {
      resource: service.resource, issuer: flow.issuer.issuer, tokenUrl: flow.issuer.tokenUrl, revokeUrl: flow.issuer.revokeUrl,
      clientId: flow.app.clientId, clientSecret: flow.app.clientSecret, clientMethod: flow.app.clientMethod,
      accessEndsAt: grant.endsAt, accountId: null, facts: {},
    };
    let account: string;
    try {
      if (writesBeyond(grant.scopes, service.scopes).length > 0) throw new SignInFailed('more_access');
      const ask = this.deps.sessions.trial(id, grant.accessToken);
      const { person, list } = SERVICE_READS[id];
      const who = await person(ask, service).catch((error: unknown) => {
        if (error instanceof ServiceError && error.passing) return person(ask, service);
        throw error;
      });
      Object.assign(signIn, { accountId: who.id, facts: who.facts });
      // One real read, so the row says connected only when the items can be read. A service that is
      // just slow or busy now has refused nothing.
      const limit = AbortSignal.timeout(FIRST_READ_MS);
      const first = await list((tool, args) => ask(tool, args, limit), service, signIn).then((data) => ({ data }), (error: unknown) => {
        if (error instanceof ServiceError && (error.passing || error.problem === 'too_many')) return null;
        throw error;
      });
      if (connectorStore.getDisconnectCount(id) !== disconnects) throw new SignInFailed('disconnected');
      if (connectorStore.getGeneration(id) !== generation) throw new SignInFailed('replaced');
      if (this.ends !== ends) throw new SignInFailed('signed_out');
      account = this.store(id, grant, signIn, who, first);
    } catch (error) {
      // Nothing was stored, so the session must not live on at the service.
      await this.deps.sessions.drop({ connectorId: id, ...grant, signIn });
      throw error;
    }
    // Someone else may have been signed in before. The tool's row can then say whether that session ended.
    await this.deps.sessions.settled(id);
    if (connectorStore.getDisconnectCount(id) !== disconnects) throw new SignInFailed('disconnected');
    return account;
  }

  /** Stores the new account in one step, in place of whatever the tool was connected with. */
  private store(id: SignInServiceId, grant: Grant, signIn: StoredSignIn, who: SignedInPerson, first: { data: unknown } | null): string {
    const { connectorStore, tokenStore } = this.deps;
    const nowIso = new Date(this.deps.now()).toISOString();
    const accountLabel = who.place ? `${who.name}, ${who.place}` : who.name;
    const token: SignInToken = {
      connectorId: id, accessToken: grant.accessToken, refreshToken: grant.refreshToken, tokenType: 'Bearer',
      scope: grant.scopes.join(' '), scopes: grant.scopes,
      // A session that Dusk can renew has no end of its own.
      expiresAt: grant.refreshToken ? null : grant.endsAt,
      obtainedAt: nowIso, accountLabel, authMode: 'remote_oauth', signIn,
    };
    tokenStore.setToken(token);
    // Reads, renewals and checks that began for the account before this one stop here.
    const generation = connectorStore.bumpGeneration(id, nowIso);
    this.deps.holdFileKey(id);
    connectorStore.upsertConnector({
      id, tier: 'tier_b', status: 'connected', accountLabel, grantedScopes: token.scopes, tokenExpiresAt: token.expiresAt, connectedAt: nowIso,
      lastProbeAt: nowIso, lastProbeOk: true, lastProbeLatencyMs: null, lastProbeError: null, authMode: 'remote_oauth', metadata: {}, updatedAt: nowIso,
    });
    connectorStore.recordHealthEvent({
      connectorId: id, eventType: 'reauthenticated', status: 'ok', summary: `${toolName(id)} connected by signing in.`, createdAt: nowIso,
    });
    if (first) this.deps.reads.keep(id, generation, first.data);
    this.deps.onConnected(id);
    return accountLabel;
  }

  /** The service does not know this install any more, so the next press registers it again. */
  private forget(id: SignInServiceId, flow: Flow): void {
    for (const name of [`${id}:https`, `${id}:loopback`]) {
      if (this.deps.tokenStore.getRegistration(name)?.clientId === flow.app.clientId) this.deps.tokenStore.setRegistration(name, null);
    }
  }
}

/** Reasons a company names in the return address. Anything else is an answer Dusk does not know. */
const RETURNED_ERRORS: Record<string, SignInProblem> = {
  temporarily_unavailable: 'no_answer',
  server_error: 'no_answer',
  unauthorized_client: 'not_recognised',
  invalid_client: 'not_recognised',
};

function problemOf(error: unknown): SignInProblem {
  if (error instanceof SignInFailed) return error.problem;
  if (!(error instanceof ServiceError)) return 'not_saved';
  switch (error.problem) {
    case 'unreachable': return 'no_answer';
    case 'busy': return 'busy';
    case 'forbidden':
    case 'signed_out': return 'cannot_read';
    case 'unknown_app': return 'not_recognised';
    case 'no_site': return 'no_site';
    default: return 'not_understood';
  }
}
