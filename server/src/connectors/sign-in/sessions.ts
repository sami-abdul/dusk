import type { ConnectorStore } from '../store.js';
import type { EncryptedTokenStore } from '../token-store.js';
import type { StoredOAuthToken, StoredSignIn } from '../types.js';
import { ServiceError } from './http.js';
import { endSession, renewSession, writesBeyond, type OAuthDeps } from './oauth.js';
import type { AskTool } from './reading.js';
import { isSignInServiceId, type SignInService, type SignInServiceId } from './services.js';
import { ToolsClient } from './tools-client.js';

/** A stored sign-in made in the browser. */
export type SignInToken = StoredOAuthToken & { signIn: StoredSignIn };

export function isSignInToken(token: StoredOAuthToken | null | undefined): token is SignInToken {
  return token?.authMode === 'remote_oauth' && Boolean(token.signIn);
}

/** A session is renewed this long before it ends, or a quarter of its life before when that is shorter. */
const RENEW_AHEAD_MS = 5 * 60_000;
/** After a renewal that got no clear answer, the next one waits this long or as long as the service asks for. */
const RENEW_PAUSE_MS = 30_000;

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
  private readonly renewals = new Map<string, Promise<SignInToken>>();
  private readonly pauses = new Map<SignInServiceId, { key: string; until: number; error: ServiceError }>();
  private readonly endings = new Map<string, Promise<boolean>>();
  private closed = false;

  constructor(private readonly deps: SignInSessionsDeps) {
    // Whatever takes the place of a sign-in, and a Disconnect, ends its session at the service. A
    // renewal is the same session. An older one of the same person is left to run out: some services
    // end every session of a person with one of them.
    deps.tokenStore.onReplaced = (previous, next) => {
      if (!isSignInToken(previous)) return;
      if (isSignInToken(next) && next.signIn.accountId === previous.signIn.accountId) return;
      void this.end(previous);
    };
  }

  /** The signed-in account of a service, or null when it is connected another way or not at all. */
  account(id: string): { service: SignInServiceId; generation: number; signIn: StoredSignIn } | null {
    if (!isSignInServiceId(id)) return null;
    const token = this.deps.tokenStore.getToken(id);
    return isSignInToken(token) ? { service: id, generation: this.deps.connectorStore.getGeneration(id), signIn: token.signIn } : null;
  }

  /** The reading tools of the account that is signed in now. */
  reader(id: SignInServiceId, generation: number): AskTool {
    return async (tool, args) => {
      let token = this.current(id, generation);
      if (this.endsSoon(token)) {
        token = await this.renew(id, generation, token).catch((error: unknown) => {
          // Nothing was decided, and the session still has some time left.
          if (error instanceof ServiceError && error.problem !== 'signed_out' && error.problem !== 'gone' && !this.ended(token)) return token;
          throw error;
        });
      }
      try {
        return await this.ask(id, generation, token, tool, args);
      } catch (error) {
        if (!(error instanceof ServiceError) || error.problem !== 'signed_out') throw error;
        // The service ended this session early. One renewal and one more try, and then it counts.
        return this.ask(id, generation, await this.renew(id, generation, token), tool, args);
      }
    };
  }

  /** The reading tools of a session that is not stored yet. */
  trial(id: SignInServiceId, accessToken: string): (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown> {
    const client = new ToolsClient(this.deps.services[id], this.deps);
    return (tool, args, signal) => client.call(tool, args, { accessToken, signal });
  }

  /**
   * Ends a session at the service. False when it offers no way, or did not say that it did. Whoever
   * asks for the same session meanwhile gets the same answer.
   */
  end(token: StoredOAuthToken): Promise<boolean> {
    if (!isSignInToken(token)) return Promise.resolve(false);
    let ending = this.endings.get(token.accessToken);
    if (!ending) {
      ending = endSession(this.deps, token.signIn, token).finally(() => this.endings.delete(token.accessToken));
      this.endings.set(token.accessToken, ending);
    }
    return ending;
  }

  /** Ends all reading. Settles once a renewal under way is stored: the service has ended the session before it. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.renewals.values());
  }

  private current(id: SignInServiceId, generation: number): SignInToken {
    const token = !this.closed && this.deps.connectorStore.getGeneration(id) === generation ? this.deps.tokenStore.getToken(id) : null;
    if (!isSignInToken(token)) throw new ServiceError('gone');
    // A session is sent to the address it was made for and to no other.
    if (token.signIn.resource !== this.deps.services[id].resource) throw new ServiceError('signed_out');
    return token;
  }

  private async ask(id: SignInServiceId, generation: number, token: SignInToken, tool: string, args: Record<string, unknown>): Promise<unknown> {
    // A renewed session greets the service anew: one greeting may belong to one session.
    let known = this.clients.get(id);
    if (known?.accessToken !== token.accessToken) {
      known = { accessToken: token.accessToken, client: new ToolsClient(this.deps.services[id], this.deps) };
      this.clients.set(id, known);
    }
    const data = await known.client.call(tool, args, { accessToken: token.accessToken });
    this.current(id, generation);
    return data;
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
  private renew(id: SignInServiceId, generation: number, stale: SignInToken): Promise<SignInToken> {
    const key = `${id}:${generation}`;
    let running = this.renewals.get(key);
    if (!running) {
      const pause = this.pauses.get(id);
      if (pause?.key === key && this.deps.now() < pause.until) return Promise.reject(pause.error);
      running = this.renewNow(id, generation, stale).catch((error: unknown) => {
        if (error instanceof ServiceError && error.problem !== 'signed_out' && error.problem !== 'gone') {
          this.pauses.set(id, { key, until: this.deps.now() + Math.max(RENEW_PAUSE_MS, error.retryAfterMs ?? 0), error });
        }
        throw error;
      }).finally(() => this.renewals.delete(key));
      this.renewals.set(key, running);
    }
    return running;
  }

  private async renewNow(id: SignInServiceId, generation: number, stale: SignInToken): Promise<SignInToken> {
    const stored = this.current(id, generation);
    if (stored.accessToken !== stale.accessToken) return stored;
    if (!stored.refreshToken) throw new ServiceError('signed_out');
    let grant;
    try {
      grant = await renewSession(this.deps, stored.signIn, stored.refreshToken, stored.scopes);
    } catch (error) {
      if (error instanceof ServiceError && (error.problem === 'refused' || error.problem === 'unknown_app')) throw new ServiceError('signed_out');
      throw error;
    }
    const obtainedAt = new Date(this.deps.now()).toISOString();
    const refreshToken = grant.refreshToken ?? stored.refreshToken;
    // Checked in the same step as the write. A session made for an account that is gone is ended.
    const gone = this.deps.connectorStore.getGeneration(id) !== generation || !this.deps.tokenStore.hasToken(id);
    if (gone || writesBeyond(grant.scopes, stored.scopes).length > 0) {
      await endSession(this.deps, stored.signIn, { accessToken: grant.accessToken, refreshToken });
      throw new ServiceError(gone ? 'gone' : 'signed_out');
    }
    const renewed: SignInToken = {
      ...stored,
      accessToken: grant.accessToken,
      refreshToken,
      scopes: grant.scopes,
      scope: grant.scopes.join(' '),
      obtainedAt,
      signIn: { ...stored.signIn, accessEndsAt: grant.endsAt },
    };
    this.deps.tokenStore.setToken(renewed);
    return renewed;
  }
}
