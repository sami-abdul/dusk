import type { ConnectorStore } from '../store.js';
import type { EncryptedTokenStore } from '../token-store.js';
import type { StoredSignIn } from '../types.js';
import { SignInAttempts } from './attempts.js';
import { ServiceError } from './http.js';
import type { AskTool } from './reading.js';
import { SignedInReads } from './reads.js';
import { SERVICE_READS, type ServiceList } from './service-reads.js';
import { isSignInServiceId, SIGN_IN_SERVICES, type SignInService, type SignInServiceId } from './services.js';
import { SignInSessions } from './sessions.js';
import { readProblemWords, signedOutWords, toolName } from './words.js';

export { ServiceError } from './http.js';
export type { SignedInIssue, SignedInIssues } from './reading.js';
export { answerWithin } from './reads.js';
export { registerSignInRoutes, SIGN_IN_OPEN_ROUTE, SIGN_IN_RETURN_ROUTE } from './routes.js';
export { isSignInServiceId, type SignInService, type SignInServiceId } from './services.js';
export { disconnectNote, readProblemWords } from './words.js';

/** Stand-ins for the companies, for tests. */
export interface SignInStandIns {
  services?: Readonly<Record<SignInServiceId, SignInService>>;
  fetch?: typeof fetch;
}

export interface SignInOptions extends SignInStandIns {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  allowedOrigins: ReadonlySet<string>;
  /** Dusk's address on the computer it runs on. */
  localOrigin: string;
  holdFileKey: (id: string) => void;
  onConnected: (id: string) => void;
  now: () => number;
}

/** Signing in to a tool in the browser: what is under way, the sessions it made, and reading with them. */
export interface SignIn {
  attempts: SignInAttempts;
  sessions: SignInSessions;
  /** The person's items at a service, read at most once a minute. For the account of `generation` only. */
  list<Id extends SignInServiceId>(id: Id, generation: number): Promise<ServiceList<Id>>;
  /** Asks a service who is signed in. `words` is a sentence for the person. */
  check(id: string, generation: number): Promise<{ state: 'ok' | 'signed_out' | 'failed'; words: string }>;
}

export function createSignIn(options: SignInOptions): SignIn {
  const { connectorStore, tokenStore, now, services = SIGN_IN_SERVICES } = options;
  const deps = { services, connectorStore, tokenStore, now, fetch: options.fetch ?? ((input, init) => fetch(input, init)) } satisfies Partial<SignInOptions>;
  const sessions = new SignInSessions(deps);
  const reads = new SignedInReads(now);
  return {
    attempts: new SignInAttempts({
      ...deps, sessions, reads,
      allowedOrigins: options.allowedOrigins, localOrigin: options.localOrigin, holdFileKey: options.holdFileKey, onConnected: options.onConnected,
    }),
    sessions,
    async list<Id extends SignInServiceId>(id: Id, generation: number) {
      const account = sessions.account(id);
      if (account?.generation !== generation) throw new ServiceError('gone');
      const load = SERVICE_READS[id].list as (ask: AskTool, service: SignInService, account: StoredSignIn) => Promise<ServiceList<Id>>;
      return reads.read(id, generation, () => load(sessions.reader(id, generation), services[id], account.signIn));
    },
    async check(id, generation) {
      if (!isSignInServiceId(id)) return { state: 'failed', words: 'This tool has no sign-in to check.' };
      try {
        await SERVICE_READS[id].person(sessions.reader(id, generation), services[id]);
        return { state: 'ok', words: `${toolName(id)} accepts this sign-in.` };
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error;
        return error.problem === 'signed_out'
          ? { state: 'signed_out', words: signedOutWords(id) }
          : { state: 'failed', words: `${toolName(id)} ${readProblemWords(id, error)}.` };
      }
    },
  };
}
