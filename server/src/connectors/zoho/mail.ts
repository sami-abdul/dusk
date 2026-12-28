import { z } from 'zod';
import { decodeHtmlEntities } from '../../collectors/comms.js';
import { addressesIn, isAddress } from '../../comms/addresses.js';
import { asRecord, callService, LIST_ANSWER, parseRecord, ServiceError, SMALL_ANSWER, statusProblem, type CallAnswer, type CallLimits } from '../sign-in/http.js';
import type { OAuthDeps } from '../sign-in/oauth.js';

/**
 * Zoho's mail addresses that Dusk calls: whose mailbox it is, its folders, a list, one text, the headers of one mail,
 * and the reply that the person sends off. The address that changes a mail is not here, so nothing can call it.
 */

/** The most that Zoho lists at once. It refuses to list 201. */
export const ZOHO_MOST = 200;

/** Zoho may take a while to send, and may repeat the whole mail in its answer. */
const SEND_ANSWER: CallLimits = { ...LIST_ANSWER, timeoutMs: 20_000 };

export type ZohoAsk = (path: string, options?: { limits?: CallLimits; signal?: AbortSignal; body?: unknown }) => Promise<unknown>;

/** Zoho writes some IDs as numbers with more digits than a number holds here. These stay as they were written. */
const withAllDigits = (_name: string, value: unknown, context?: { source?: string }): unknown =>
  (typeof value === 'number' && !Number.isSafeInteger(value) && /^\d+$/.test(context?.source ?? '') ? context!.source : value);

/**
 * What an answer means. Zoho puts an error into the body, also under the status 200 and beside an empty list. A reply counts as
 * sent only when it says "success".
 */
function dataOf(answer: CallAnswer, nowMs: number, isSent: boolean): unknown {
  const body = parseRecord(answer.body, withAllDigits);
  const status = asRecord(body?.status);
  const data = asRecord(body?.data);
  // An answer without a code says nothing, so it is no success either
  const code = Number(status?.code);
  const problem = statusProblem(answer, nowMs) ?? (code === 429 || code >= 500 ? statusProblem({ ...answer, status: code }, nowMs) : null);
  if (problem) throw problem;
  const has = (number: number, fault: string) => answer.status === number || code === number || data?.errorCode === fault;
  if (has(401, 'INVALID_OAUTHTOKEN')) throw new ServiceError('signed_out');
  if (has(403, 'INVALID_OAUTHSCOPE')) throw new ServiceError('forbidden');
  if (body && (answer.status >= 400 || code >= 400)) throw new ServiceError('refused');
  const isGood = [200, 201].includes(answer.status) && [200, 201].includes(code) && !data?.errorCode;
  const description = String(status?.description ?? '');
  const isFault = Boolean(body?.error || data?.error) || /\b(?:fail|error)/i.test(description);
  if (!isGood || isFault || (isSent && !/^success$/i.test(description))) throw new ServiceError('unexpected');
  return body?.data;
}

/** Calls the mail address of one region with one session. With a `body` it is the one call that sends something. */
export function zohoAsk({ fetch, now }: OAuthDeps, resource: string, accessToken: string): ZohoAsk {
  return async (path, { limits = LIST_ANSWER, signal, body } = {}) => dataOf(await callService(fetch, `${resource}/api/accounts${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Accept: 'application/json', Authorization: `Zoho-oauthtoken ${accessToken}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    limits, signal,
  }), now(), body !== undefined);
}

/** Zoho writes numbers and times as text, and sometimes as numbers. */
const id = z.union([z.string(), z.number()]).transform(String).refine((text) => /^\d{1,30}$/.test(text));
const text = z.string().nullish().transform((value) => value ?? '');
const lower = (value: string) => value.trim().toLowerCase();

const account = z.object({
  accountId: id, type: text, primaryEmailAddress: text, mailboxAddress: text, displayName: text,
  emailAddress: z.array(z.object({ mailId: text })).nullish().catch(null),
  sendMailDetails: z.array(z.object({ fromAddress: text, validated: z.boolean().nullish(), status: z.boolean().nullish() })).nullish().catch(null),
});

/** The mailbox that Zoho itself holds, and the person's addresses there. */
export interface ZohoMailbox {
  id: string;
  address: string;
  name: string | null;
  /** Every address of theirs. What one of these wrote is their own mail. */
  own: string[];
  /** The ones that Zoho sends from. */
  send: string[];
}

/** The mailbox, or null when the person has none at Zoho. One that Zoho fetches from elsewhere is not it. */
export async function readMailbox(ask: ZohoAsk): Promise<ZohoMailbox | null> {
  const list = z.array(z.unknown()).safeParse(await ask('', { limits: SMALL_ANSWER }));
  if (!list.success) throw new ServiceError('unexpected');
  for (const one of list.data) {
    const found = account.safeParse(one).data;
    if (found?.type !== 'ZOHO_ACCOUNT') continue;
    const address = [found.primaryEmailAddress, found.mailboxAddress].map(lower).find(isAddress);
    if (!address) throw new ServiceError('unexpected');
    const send = (found.sendMailDetails ?? []).filter((way) => way.status !== false && way.validated !== false).map((way) => lower(way.fromAddress)).filter(isAddress);
    const others = (found.emailAddress ?? []).map((way) => lower(way.mailId)).filter(isAddress);
    return {
      id: found.accountId, address, name: found.displayName.trim().slice(0, 200) || null,
      own: [...new Set([address, ...others, ...send])], send: [...new Set([address, ...send])],
    };
  }
  return null;
}

/** The Inbox and the folder of sent mail. A folder that the person made can have the type "Inbox" too, so the path decides. */
export async function readFolders(ask: ZohoAsk, mailbox: string): Promise<{ inbox: string; sent: string }> {
  const list = z.array(z.unknown()).safeParse(await ask(`/${mailbox}/folders`));
  const folders = (list.data ?? []).flatMap((one) => z.object({ folderId: id, folderType: text, path: text }).safeParse(one).data ?? []);
  const find = (type: string) => {
    const typed = folders.filter((folder) => folder.folderType === type);
    return typed.find((folder) => folder.path === `/${type}`) ?? (typed.length === 1 ? typed[0] : undefined);
  };
  const [inbox, sent] = [find('Inbox'), find('Sent')];
  if (!inbox || !sent) throw new ServiceError('unexpected');
  return { inbox: inbox.folderId, sent: sent.folderId };
}

const listed = z.object({
  messageId: id, folderId: id, threadId: id.nullish().catch(null), receivedTime: id, fromAddress: text, sender: text,
  toAddress: text, ccAddress: text, subject: text, summary: text,
});

/** One mail as a list names it. Subject, sender and summary are as Zoho sends them, with HTML's names for some characters. */
export interface ZohoListed {
  id: string;
  /** What Zoho calls the conversation, or the mail's own ID. */
  thread: string;
  /** Whether Zoho names a conversation. Without one, nobody answered the mail. The mail that began one has its own ID there. */
  inTalk: boolean;
  at: number;
  from: string;
  sender: string;
  to: string;
  cc: string;
  subject: string;
  summary: string;
}

export interface ZohoPage {
  mails: ZohoListed[];
  /** The IDs of all that Zoho sent, with those of other folders. Null for one without an ID. */
  ids: (string | null)[];
  /** The mails of this folder that could not be read. */
  odd: (string | null)[];
}

/** Part of a folder, newest first, or of one conversation in all folders. `start` counts from 1. */
export async function readPage(
  ask: ZohoAsk, mailbox: string, place: string | { thread: string }, { start = 1, limit, unread, signal }: { start?: number; limit: number; unread?: boolean; signal?: AbortSignal }
): Promise<ZohoPage> {
  const folder = typeof place === 'string' ? place : null;
  const query = new URLSearchParams({
    ...(typeof place === 'string' ? { folderId: place } : { threadId: place.thread, includesent: 'true', includearchive: 'true' }),
    start: String(start), limit: String(limit), sortBy: 'date', sortorder: 'false', includeto: 'true', ...(unread ? { status: 'unread' } : {}),
  });
  const list = z.array(z.unknown()).safeParse(await ask(`/${mailbox}/messages/view?${query.toString()}`, { signal }));
  if (!list.success) throw new ServiceError('unexpected');
  const mails: ZohoListed[] = [];
  const ids: (string | null)[] = [];
  const odd: (string | null)[] = [];
  for (const one of list.data) {
    const mail = listed.safeParse(one).data;
    const itsId = id.safeParse(asRecord(one)?.messageId).data ?? null;
    ids.push(itsId);
    // A search brings mails of other folders too, whatever it was asked for.
    if (folder && (mail ? mail.folderId !== folder : String(asRecord(one)?.folderId ?? folder) !== folder)) continue;
    if (!mail) {
      odd.push(itsId);
      continue;
    }
    const inTalk = Boolean(mail.threadId && mail.threadId !== '0');
    mails.push({
      id: mail.messageId, thread: inTalk ? mail.threadId! : mail.messageId, inTalk, at: Number(mail.receivedTime),
      from: decodeHtmlEntities(mail.fromAddress), to: decodeHtmlEntities(mail.toAddress), cc: decodeHtmlEntities(mail.ccAddress),
      sender: mail.sender, subject: mail.subject, summary: mail.summary,
    });
  }
  return { mails, ids, odd };
}

/**
 * Whether the person ever sent a mail to this address, in whatever folder it lies now. Null when the answer leaves that
 * open. Zoho does not say that a search finds sent mail, so a "false" counts only once it has found one.
 */
export async function hasSentTo(
  ask: ZohoAsk, mailbox: string, { sent, own }: { sent: string; own: ReadonlySet<string> }, address: string, before: number, signal?: AbortSignal
): Promise<boolean | null> {
  // Zoho reads a search as a small language, and these are its signs.
  if (/[:"\s]/.test(address)) return null;
  const query = new URLSearchParams({ searchKey: `to:${address}`, receivedTime: String(before), start: '1', limit: String(ZOHO_MOST) });
  const list = z.array(z.unknown()).safeParse((await ask(`/${mailbox}/messages/search?${query.toString()}`, { signal })) ?? []);
  if (!list.success) throw new ServiceError('unexpected');
  const found = list.data.map((one) => {
    const { folderId, fromAddress } = asRecord(one) ?? {};
    return { folder: id.safeParse(folderId).data, from: typeof fromAddress === 'string' ? addressesIn(decodeHtmlEntities(fromAddress)) : [] };
  });
  if (found.some(({ folder, from }) => folder === sent || from.some((one) => own.has(one)))) return true;
  // A mass mail is often addressed to its own sender. What anybody else sent there may stand for the person.
  const saysNothing = found.every(({ folder, from }) => folder !== undefined && from.length > 0 && from.every((one) => one === address));
  return saysNothing && found.length < ZOHO_MOST ? false : null;
}

const oneMail = (mailbox: string, folder: string, mail: string) => `/${mailbox}/folders/${folder}/messages/${mail}`;

/** The text of one mail as HTML, without the mail that Zoho knows to be quoted in it. */
export async function readContent(ask: ZohoAsk, mailbox: string, folder: string, mail: string, signal?: AbortSignal): Promise<string> {
  const content = asRecord(await ask(`${oneMail(mailbox, folder, mail)}/content`, { signal }))?.content;
  if (content !== undefined && content !== null && typeof content !== 'string') throw new ServiceError('unexpected');
  return content ?? '';
}

/** The headers of one mail, by their names in small letters. */
export async function readHeaders(ask: ZohoAsk, mailbox: string, folder: string, mail: string, signal?: AbortSignal): Promise<Map<string, string>> {
  const content = asRecord(asRecord(await ask(`${oneMail(mailbox, folder, mail)}/header?raw=false`, { signal }))?.headerContent);
  if (!content) throw new ServiceError('unexpected');
  return new Map(Object.entries(content).map(([name, value]) => [name.toLowerCase(), (Array.isArray(value) ? value : [value]).filter((one) => typeof one === 'string').join(', ')]));
}

/** Sends one reply. It returns only when Zoho's answer says that it went out. */
export async function sendReply(ask: ZohoAsk, mailbox: string, mail: string, reply: { from: string; to: string; subject: string; html: string }): Promise<void> {
  await ask(`/${mailbox}/messages/${mail}`, {
    limits: SEND_ANSWER,
    body: { action: 'reply', fromAddress: reply.from, toAddress: reply.to, subject: reply.subject, content: reply.html, mailFormat: 'html', askReceipt: 'no' },
  });
}
