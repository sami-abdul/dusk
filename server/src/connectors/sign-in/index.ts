import type { ConnectorStore } from '../store.js';
import type { EncryptedTokenStore } from '../token-store.js';
import { SignInAttempts } from './attempts.js';
import { ServiceError } from './http.js';
import type { TaskLists } from './reading.js';
import { paced, SignedInReads } from './reads.js';
import { SERVICE_READS, TASK_PACE_MS, TASK_READS, type ServiceLists, type TaskServiceId } from './service-reads.js';
import { isSignInServiceId, SIGN_IN_SERVICES, type SignInService, type SignInServiceId } from './services.js';
import { SignInSessions } from './sessions.js';
import { readProblemWords, signedOutWords, toolName, useKeyWords } from './words.js';

export { ServiceError } from './http.js';
export { MOST_MOVED, MOST_TASKS } from './reading.js';
export type { NamedPart, SignedInIssue, SignedInIssues, SignedInTask, TaskLists, TaskPlace } from './reading.js';
export { untilStopped } from './reads.js';
export { registerSignInRoutes, SIGN_IN_OPEN_ROUTE, SIGN_IN_RETURN_ROUTE } from './routes.js';
export { isSignInServiceId, type SignInService, type SignInServiceId } from './services.js';
export { CUT_SHORT_WORDS, failedReadWords, missingWords, readProblemWords, useKeyWords } from './words.js';

/** Stand-ins for the companies, for tests. */
export interface SignInStandIns {
  services?: Readonly<Record<SignInServiceId, SignInService>>;
  fetch?: typeof fetch;
  /** The pause between two requests of a long read. */
  paceMs?: number;
  /** The pause before a first read of a Zoho mailbox is tried again. */
  againMs?: number;
}

export interface SignInOptions extends SignInStandIns {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  allowedOrigins: ReadonlySet<string>;
  /** Dusk's address on the computer it runs on. */
  localOrigin: string;
  /** Why a sign-in could not bring in this tool's items here, as a sentence without its dot, or null when it can. */
  noSignIn: (id: string) => string | null;
  holdFileKey: (id: string) => void;
  onConnected: (id: string) => void;
  now: () => number;
}

/** Signing in to a tool in the browser: what is under way, the sessions it made, and reading with them. */
export interface SignIn {
  attempts: SignInAttempts;
  sessions: SignInSessions;
  /** The person's items at a service, read at most once a minute. For the account of `generation` only. */
  list<Id extends SignInServiceId>(id: Id, generation: number): Promise<ServiceLists[Id]>;
  /** Every task of a project, however it ended. It asks the service each time, with a pause between two requests. */
  tasks(id: TaskServiceId, generation: number): TaskLists;
  /** Lets the next `list` ask the service, also when the last one failed less than a minute ago. */
  askAgain(id: string): void;
  /** Asks a service who is signed in. `words` is a sentence for the person. */
  check(id: string, generation: number): Promise<{ state: 'ok' | 'signed_out' | 'failed'; words: string }>;
}

export function createSignIn(options: SignInOptions): SignIn {
  const { connectorStore, tokenStore, now, noSignIn, services = SIGN_IN_SERVICES } = options;
  const deps = { services, connectorStore, tokenStore, now, fetch: options.fetch ?? ((input, init) => fetch(input, init)) } satisfies Partial<SignInOptions>;
  const sessions = new SignInSessions(deps);
  const reads = new SignedInReads(now);
  const accountOf = (id: SignInServiceId, generation: number) => {
    const account = sessions.account(id);
    if (account?.generation !== generation) throw new ServiceError('gone');
    return account;
  };
  return {
    attempts: new SignInAttempts({
      ...deps, sessions, reads, noSignIn,
      allowedOrigins: options.allowedOrigins, localOrigin: options.localOrigin, holdFileKey: options.holdFileKey, onConnected: options.onConnected,
    }),
    sessions,
    async list<Id extends SignInServiceId>(id: Id, generation: number) {
      const { signIn } = accountOf(id, generation);
      return reads.read(id, generation, () => SERVICE_READS[id].list(sessions.reader(id, generation), services[id], signIn));
    },
    tasks(id, generation) {
      const { signIn } = accountOf(id, generation);
      return TASK_READS[id](paced(sessions.reader(id, generation), options.paceMs ?? TASK_PACE_MS[id]), services[id], signIn);
    },
    askAgain(id) {
      if (isSignInServiceId(id)) reads.askAgain(id);
    },
    async check(id, generation) {
      if (!isSignInServiceId(id)) return { state: 'failed', words: 'This tool has no sign-in to check.' };
      const reason = noSignIn(id);
      if (reason) return { state: 'failed', words: `${reason}. ${useKeyWords(id)}` };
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
