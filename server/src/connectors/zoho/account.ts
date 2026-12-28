import { BRAND } from '@dusk/shared/brand';
import { isZohoRegion, ZOHO_RIGHTS, type ZohoRegion } from '@dusk/shared';
import { ApiKeyInputError, type ApiKeyValues } from '../api-keys.js';
import { atMost } from '../../at-most.js';
import { pauseLeftMs, ServiceError } from '../sign-in/http.js';
import type { OAuthDeps } from '../sign-in/oauth.js';
import type { SignInSessions, SignInToken } from '../sign-in/sessions.js';
import type { ConnectorStore } from '../store.js';
import type { EncryptedTokenStore } from '../token-store.js';
import type { StoredSignIn } from '../types.js';
import { readFolders, readMailbox, readPage, zohoAsk, type ZohoAsk, type ZohoMailbox, type ZohoPage } from './mail.js';
import { exchangeZohoCode, ZOHO_MAIL, zohoPlaces, zohoRegionOf } from './oauth.js';

/**
 * The person's Zoho mailbox: connecting it with a client they made and a code, what is kept of it, and calling it.
 * The client's secret and the session stand in the encrypted store. What is noted beside the connection names the
 * mailbox and how far it was read, and none of it opens anything.
 */

/** How many of the newest mails are read when a mailbox is connected, and at each later look. */
export const ZOHO_PAGE = 30;

/** What is kept of a connected mailbox, beside the connection. */
export interface ZohoNotes {
  mailbox: string;
  own: string[];
  send: string[];
  inbox: string;
  sent: string;
  /** Mail that came after this moment counts, opened or not. It belongs to the mailbox, so signing in again keeps it. */
  since: number;
  /** The mails that were there before and unread when the mailbox was connected. */
  first: string[];
  /** Everything up to this moment has been looked at. */
  looked: number;
  /** Whether reading a text leaves its mail unread, once that was tried, and when. */
  tried?: { keeps: boolean; at: number };
  /** The same for reading only the headers. */
  triedHeaders?: { keeps: boolean; at: number };
}

/** Why connecting did not work. The code is used up, so the person needs a new one. */
export class ZohoRefusal extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

const NEW_CODE = 'Then make a new code.';
/** A code cannot be used again, so the first reads after it are tried a few times. */
const TRIES = 3;
/** How many things Zoho is asked for at the same time, by the Inbox and by a look together. */
const AT_THE_SAME_TIME = 3;

function exchangeWords(error: unknown, region: ZohoRegion): string {
  switch (error instanceof ServiceError ? error.problem : null) {
    case 'refused': return 'This code ran out or was used before. Make a new one, paste it and press Connect right away.';
    case 'unknown_app': return `Zoho does not know this client ID for ${region}. Check the address where you open Zoho Mail, and the client ID. ${NEW_CODE}`;
    case 'wrong_secret': return `This client secret does not belong to this client ID. Copy it again from the tab Client Secret. ${NEW_CODE}`;
    case 'busy': return 'Zoho got too many tries and asks to wait. Try again in ten minutes, with a new code.';
    case 'unreachable': return 'Zoho did not answer. Try again in a moment, with a new code.';
    default: return `Zoho sent an answer that ${BRAND.name} does not understand. Try again, with a new code.`;
  }
}

function firstReadWords(error: unknown): string {
  const problem = error instanceof ServiceError ? error.problem : null;
  if (problem === 'forbidden' || problem === 'signed_out') {
    return `This code does not let ${BRAND.name} read your mail. Copy all the rights into the field Scope, make a new code and connect again.`;
  }
  if (problem === 'unreachable' || problem === 'busy') return 'Zoho took the code and then did not answer. Try again in a moment, with a new code.';
  return `${BRAND.name} could not find your Inbox at Zoho. Try again, with a new code.`;
}

const LABELS = { clientId: 'client ID', clientSecret: 'client secret', code: 'code' } as const;
function valueOf(values: ApiKeyValues, field: keyof typeof LABELS): string {
  const value = (values[field] ?? '').trim();
  if (!value) throw new ApiKeyInputError(`Paste the ${LABELS[field]}.`);
  if (!/^[\x21-\x7e]+$/.test(value)) throw new ApiKeyInputError(`The ${LABELS[field]} has spaces in it. Paste it again.`);
  return value;
}

export interface ZohoDeps extends OAuthDeps {
  connectorStore: ConnectorStore;
  tokenStore: EncryptedTokenStore;
  sessions: SignInSessions;
  /** The pause before a first read is tried again. */
  againMs?: number;
}

export type ZohoAccount = ReturnType<typeof createZohoAccount>;

export function createZohoAccount({ connectorStore, tokenStore, sessions, againMs = 1_000, ...deps }: ZohoDeps) {
  const { now } = deps;
  const stored = () => sessions.account(ZOHO_MAIL);

  const notes = (): ZohoNotes | null => (connectorStore.getConnector(ZOHO_MAIL)?.metadata.zoho as ZohoNotes | undefined) ?? null;

  /** Keeps what a look at the mailbox found out. Nothing is written for an account that is gone. */
  const note = (generation: number, change: Partial<ZohoNotes>): void => {
    const state = connectorStore.getConnector(ZOHO_MAIL);
    const before = notes();
    if (!state || !before || connectorStore.getGeneration(ZOHO_MAIL) !== generation) return;
    const after = { ...before, ...change };
    if (JSON.stringify(after) === JSON.stringify(before)) return;
    connectorStore.upsertConnector({ ...state, metadata: { ...state.metadata, zoho: after } });
  };

  /**
   * Until when Zoho wants to be left alone, whoever had asked. What runs by itself heeds it, and what the person presses is tried.
   * Of several pauses the longest one counts, and one that an account from before was told is not for this one.
   */
  let rest: { generation: number; until: number } | null = null;
  const restMs = (generation: number): number => (rest?.generation === generation ? pauseLeftMs(rest.until, now()) : 0);
  const askAgain = (): void => { rest = null; };

  const inTurn = atMost(AT_THE_SAME_TIME);
  /**
   * Calls the mailbox of this account with its session. What sends something is called once, whatever comes back, and at once.
   * Everything that is read shares its turns, whoever asks. Only what a person waits for, such as a reply, goes beside them.
   */
  const ask = (generation: number, isAtOnce = false): ZohoAsk => (path, options) => {
    if (isAtOnce || options?.body !== undefined) return call(generation, path, options);
    const before = rest;
    return inTurn(() => {
      // Zoho asked to wait while this one waited for its turn.
      if (rest !== before && restMs(generation) > 0) throw new ServiceError('busy', restMs(generation));
      return call(generation, path, options);
    });
  };
  const call = async (generation: number, ...[path, options]: Parameters<ZohoAsk>): Promise<unknown> => {
    try {
      return await sessions.use(ZOHO_MAIL, generation, (token) => zohoAsk(deps, token.signIn.resource, token.accessToken)(path, options), options?.body !== undefined);
    } catch (error) {
      if (error instanceof ServiceError && error.problem === 'busy' && generation === connectorStore.getGeneration(ZOHO_MAIL)) {
        rest = { generation, until: now() + Math.max(restMs(generation), error.waitMs ?? 0) };
      }
      throw error;
    }
  };

  /** The client that a sign-in which ended was made with. A new code is then all that is missing. */
  const keptClient = (): StoredSignIn | null => {
    if (connectorStore.getConnector(ZOHO_MAIL)?.status !== 'expired' || tokenStore.closed()) return null;
    const signIn = stored()?.signIn;
    return signIn?.clientSecret && zohoRegionOf(signIn) ? signIn : null;
  };

  const readValues = (values: ApiKeyValues) => {
    const kept = values.clientId?.trim() || values.clientSecret?.trim() ? null : keptClient();
    if (kept) return { region: zohoRegionOf(kept)!, clientId: kept.clientId, clientSecret: kept.clientSecret!, code: valueOf(values, 'code') };
    const region = values.region?.trim() || 'zoho.com';
    if (!isZohoRegion(region)) throw new ApiKeyInputError('Pick the address where you open Zoho Mail.');
    return { region, clientId: valueOf(values, 'clientId'), clientSecret: valueOf(values, 'clientSecret'), code: valueOf(values, 'code') };
  };

  async function again<T>(read: () => Promise<T>): Promise<T> {
    for (let left = TRIES - 1; ; left--) {
      try {
        return await read();
      } catch (error) {
        if (left === 0 || !(error instanceof ServiceError) || error.problem !== 'unreachable') throw error;
        await new Promise((resolve) => setTimeout(resolve, againMs));
      }
    }
  }

  /** Everything that a later look needs, read once. So the row says connected only when the mail can be read. */
  async function firstLook(call: ZohoAsk): Promise<{ mailbox: ZohoMailbox; folders: { inbox: string; sent: string }; inbox: ZohoPage; unread: ZohoPage }> {
    const mailbox = await again(() => readMailbox(call));
    if (!mailbox) throw new ZohoRefusal(409, 'This Zoho account has no mailbox of its own. Sign in to the console with the account you read your mail with, and make a code there.');
    const folders = await again(() => readFolders(call, mailbox.id));
    const list = (unread: boolean) => again(() => readPage(call, mailbox.id, folders.inbox, { limit: ZOHO_PAGE, unread }));
    // The unread ones second: a mail that comes in between is newer than all of the first list, so it counts anyway.
    const inbox = await list(false);
    return { mailbox, folders, inbox, unread: await list(true) };
  }

  /** Exchanges the code and stores the mailbox. `mayStillSave` throws when the account changed meanwhile. */
  async function connect(values: ApiKeyValues, mayStillSave: () => void): Promise<void> {
    const { region, clientId, clientSecret, code } = readValues(values);
    const grant = await exchangeZohoCode(deps, region, { clientId, clientSecret }, code).catch((error: unknown) => {
      const unanswered = error instanceof ServiceError && error.passing;
      throw new ZohoRefusal(unanswered ? 502 : 409, exchangeWords(error, region));
    });
    const signIn: StoredSignIn = {
      ...zohoPlaces(region), clientId, clientSecret, clientMethod: 'client_secret_post', accessEndsAt: grant.endsAt, accountId: null, facts: {},
    };
    try {
      if (!grant.refreshToken) throw new ZohoRefusal(409, 'Zoho gave a sign-in that ends within the hour. Make the code in a Self Client, and connect again.');
      const look = await firstLook(zohoAsk(deps, signIn.resource, grant.accessToken)).catch((error: unknown) => {
        if (error instanceof ZohoRefusal) throw error;
        throw new ZohoRefusal(error instanceof ServiceError && error.passing ? 502 : 409, firstReadWords(error));
      });
      mayStillSave();
      const { mailbox } = look;
      const nowIso = new Date(now()).toISOString();
      const token: SignInToken = {
        connectorId: ZOHO_MAIL, accessToken: grant.accessToken, refreshToken: grant.refreshToken, tokenType: 'Bearer', scope: '', scopes: [],
        expiresAt: null, obtainedAt: nowIso, accountLabel: mailbox.address, authMode: 'remote_oauth', signIn: { ...signIn, accountId: mailbox.id },
      };
      const before = notes();
      try {
        tokenStore.setToken(token);
      } catch {
        throw new ZohoRefusal(500, `${BRAND.name} could not save the sign-in on the computer it runs on, so nothing was connected. Make a new code and try again.`);
      }
      connectorStore.bumpGeneration(ZOHO_MAIL, nowIso);
      connectorStore.upsertConnector({
        id: ZOHO_MAIL, tier: 'tier_b', status: 'connected', accountLabel: mailbox.address, grantedScopes: [...ZOHO_RIGHTS], tokenExpiresAt: null,
        connectedAt: nowIso, lastProbeAt: nowIso, lastProbeOk: true, lastProbeLatencyMs: null, lastProbeError: null, authMode: 'remote_oauth',
        metadata: { me: { name: mailbox.name, address: mailbox.address }, zoho: notesOf(look, before) }, updatedAt: nowIso,
      });
      connectorStore.recordHealthEvent({
        connectorId: ZOHO_MAIL, eventType: 'reauthenticated', status: 'ok', summary: 'Zoho Mail connected with a code.', createdAt: nowIso,
      });
    } catch (error) {
      // Nothing was stored, so the session must not live on at Zoho.
      await sessions.drop({ connectorId: ZOHO_MAIL, ...grant, signIn });
      throw error;
    }
  }

  function notesOf({ mailbox, folders, inbox, unread }: Awaited<ReturnType<typeof firstLook>>, before: ZohoNotes | null): ZohoNotes {
    const found = { mailbox: mailbox.id, own: mailbox.own, send: mailbox.send, ...folders };
    // What came while nobody was signed in still counts, so the same mailbox goes on where it was.
    if (before?.mailbox === mailbox.id) return { ...before, ...found };
    // In an empty Inbox nothing is old. A day covers a clock that is wrong here.
    const since = inbox.mails.reduce((newest, mail) => Math.max(newest, mail.at), 0) || now() - 24 * 60 * 60_000;
    const page = new Set(inbox.mails.map((mail) => mail.id));
    return { ...found, since, looked: since, first: unread.mails.map((mail) => mail.id).filter((id) => page.has(id)) };
  }

  /** Asks whose mailbox it is, for the health check. Addresses that the person added since are noted. */
  async function check(generation: number): Promise<{ state: 'ok' | 'signed_out' | 'failed'; words: string }> {
    try {
      const mailbox = await readMailbox(ask(generation));
      if (mailbox && mailbox.id === notes()?.mailbox) note(generation, { own: mailbox.own, send: mailbox.send });
      return { state: 'ok', words: 'Zoho Mail accepts this sign-in.' };
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      if (error.problem === 'signed_out') return { state: 'signed_out', words: 'Zoho Mail no longer accepts this sign-in. Sign in again in Settings, Tools.' };
      return { state: 'failed', words: `Zoho Mail ${zohoProblemWords(error)}.` };
    }
  }

  return { connect, check, ask, restMs, askAgain, notes, note, keptClient };
}

/** A failed read, as the rest of a sentence that starts with the tool's name. */
export function zohoProblemWords(error: ServiceError): string {
  switch (error.problem) {
    case 'unreachable':
      if (!error.answered) return 'did not answer';
      break;
    case 'busy': return 'asks to be read less often for a while';
    case 'forbidden': return 'does not let this sign-in read';
    case 'gone': return 'was disconnected or connected again during the read';
  }
  return 'sent an answer that could not be read';
}
