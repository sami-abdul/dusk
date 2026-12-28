import { BRAND } from '@dusk/shared/brand';
import { computeRecipientRole, decodeHtmlEntities, isAutomatedSender } from '../collectors/comms.js';
import { addressesIn } from '../comms/addresses.js';
import type { ZohoAccount, ZohoNotes } from '../connectors/zoho/account.js';
import { ZOHO_PAGE, zohoProblemWords } from '../connectors/zoho/account.js';
import { readContent, readHeaders, readPage, ZOHO_MOST, type ZohoAsk, type ZohoListed, type ZohoPage } from '../connectors/zoho/mail.js';
import { ZOHO_MAIL } from '../connectors/zoho/oauth.js';
import { ServiceError, untilStopped } from '../connectors/sign-in/index.js';
import { LESS_OFTEN, missingWords } from '../connectors/sign-in/words.js';
import { readableText } from '../long-texts.js';
import type { CommsItem } from '../types.js';
import { mailText } from './mail-text.js';
import type { LinkedItem, LinkedReader, LinkedReadResult } from './types.js';

/**
 * What waits in the Inbox of a Zoho mailbox. A conversation waits when its newest mail stands there and somebody else
 * wrote it. Each look lists the newest mail of the Inbox and the newest that was sent. It reads further back only when
 * those do not reach to the last look, or when a mail that waits is no longer among them.
 *
 * Reading must change nothing. Whether Zoho marks a mail as read when its text is read is not written anywhere, so one
 * unread mail is tried before the texts of others are read.
 */

/** A stored mail of the mailbox, as far as a look has to know it. */
type StoredMail = Pick<CommsItem, 'id' | 'conversationKey' | 'sourceMessageId' | 'state' | 'lastInboundAt' | 'linkedReply'>;

export interface ZohoReaderDeps {
  zoho: Pick<ZohoAccount, 'ask' | 'restMs' | 'notes' | 'note'>;
  generation: () => number;
  /** Every stored mail that a look at a Zoho mailbox brought. */
  stored: () => StoredMail[];
  item: (id: string) => CommsItem | null;
  /** How the person signs mails, besides the addresses that Zoho knows. */
  names: () => readonly string[];
  now: () => number;
}

/** The timer comes twice a minute. A little less than a minute, so that one that is early by a moment does not wait for the next. */
const PACE_MS = 55_000;
/** The mails behind the first page are looked for this often, and whenever something points at them. */
const DEEP_MS = 10 * 60_000;
/** How many texts one look reads. The rest comes with the next ones. */
const TEXTS_A_LOOK = 20;
const WORKERS = 3;
/** Ten times 200. What is older than that and was not seen before is not looked for. */
const MOST_PAGES = 10;
const DAY_MS = 24 * 60 * 60_000;
/** How far the clock of Zoho and this one may differ. */
const CLOCK_SLACK_MS = 2 * 60_000;
/** As many as one look can list. With fewer, a long Inbox would push out what was just read, and it would be read again and again. */
const MOST_KNOWN = MOST_PAGES * ZOHO_MOST + ZOHO_PAGE;
/** Mails that Zoho did not hand out twice show with their first lines. */
const TRIES = 2;

export const FIRST_LINES_WORDS = 'Only the first lines of unread mails show, because reading more marks them as read in Zoho.';

const rowId = (mailbox: string, mail: string) => `linked:${ZOHO_MAIL}:${mailbox}-${mail}`;
/** An empty mail with such a subject answers something, so what came before it decides. */
const REPLY_SUBJECT = /^(?:re|aw|antw|sv|vs|r|rif|ref)\s?:/i;
const oneLine = (text: string) => decodeHtmlEntities(text).replace(/\s+/g, ' ').trim();
const oldestOf = (page: ZohoPage) => page.mails.reduce((oldest, mail) => Math.min(oldest, mail.at), Infinity);

/** Headers that only programs write. A list that people write to has an address for posting. */
function isByProgram(headers: ReadonlyMap<string, string>): boolean {
  const auto = headers.get('auto-submitted')?.trim().toLowerCase();
  if (auto && !auto.startsWith('no')) return true;
  if (/\b(?:bulk|junk|auto_reply)\b/i.test(headers.get('precedence') ?? '')) return true;
  return headers.has('list-unsubscribe') && !headers.has('list-post') && !headers.has('in-reply-to');
}

/** Where an answer goes: to the address that the mail names for it, or to its sender. Never to the person. */
export function answerAddress(sender: string, headers: ReadonlyMap<string, string> | null, own: readonly string[]): string {
  return addressesIn(headers?.get('reply-to') ?? '').find((address) => !own.includes(address)) ?? sender;
}

const timeOf = (row: StoredMail) => Date.parse(row.lastInboundAt ?? '');

/** Up to which moment each conversation is answered, by the mails that the person wrote. */
function answeredUntil(own: readonly ZohoListed[], rows: readonly StoredMail[], threadOf: (row: StoredMail) => string): Map<string, number> {
  const fromHere = rows.flatMap((row) => {
    const { answer, outgoing } = row.linkedReply ?? {};
    const left = outgoing && outgoing.state !== 'waiting' && outgoing.state !== 'back' ? outgoing.goesAt : answer?.at;
    return left ? [{ thread: threadOf(row), left: Date.parse(left), until: timeOf(row) }] : [];
  }).sort((a, b) => a.left - b.left);
  // A reply from here answers what the person saw here. A mail that came just before it still waits. Of the sent mail it
  // is the nearest one that no other reply is, because the person may have written there in Zoho too.
  const replies = new Map<string, number>();
  for (const reply of fromHere) {
    const apart = (mail: ZohoListed) => Math.abs(reply.left - mail.at);
    const its = own.filter((mail) => !replies.has(mail.id) && mail.thread === reply.thread && apart(mail) <= CLOCK_SLACK_MS).sort((a, b) => apart(a) - apart(b))[0];
    if (its) replies.set(its.id, reply.until);
  }
  const until = new Map<string, number>();
  for (const mail of own) until.set(mail.thread, Math.max(until.get(mail.thread) ?? 0, replies.get(mail.id) ?? mail.at));
  return until;
}

/** Part of a folder that is known without a gap, from the newest mail back to a moment. */
interface Reach {
  mails: ZohoListed[];
  odd: (string | null)[];
  /** Everything that is newer than this is known. */
  from: number;
  /** False when a list failed or stopped before its end, so that a mail that is missing says nothing. */
  whole: boolean;
}

/** Reads a folder further back than its first page, until everything after `until` is known. */
async function readBack(ask: ZohoAsk, mailbox: string, folder: string, first: ZohoPage, until: number, signal?: AbortSignal): Promise<Reach> {
  const mails = new Map(first.mails.map((mail) => [mail.id, mail]));
  const odd = [...first.odd];
  let from = oldestOf(first);
  let last = first.ids.at(-1);
  let at = Math.max(1, first.ids.length);
  const reach = (whole: boolean): Reach => ({ mails: [...mails.values()], odd, from, whole });
  for (let pages = 0; from > until && pages < MOST_PAGES; pages++) {
    // The page begins with the last mail of the one before. So a mail that came or went meanwhile leaves no gap, and
    // an answer that is short is taken for the end only when nothing follows it.
    const page = await readPage(ask, mailbox, folder, { start: at, limit: ZOHO_MOST, signal });
    const known = last === undefined ? 0 : page.ids.indexOf(last) + 1;
    if (last === null || (last !== undefined && known === 0)) return reach(false);
    if (page.ids.length === known) {
      from = -Infinity;
      break;
    }
    for (const mail of page.mails) mails.set(mail.id, mail);
    odd.push(...page.odd);
    from = Math.min(from, oldestOf(page));
    last = page.ids.at(-1);
    at += page.ids.length - 1;
  }
  return reach(true);
}

export function zohoReader(deps: ZohoReaderDeps): LinkedReader {
  /** Kept for one account, in memory only: what a restart loses is read again. */
  interface Memory {
    generation: number;
    /** Mails without a row that were read: what each says, or null for one that waits for no answer. */
    known: Map<string, LinkedItem | null>;
    failures: Map<string, number>;
    /** The person's own mails, by conversation, since `sentFrom`. */
    sent: Map<string, ZohoListed>;
    sentFrom: number;
    newestSent: string | null;
    /** When the sent mail may be read back to a mail that waits no more. Never again once the most pages did not reach it. */
    sentAgainAt: number;
    deepAt: number;
  }
  let memory: Memory | null = null;

  /** One look at the mailbox. */
  const look = async (generation: number, signal?: AbortSignal): Promise<LinkedReadResult> => {
    const notes = deps.zoho.notes();
    if (!notes) throw new ServiceError('gone');
    if (memory?.generation !== generation) {
      memory = { generation, known: new Map(), failures: new Map(), sent: new Map(), sentFrom: Infinity, newestSent: null, sentAgainAt: 0, deepAt: 0 };
    }
    const mind = memory;
    const askZoho = deps.zoho.ask(generation);
    // Before each question, since a look for something else may have heard meanwhile that Zoho wants to be left alone.
    const ask: ZohoAsk = async (path, options) => {
      const restMs = deps.zoho.restMs(generation);
      if (restMs > 0) throw new ServiceError('busy', restMs);
      return askZoho(path, options);
    };
    const { mailbox, inbox: inboxFolder, sent: sentFolder } = notes;
    const own = new Set(notes.own);
    const isOwn = (mail: ZohoListed) => addressesIn(mail.from).some((address) => own.has(address));

    // What the person sent comes second, so that an answer to a mail of the first list is on it.
    const inboxPage = await readPage(ask, mailbox, inboxFolder, { limit: ZOHO_PAGE, signal });
    const sentPage = await readPage(ask, mailbox, sentFolder, { limit: ZOHO_PAGE, signal });

    const stored = deps.stored();
    const rows = stored.filter((row) => row.sourceMessageId && row.lastInboundAt && row.id.startsWith(rowId(mailbox, '')));
    const byId = new Map(rows.map((row) => [row.sourceMessageId!, row]));
    const open = rows.filter((row) => row.state === 'needs_reply');

    /** Why a longer list did not come. Then nothing leaves, and what the first pages brought still comes in. */
    let trouble: ServiceError | null = null;
    const further = async (folder: string, first: ZohoPage, until: number): Promise<Reach> => {
      const asItIs: Reach = { mails: first.mails, odd: first.odd, from: oldestOf(first), whole: true };
      if (asItIs.from <= until) return asItIs;
      if (trouble) return { ...asItIs, whole: false };
      try {
        return await readBack(ask, mailbox, folder, first, until, signal);
      } catch (error) {
        if (!(error instanceof ServiceError) || error.problem === 'signed_out' || error.problem === 'gone') throw error;
        trouble = error;
        return { ...asItIs, whole: false };
      }
    };

    // The Inbox: back to the last look, and to the oldest mail that waits when it is time to see whether it is still there.
    const onPage = new Set(inboxPage.ids);
    const behind = open.filter((row) => !onPage.has(row.sourceMessageId!));
    const now = deps.now();
    const newestSent = sentPage.ids[0] ?? null;
    const isDue = inboxPage.ids.length < ZOHO_PAGE || now - mind.deepAt >= DEEP_MS || newestSent !== mind.newestSent
      // Its conversation may be the one of a stored mail that is further back.
      || inboxPage.mails.some((mail) => mail.inTalk && mail.at > notes.looked && !rows.some((row) => row.conversationKey === mail.thread));
    const goal = Math.min(inboxPage.mails.length > 0 ? notes.looked : Infinity, ...(isDue ? behind.map((row) => timeOf(row) - 1) : []));
    const inbox = await further(inboxFolder, inboxPage, goal);
    if (isDue && inbox.whole) mind.deepAt = now;
    const listed = new Map(inbox.mails.map((mail) => [mail.id, mail]));

    /** The conversation of a stored mail. Zoho gives a mail that nobody answered its thread only later. */
    const threadOf = (row: StoredMail) => listed.get(row.sourceMessageId!)?.thread ?? row.conversationKey ?? row.sourceMessageId!;
    const isCounted = (mail: ZohoListed) => byId.has(mail.id) || mail.at > notes.since || notes.first.includes(mail.id);
    const others = inbox.mails.filter((mail) => !isOwn(mail)).sort((a, b) => b.at - a.at);
    /** A mail that waits for no answer, such as a newsletter. The earlier ones decide. */
    const isQuiet = (mail: ZohoListed) => mind.known.get(mail.id) === null && (!byId.has(mail.id) || Boolean(byId.get(mail.id)?.linkedReply?.firstLines));
    const threads = new Map<string, ZohoListed[]>();
    for (const mail of others) threads.set(mail.thread, [...(threads.get(mail.thread) ?? []), mail]);
    const newestOf = (thread: string) => threads.get(thread)?.find((mail) => !isQuiet(mail));
    const unseen = others.filter((mail) => isCounted(mail) && !byId.has(mail.id) && !isQuiet(mail));

    // What was sent: back to the last look for the mails that wait, and to every mail that nobody judged yet.
    const isJoined = mind.newestSent === null ? mind.sentFrom === -Infinity && sentPage.ids.length < ZOHO_PAGE : sentPage.ids.includes(mind.newestSent);
    if (!isJoined) {
      mind.sent.clear();
      mind.sentFrom = Infinity;
      mind.sentAgainAt = 0;
    }
    /** Reads the sent mail back to a moment, unless that is known. False when the list did not come whole. */
    const readSent = async (until: number): Promise<boolean> => {
      if (mind.sentFrom <= until) return true;
      const sent = await further(sentFolder, sentPage, until);
      mind.sentFrom = Math.min(mind.sentFrom, sent.from);
      for (const mail of sent.mails) mind.sent.set(mail.id, mail);
      return sent.whole;
    };
    const sentGoal = Math.min(open.length > 0 ? notes.looked : Infinity, ...unseen.map((mail) => mail.at));
    const sentWhole = await readSent(sentGoal);
    for (const mail of sentPage.mails) mind.sent.set(mail.id, mail);
    if (mind.sentFrom === Infinity) mind.sentFrom = sentPage.ids.length === 0 ? -Infinity : oldestOf(sentPage);
    mind.newestSent = newestSent;
    // Then back to the mails that wait no more. Was one answered, or only archived and put back? When that cannot be read, nothing else waits for it.
    const closed = [...threads.keys()].flatMap((thread) => newestOf(thread) ?? []).filter((mail) => byId.get(mail.id)?.state === 'waiting');
    const closedGoal = Math.min(...closed.map((mail) => mail.at));
    if (mind.sentFrom > closedGoal && now >= mind.sentAgainAt) {
      const isWhole = await readSent(closedGoal);
      if (mind.sentFrom > closedGoal) mind.sentAgainAt = isWhole ? Infinity : now + DEEP_MS;
    }
    const mayLeave = inbox.whole && sentWhole;

    const answered = answeredUntil([...mind.sent.values(), ...inbox.mails.filter(isOwn)], rows, threadOf);
    const isAnswered = (thread: string, at: number) => at <= (answered.get(thread) ?? -1);

    /** A stored mail that is no longer in the Inbox was the newest of its conversation, so an older one there waits for nothing. */
    const left = new Map<string, number>();
    for (const row of byId.values()) {
      if (!listed.has(row.sourceMessageId!)) left.set(threadOf(row), Math.max(left.get(threadOf(row)) ?? 0, timeOf(row)));
    }
    /** Whether a stored mail waits no more, and the sent mail is not known back to it. Its answer may stand further back, so it stays closed. */
    const staysClosed = (mail: ZohoListed) => (byId.get(mail.id)?.state ?? 'needs_reply') !== 'needs_reply' && mind.sentFrom > mail.at;
    /** The mail that a conversation waits with, or null. */
    const waitsWith = (thread: string): ZohoListed | null => {
      const newest = newestOf(thread);
      return newest && isCounted(newest) && !staysClosed(newest) && !isAnswered(thread, newest.at) && newest.at >= (left.get(thread) ?? 0) ? newest : null;
    };

    const { tried, failed, waitMs } = await readTexts({
      ask, notes, mind, signal, waitsWith, note: (change) => deps.zoho.note(generation, change),
      isPaused: (trouble as ServiceError | null)?.problem === 'busy',
      threads: sentWhole ? [...threads.keys()] : [],
      hasRow: (mail) => byId.has(mail),
      short: open.filter((row) => row.linkedReply?.firstLines && !row.linkedReply.outgoing).flatMap((row) => listed.get(row.sourceMessageId!) ?? []),
    });

    const items: LinkedItem[] = [];
    // What waited in another mailbox went with it.
    const scanned = stored.filter((row) => row.state === 'needs_reply' && !rows.includes(row)).map((row) => row.id);
    let undecided = Infinity;
    const waiting = new Set<string>();
    for (const thread of threads.keys()) {
      const mail = waitsWith(thread);
      if (!mail) continue;
      const fresh = mind.known.get(mail.id)?.comms;
      const row = byId.get(mail.id);
      const isMore = row?.state === 'needs_reply' && row.linkedReply?.firstLines && !row.linkedReply.outgoing && !fresh?.linkedReply?.firstLines;
      const item = (!row || isMore ? fresh : null) ?? (row && deps.item(row.id));
      if (!item) {
        undecided = Math.min(undecided, mail.at);
        continue;
      }
      items.push(stands(item, thread, generation));
      waiting.add(rowId(mailbox, mail.id));
      scanned.push(rowId(mailbox, mail.id));
    }
    for (const row of open) {
      if (waiting.has(row.id)) continue;
      const thread = threadOf(row);
      const at = timeOf(row);
      const isListed = listed.has(row.sourceMessageId!);
      const next = waitsWith(thread);
      // A newer mail whose text did not come yet does not take the place of this one.
      const isNextRead = next === null || byId.has(next.id) || mind.known.has(next.id);
      const hasLeft = !isListed && at > inbox.from && !inbox.odd.includes(row.sourceMessageId!) && !inbox.odd.includes(null);
      const isOver = isAnswered(thread, at) || hasLeft || (next !== null && next.at > at) || (isListed && next === null);
      if (mayLeave && isNextRead && isOver) scanned.push(row.id);
      else {
        const item = deps.item(row.id);
        if (item) items.push(stands(item, thread, generation));
      }
    }

    const newest = inbox.mails.reduce((latest, mail) => Math.max(latest, mail.at), notes.looked);
    const isJoinedToLast = inbox.whole || inbox.from <= notes.looked;
    // Without the whole list of sent mail an answer may be missing, so the next look has to go as far back again.
    const looked = isJoinedToLast ? Math.min(sentWhole ? newest : notes.looked, undecided - 1) : notes.looked;
    const missing = missingWords(failed + inboxPage.odd.length, 'email');
    const words = [missing, tried?.keeps === false ? FIRST_LINES_WORDS : null].filter(Boolean).join(' ');
    const pause = Math.max(waitMs ?? 0, (trouble as ServiceError | null)?.waitMs ?? 0, PACE_MS - (deps.now() - now));
    return {
      items, scanned, waitMs: pause, ...(words ? { note: words } : {}), ...(missing ? { partial: true } : {}),
      afterStored: () => deps.zoho.note(generation, { looked }),
    };
  };

  interface Texts {
    ask: ZohoAsk;
    notes: ZohoNotes;
    mind: Memory;
    note: (change: Partial<ZohoNotes>) => void;
    signal?: AbortSignal;
    /** Zoho asked to wait, so nothing more is read now. */
    isPaused: boolean;
    threads: string[];
    waitsWith: (thread: string) => ZohoListed | null;
    hasRow: (mail: string) => boolean;
    /** Mails that show with their first lines. They are read once that is known to be harmless, or the person opened them. */
    short: ZohoListed[];
  }

  /** Reads what the new mails say, and tries one first while nobody knows whether that leaves them unread. */
  async function readTexts({ ask, notes, mind, note, signal, isPaused, threads, waitsWith, hasRow, short }: Texts) {
    let { tried } = notes;
    let failed = 0;
    let waitMs: number | undefined;
    const wanted = () => threads.map(waitsWith).filter((mail) => mail !== null).filter((mail) => !hasRow(mail.id) && !mind.known.has(mail.id)).sort((a, b) => b.at - a.at);
    const result = () => ({ tried, failed, waitMs });

    const keep = (mail: ZohoListed, item: LinkedItem | null) => {
      mind.known.set(mail.id, item);
      if (mind.known.size > MOST_KNOWN) mind.known.delete(mind.known.keys().next().value!);
    };
    const keepFirstLines = (mail: ZohoListed) => keep(mail, itemOf(mail, oneLine(mail.summary), null, notes, true));
    /** What a failure of one mail means for the others. It throws when the whole look is over. */
    const stopsAll = (error: unknown): boolean => {
      if (!(error instanceof ServiceError) || error.problem === 'signed_out' || error.problem === 'gone') throw error;
      signal?.throwIfAborted();
      if (error.problem !== 'busy') return false;
      waitMs = error.waitMs;
      isPaused = true;
      return true;
    };
    /** Reads one mail, and says whether that worked. */
    const readOne = async (mail: ZohoListed): Promise<boolean> => {
      try {
        const content = await readContent(ask, notes.mailbox, notes.inbox, mail.id, signal);
        const headers = await readHeaders(ask, notes.mailbox, notes.inbox, mail.id, signal);
        mind.failures.delete(mail.id);
        keep(mail, isByProgram(headers) ? null : itemOf(mail, mailText(content, oneLine(mail.subject)), headers, notes, false));
        return true;
      } catch (error) {
        if (stopsAll(error)) return false;
        // One mail that Zoho does not hand out keeps no other one away.
        const failures = (mind.failures.get(mail.id) ?? 0) + 1;
        mind.failures.set(mail.id, failures);
        if (hasRow(mail.id)) return false;
        if (failures >= TRIES || (error as ServiceError).problem === 'unexpected') keepFirstLines(mail);
        else failed++;
        return false;
      }
    };

    // What a program wrote is told by its sender where that is enough, and then it is not opened.
    for (let round = wanted(); round.length > 0;) {
      for (const mail of round) if (addressesIn(mail.from).length === 0 || isAutomatedSender(senderOf(mail))) keep(mail, null);
      const next = wanted();
      round = next.some((mail) => !round.includes(mail)) ? next : [];
    }
    if (isPaused) return result();

    /** Which mails nobody opened yet. Null when every text may be read. */
    let isUnread: ((mail: ZohoListed) => boolean) | null = null;
    const isDue = !tried || deps.now() - tried.at >= DAY_MS;
    if (!tried?.keeps && (wanted().length > 0 || (isDue && short.length > 0))) {
      const unread = () => readPage(ask, notes.mailbox, notes.inbox, { limit: ZOHO_MOST, unread: true, signal });
      try {
        const page = await unread();
        isUnread = (mail) => page.ids.includes(mail.id) || (page.ids.length >= ZOHO_MOST && mail.at <= oldestOf(page));
        const one = isDue ? [...wanted(), ...short].find((mail) => page.ids.includes(mail.id)) : undefined;
        if (one) {
          // Written down before it begins, so that whatever happens now costs no second mark today.
          tried = { keeps: false, at: deps.now() };
          note({ tried });
          if (await readOne(one) && (await unread()).ids.includes(one.id)) {
            tried = { ...tried, keeps: true };
            note({ tried });
            isUnread = null;
          }
        }
      } catch (error) {
        stopsAll(error);
        return result();
      }
    }
    const longer = tried?.keeps || isUnread ? short.filter((mail) => !isUnread?.(mail) && (!mind.known.has(mail.id) || mind.known.get(mail.id)?.comms?.linkedReply?.firstLines)) : [];
    const seen = new Set<string>();
    let texts = 0;
    const next = () => [...wanted(), ...longer].find((mail) => !seen.has(mail.id) && (mind.failures.get(mail.id) ?? 0) < TRIES);
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      for (let mail = next(); mail && texts < TEXTS_A_LOOK && !isPaused; mail = next()) {
        seen.add(mail.id);
        if (isUnread?.(mail)) {
          keepFirstLines(mail);
          continue;
        }
        texts++;
        await readOne(mail);
      }
    }));
    return result();
  }

  const senderOf = (mail: ZohoListed): string => {
    const address = addressesIn(mail.from)[0] ?? '';
    const name = oneLine(mail.sender).replace(/["<>]/g, '').trim();
    return name && name.toLowerCase() !== address ? `${name} <${address}>` : address;
  };

  function itemOf(mail: ZohoListed, whole: string, headers: ReadonlyMap<string, string> | null, notes: ZohoNotes, firstLines: boolean): LinkedItem | null {
    const address = addressesIn(mail.from)[0];
    // Some people write all they want to say into the subject.
    const said = whole.trim() || !REPLY_SUBJECT.test(oneLine(mail.subject)) ? whole.trim() || oneLine(mail.subject) : '';
    if (!address || !said) return null;
    const text = readableText(said);
    const sender = senderOf(mail);
    const contact = sender.replace(/\s*<[^>]*>$/, '') || address;
    // The subject goes into the reply too, where it is one line of at most 300 characters.
    const subject = oneLine(mail.subject).slice(0, 296);
    const [to, cc] = [mail.to, mail.cc].map(addressesIn);
    const role = computeRecipientRole(to.map((one) => ({ address: one })), cc.map((one) => ({ address: one })), notes.own, deps.names());
    const at = new Date(mail.at).toISOString();
    const id = rowId(notes.mailbox, mail.id);
    const comms: CommsItem = {
      id, conversationKey: mail.thread, sourceMessageId: mail.id,
      linkedReply: {
        connectorId: ZOHO_MAIL, generation: deps.generation(), recipient: answerAddress(address, headers, notes.own),
        subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`, from: [...to, ...cc].find((one) => notes.send.includes(one)) ?? notes.send[0],
        ...(firstLines ? { firstLines } : {}),
      },
      workspace: '', channel: 'Email', direction: 'inbound', state: 'needs_reply', contact, subject,
      preview: text.slice(0, 260), fullText: text,
      messages: [{
        id: mail.id, isOperator: false, sender, sentAt: at, text, external: true, ...(role ? { recipientRole: role } : {}),
        ...(text === said ? {} : { truncated: true }),
      }],
      sourceFile: null, threadId: null, threadLink: null, createdAt: at, updatedAt: at, lastInboundAt: at, lastActivityAt: at,
    };
    return linked(comms);
  }

  return async ({ generation = -1 }, { signal }) => {
    try {
      return await untilStopped(look(generation, signal), signal);
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      if (error.problem === 'signed_out') return { items: [], authFailed: true };
      const words = zohoProblemWords(error);
      return {
        items: [], error: error.problem === 'busy' ? LESS_OFTEN : words, why: `Zoho Mail ${words}. ${BRAND.name} tries again by itself.`,
        waitMs: Math.max(PACE_MS, error.waitMs ?? 0),
      };
    }
  };
}

const linked = (comms: CommsItem): LinkedItem => ({
  connectorId: ZOHO_MAIL, externalId: comms.id.slice(`linked:${ZOHO_MAIL}:`.length), reason: 'Reply', title: comms.subject || comms.preview,
  where: null, from: comms.contact, url: null, updatedAt: comms.lastInboundAt ?? comms.updatedAt, comms,
});

/** A stored mail as it is, for the account that is connected now. */
const stands = (item: CommsItem, thread: string, generation: number): LinkedItem =>
  linked({ ...item, state: 'needs_reply', waitReason: undefined, conversationKey: thread, linkedReply: { ...item.linkedReply!, generation } });
