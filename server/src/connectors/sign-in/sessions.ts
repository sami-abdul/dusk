import type { ConnectorStore } from '../store.js';
import type { EncryptedTokenStore } from '../token-store.js';
import type { StoredOAuthToken, StoredSignIn } from '../types.js';
import { endZohoSession, renewZohoSession, ZOHO_MAIL, ZOHO_RENEW_PAUSE_MS, zohoRegionOf } from '../zoho/oauth.js';
import { ServiceError } from './http.js';
import { endSession, renewSession, writesBeyond, type OAuthDeps } from './oauth.js';
import type { AskTool } from './reading.js';
import { within } from './reads.js';
import { isSignInServiceId, type SignInService, type SignInServiceId } from './services.js';
import { ToolsClient } from './tools-client.js';
import { leftoverWords } from './words.js';

/** The services whose sessions are held here: those a person signs in to in the browser, and Zoho Mail, where a code begins one. */
export type SessionId = SignInServiceId | typeof ZOHO_MAIL;
const isSessionId = (id: string): id is SessionId => id === ZOHO_MAIL || isSignInServiceId(id);

/** A stored sign-in whose session Dusk renews. */
export type SignInToken = StoredOAuthToken & { connectorId: SessionId; signIn: StoredSignIn };
/** What it takes to end a session. */
type Session = Pick<SignInToken, 'connectorId' | 'accessToken' | 'refreshToken' | 'signIn'>;

export function isSignInToken(token: StoredOAuthToken | null | undefined): token is SignInToken {
  return token?.authMode === 'remote_oauth' && Boolean(token.signIn) && isSessionId(token.connectorId);
}

/** A sign-in that failed early may not know whose it was. */
const maybeSamePerson = (a: StoredSignIn, b: StoredSignIn) => a.accountId === null || b.accountId === null || a.accountId === b.accountId;

/** A session is renewed this long before it ends, or a quarter of its life before when that is shorter. */
const RENEW_AHEAD_MS = 5 * 60_000;
/** After a renewal that got no clear answer, the next one waits this long or as long as the service asks for. */
const RENEW_PAUSE_MS = 30_000;
/** A renewed session that could not be written is tried again this often. Each try may hold Dusk up for seconds. */
const SAVE_PAUSE_MS = 60_000;
/** The longest anyone waits for renewals and endings under way. One request takes 8 seconds at most. */
const SETTLE_MS = 10_000;
/** How long a tool's row says that an earlier session may live on at its service. */
const LEFTOVER_MS = 24 * 60 * 60_000;

export interface SignInSessionsDeps extends OAuthDeps {
  services: Readonly<Record<SignInServiceId, SignInService>>;
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
}

/**
 * Reads with the sessions Dusk holds, and renews each quietly before it ends. Every call names the
 * generation of the account it is for: once the person disconnects or connects again, nothing more
 * is sent and nothing that comes back is used.
 */
export class SignInSessions {
  private readonly clients = new Map<SignInServiceId, { accessToken: string; client: ToolsClient }>();
  /** Under way, each named by its service first. */
  private readonly renewals = new Map<string, Promise<SignInToken>>();
  private readonly endings = new Map<string, Promise<boolean>>();
  private readonly pauses = new Map<SessionId, { key: string; until: number; error: ServiceError }>();
  /** Renewed sessions that could not be written yet. The store still holds the one before, `from`, which is used up. */
  private readonly unsaved = new Map<SessionId, { from: string; token: SignInToken; tryAt: number }>();
  /** Services that did not say they ended an earlier session, with the generation of the account since. */
  private readonly leftovers = new Map<SessionId, { generation: number; at: number }>();
  private closed = false;

  constructor(private readonly deps: SignInSessionsDeps) {
    // Whatever takes the place of a sign-in, and a Disconnect, ends its session at the service. A
    // renewal is the same session. An older one of the same person is left to run out: some services
    // end every session of a person with one of them.
    deps.tokenStore.onReplaced = (previous, next) => {
      if (!isSignInToken(previous)) return;
      const last = this.newest(previous);
      this.unsaved.delete(previous.connectorId);
      if (!isSignInToken(next) || !maybeSamePerson(previous.signIn, next.signIn) || this.isAnother(last, next)) void this.end(last);
    };
  }

  /** The signed-in account of a service, or null when it is connected another way or not at all. */
  account(id: string): { service: SessionId; generation: number; signIn: StoredSignIn } | null {
    if (!isSessionId(id)) return null;
    const token = this.deps.tokenStore.getToken(id);
    return isSignInToken(token) ? { service: id, generation: this.deps.connectorStore.getGeneration(id), signIn: token.signIn } : null;
  }

  /** The reading tools of the account that is signed in now. */
  reader(id: SignInServiceId, generation: number): AskTool {
    return (tool, args) => this.use(id, generation, (token) => this.ask(id, token, tool, args));
  }

  /** Calls the service with the session of this account, renewed before it ends. When the service ended it early, it calls once more, except for what may happen only `once`. */
  async use<T>(id: SessionId, generation: number, call: (token: SignInToken) => Promise<T>, once = false): Promise<T> {
    this.save(id);
    let token = this.current(id, generation);
    if (this.endsSoon(token)) {
      token = await this.renew(id, generation, token).catch((error: unknown) => {
        // Nothing was decided, and the session still has some time left.
        if (error instanceof ServiceError && error.problem !== 'signed_out' && error.problem !== 'gone' && !this.ended(token)) return token;
        throw error;
      });
    }
    const answer = await call(token).catch(async (error: unknown) => {
      if (once || !(error instanceof ServiceError) || error.problem !== 'signed_out') throw error;
      // The service ended this session early. One renewal and one more try, and then it counts.
      return call(await this.renew(id, generation, token));
    });
    this.current(id, generation);
    return answer;
  }

  /** The reading tools of a session that is not stored yet. */
  trial(id: SignInServiceId, accessToken: string): (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown> {
    const client = new ToolsClient(this.deps.services[id], this.deps);
    return (tool, args, signal) => client.call(tool, args, { accessToken, signal });
  }

  /** Ends a session that was never stored, as after a sign-in that failed. Another one of the same person must live on. */
  async drop(session: Session): Promise<void> {
    if (session.connectorId === ZOHO_MAIL || !this.hasAnother(session)) await this.end(session, false);
  }

  /** After a Disconnect: waits for its session to end, and for one that a renewal under way still brings. */
  async disconnected(id: string): Promise<{ ended: boolean; note: string | null }> {
    if (!isSessionId(id)) return { ended: false, note: null };
    const ended = (await this.settled(id)) && this.leftover(id) === null;
    this.leftovers.delete(id);
    return { ended, note: ended ? null : leftoverWords(id) };
  }

  /** What the person should know of an earlier session that its service did not say it ended. */
  leftover(id: string): string | null {
    const left = isSessionId(id) ? this.leftovers.get(id) : undefined;
    const isNow = left?.generation === this.deps.connectorStore.getGeneration(id) && this.deps.now() - left.at < LEFTOVER_MS;
    return isNow ? leftoverWords(id as SessionId, true) : null;
  }

  /** Waits until no session of a service, or of any, is being renewed or ended. False when that takes too long. */
  settled(id: string | null, limitMs = SETTLE_MS): Promise<boolean> {
    const underWay = () => [...this.renewals, ...this.endings].filter(([key]) => id === null || key.startsWith(`${id}:`)).map(([, work]) => work);
    const over = async () => {
      // A renewal can be followed by an ending, so it looks again.
      for (let work = underWay(); work.length > 0; work = underWay()) await Promise.allSettled(work);
      return true;
    };
    return within(over(), limitMs, false);
  }

  /**
   * Ends all reading. Waits for renewals under way, as the service has ended the session before each,
   * and for endings. Neither can hold Dusk up for long.
   */
  async close(limitMs?: number): Promise<void> {
    this.closed = true;
    await this.settled(null, limitMs);
    for (const id of this.unsaved.keys()) this.save(id, true);
  }

  /**
   * Ends a session at the service, once however many ask for it. When the service does not say that it
   * did, or offers no way, the tool's row says so. Not for one Dusk never `used`, which nobody holds.
   */
  private end({ connectorId: id, accessToken, refreshToken, signIn }: Session, used = true): Promise<boolean> {
    const key = `${id}:${accessToken}`;
    let ending = this.endings.get(key);
    if (!ending) {
      const asked = id === ZOHO_MAIL ? endZohoSession(this.deps, signIn, refreshToken) : endSession(this.deps, signIn, { accessToken, refreshToken });
      ending = asked.then((ended) => {
        if (!ended && used && !this.closed) this.leftovers.set(id, { generation: this.deps.connectorStore.getGeneration(id), at: this.deps.now() });
        return ended;
      }).finally(() => this.endings.delete(key));
      this.endings.set(key, ending);
    }
    return ending;
  }

  /**
   * Whether the store may hold another session of the same person. Some services end every session of
   * a person with one of them, so this one is then left to run out.
   */
  private hasAnother({ connectorId, accessToken, signIn }: Session): boolean {
    const stored = this.deps.tokenStore.getToken(connectorId);
    return isSignInToken(stored) && stored.accessToken !== accessToken && maybeSamePerson(stored.signIn, signIn);
  }

  /** Zoho ends one session alone, and lets a person have twenty. So the one before goes, also when it was the same person's. */
  private isAnother(last: SignInToken, next: SignInToken): boolean {
    return last.connectorId === ZOHO_MAIL && last.refreshToken !== next.refreshToken;
  }

  private current(id: SessionId, generation: number): SignInToken {
    const token = !this.closed && this.deps.connectorStore.getGeneration(id) === generation ? this.deps.tokenStore.getToken(id) : null;
    if (!isSignInToken(token)) throw new ServiceError('gone');
    // A session is sent to the address it was made for and to no other.
    const isItsPlace = id === ZOHO_MAIL ? zohoRegionOf(token.signIn) !== null : token.signIn.resource === this.deps.services[id].resource;
    if (!isItsPlace) throw new ServiceError('signed_out');
    return this.newest(token);
  }

  /** The session the service knows: the stored one, or the one it was renewed to when that is not written yet. */
  private newest(stored: SignInToken): SignInToken {
    const kept = this.unsaved.get(stored.connectorId);
    return kept?.from === stored.accessToken ? kept.token : stored;
  }

  /** Writes a renewed session in place of the one before. When that fails, Dusk goes on with it from memory and writes it later. */
  private save(id: SessionId, atOnce = false): void {
    const kept = this.unsaved.get(id);
    if (!kept || (!atOnce && this.deps.now() < kept.tryAt)) return;
    kept.tryAt = this.deps.now() + SAVE_PAUSE_MS;
    try {
      if (this.deps.tokenStore.getToken(id)?.accessToken === kept.from) this.deps.tokenStore.setToken(kept.token);
      this.unsaved.delete(id);
    } catch (error) {
      const { code, name } = error as NodeJS.ErrnoException;
      console.warn(`[sign-in] the renewed session of ${id} could not be written and stays in memory: ${code ?? name}`);
    }
  }

  private async ask(id: SignInServiceId, token: SignInToken, tool: string, args: Record<string, unknown>): Promise<unknown> {
    // A renewed session greets the service anew: one greeting may belong to one session.
    let known = this.clients.get(id);
    if (known?.accessToken !== token.accessToken) {
      known = { accessToken: token.accessToken, client: new ToolsClient(this.deps.services[id], this.deps) };
      this.clients.set(id, known);
    }
    return known.client.call(tool, args, { accessToken: token.accessToken });
  }

  private timeLeft(token: SignInToken): number {
    const endsAt = token.signIn.accessEndsAt;
    return endsAt ? Date.parse(endsAt) - this.deps.now() : Infinity;
  }

  private ended(token: SignInToken): boolean {
    return this.timeLeft(token) <= 0;
  }

  private endsSoon(token: SignInToken): boolean {
    const life = token.signIn.accessEndsAt ? Date.parse(token.signIn.accessEndsAt) - Date.parse(token.obtainedAt) : Infinity;
    return this.timeLeft(token) <= Math.min(RENEW_AHEAD_MS, life / 4);
  }

  /** One renewal at a time: a service may take each renewal token only once. */
  private renew(id: SessionId, generation: number, stale: SignInToken): Promise<SignInToken> {
    const key = `${id}:${generation}`;
    let running = this.renewals.get(key);
    if (!running) {
      const pause = this.pauses.get(id);
      const left = pause?.key === key ? pause.until - this.deps.now() : 0;
      if (pause && left > 0) {
        const { problem, retryAfterMs, answered } = pause.error;
        return Promise.reject(new ServiceError(problem, retryAfterMs === null ? null : left, answered));
      }
      running = this.renewNow(id, generation, stale).catch((error: unknown) => {
        if (error instanceof ServiceError && error.problem !== 'signed_out' && error.problem !== 'gone') {
          this.pauses.set(id, { key, until: this.deps.now() + Math.max(id === ZOHO_MAIL ? ZOHO_RENEW_PAUSE_MS : RENEW_PAUSE_MS, error.retryAfterMs ?? 0), error });
        }
        throw error;
      }).finally(() => this.renewals.delete(key));
      this.renewals.set(key, running);
    }
    return running;
  }

  private async renewNow(id: SessionId, generation: number, stale: SignInToken): Promise<SignInToken> {
    const stored = this.current(id, generation);
    if (stored.accessToken !== stale.accessToken) return stored;
    if (!stored.refreshToken) throw new ServiceError('signed_out');
    let grant;
    try {
      grant = id === ZOHO_MAIL ? await renewZohoSession(this.deps, stored.signIn, stored.refreshToken)
        : await renewSession(this.deps, stored.signIn, stored.refreshToken, stored.scopes);
    } catch (error) {
      if (error instanceof ServiceError && ['refused', 'unknown_app', 'wrong_secret'].includes(error.problem)) throw new ServiceError('signed_out');
      throw error;
    }
    const renewed: SignInToken = {
      ...stored,
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken ?? stored.refreshToken,
      scopes: grant.scopes,
      scope: grant.scopes.join(' '),
      obtainedAt: new Date(this.deps.now()).toISOString(),
      signIn: { ...stored.signIn, accessEndsAt: grant.endsAt },
    };
    // Checked in the same step as the write. A session made for an account that is gone is ended.
    const gone = this.deps.connectorStore.getGeneration(id) !== generation;
    if (gone || writesBeyond(grant.scopes, stored.scopes).length > 0) {
      if (!gone || !this.hasAnother(renewed)) await this.end(renewed);
      throw new ServiceError(gone ? 'gone' : 'signed_out');
    }
    // The service has ended the one before, so this one must outlive a write that fails.
    this.unsaved.set(id, { from: this.unsaved.get(id)?.from ?? stored.accessToken, token: renewed, tryAt: 0 });
    this.save(id);
    return renewed;
  }
}
