import { BRAND } from '@dusk/shared/brand';
import { computeRecipientRole, decodeHtmlEntities, isAutomatedSender } from '../collectors/comms.js';
import { addressesIn } from '../comms/addresses.js';
import type { ZohoAccount, ZohoNotes } from '../connectors/zoho/account.js';
import { ZOHO_PAGE, zohoProblemWords } from '../connectors/zoho/account.js';
import { hasSentTo, readContent, readHeaders, readPage, ZOHO_MOST, type ZohoAsk, type ZohoListed, type ZohoPage } from '../connectors/zoho/mail.js';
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
 * unread mail is tried before the texts of others are read. Where that marks it, another one is tried with its headers alone.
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
/** How many mails one look reads, their texts or their headers. The rest comes with the next ones. */
const TEXTS_A_LOOK = 20;
/** For how many mails one look finds out whether the person ever wrote to their sender. */
const SENDERS_A_LOOK = 20;
const WORKERS = 3;
/** Ten times 200. What is older than that and was not seen before is not looked for. */
const MOST_PAGES = 10;
const DAY_MS = 24 * 60 * 60_000;
/** How far the clock of Zoho and this one may differ. */
const CLOCK_SLACK_MS = 2 * 60_000;
/** As many as one look can list. With fewer, a long Inbox would push out what was just read, and it would be read again and again. */
const MOST_KNOWN = MOST_PAGES * ZOHO_MOST + ZOHO_PAGE;
/** No address, so it stands beside them. */
const PROOF = 'the search finds sent mail';
/** Mails that Zoho did not hand out twice show with their first lines. */
const TRIES = 2;

export const FIRST_LINES_WORDS = 'Only the first lines of unread mails show, because reading more marks them as read in Zoho.';

const rowId = (mailbox: string, mail: string) => `linked:${ZOHO_MAIL}:${mailbox}-${mail}`;
/** An empty mail with such a subject answers something, so what came before it decides. */
const REPLY_SUBJECT = /^(?:re|aw|antw|sv|vs|r|rif|ref)\s?:/i;
const oneLine = (text: string) => decodeHtmlEntities(text).replace(/\s+/g, ' ').trim();
const oldestOf = (page: ZohoPage) => page.mails.reduce((oldest, mail) => Math.min(oldest, mail.at), Infinity);

/** Whether the person ever wrote to the sender of a stored mail, as far as that is known. */
const wroteOn = (item: CommsItem | null | undefined) => item?.messages?.findLast((message) => !message.isOperator)?.youWrote;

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
    /** The unread mails whose headers were read. */
    sorted: Set<string>;
    /** Whether the person ever wrote to an address, and in a conversation. Null when Zoho cannot say. A false is asked anew. */
    wroteTo: Map<string, boolean | null>;
    wroteIn: Map<string, boolean | null>;
    /** When what Zoho could not say was forgotten last, to be asked again. Whether its search finds sent mail stands in `wroteTo` under `PROOF`. */
    openAgainAt: number;
    /** How many looks in a row Zoho asked to wait before it said who the person wrote to. */
    sendersPaused: number;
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
      memory = { generation, known: new Map(), failures: new Map(), sorted: new Set(), wroteTo: new Map(), wroteIn: new Map(), openAgainAt: 0, sendersPaused: 0, sent: new Map(), sentFrom: Infinity, newestSent: null, sentAgainAt: 0, deepAt: 0 };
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

    /** Whether a stored mail shows its first lines and waits no more, such as a newsletter that its headers told. */
    const isClosedShort = (id: string) => {
      const row = byId.get(id);
      return row?.state === 'waiting' && Boolean(row.linkedReply?.firstLines) && !row.linkedReply?.outgoing;
    };
    const { tried, failed, isUnsorted, waitMs: textsWaitMs } = await readTexts({
      ask, notes, mind, signal, waitsWith, note: (change) => deps.zoho.note(generation, change),
      isPaused: (trouble as ServiceError | null)?.problem === 'busy',
      threads: sentWhole ? [...threads.keys()] : [],
      hasRow: (mail) => byId.has(mail),
      short: open.filter((row) => row.linkedReply?.firstLines && !row.linkedReply.outgoing).flatMap((row) => listed.get(row.sourceMessageId!) ?? []),
      closed: (sentWhole ? [...threads.keys()] : []).flatMap((thread) => waitsWith(thread) ?? []).filter((mail) => isClosedShort(mail.id)),
    });

    const { wroteTo, isOpen, waitMs: sendersWaitMs } = await findSenders({
      ask, notes, mind, signal, own,
      isPaused: textsWaitMs !== undefined || (trouble as ServiceError | null)?.problem === 'busy',
      mails: [...threads.keys()].flatMap((thread) => waitsWith(thread) ?? []).filter((mail) => {
        const row = byId.get(mail.id);
        return row ? row.state === 'needs_reply' && wroteOn(deps.item(row.id)) === undefined : Boolean(mind.known.get(mail.id));
      }),
    });
    /** What a mail that waits says of its sender. What was found out once stays, unless the person wrote to them since. */
    const withSender = (item: LinkedItem, mail: ZohoListed): LinkedItem => {
      const row = byId.get(mail.id);
      const before = row && wroteOn(deps.item(row.id));
      const youWrote = before || row?.state === 'waiting' ? before : wroteTo(mail) ?? before;
      if (youWrote === wroteOn(item.comms)) return item;
      return linked({ ...item.comms!, messages: item.comms!.messages?.map((message) => ({ ...message, youWrote })) });
    };

    const items: LinkedItem[] = [];
    // What waited in another mailbox went with it.
    const scanned = stored.filter((row) => row.state === 'needs_reply' && !rows.includes(row)).map((row) => row.id);
    let undecided = Infinity;
    const waiting = new Set<string>();
    for (const thread of threads.keys()) {
      const mail = waitsWith(thread);
      if (!mail) continue;
      // After a restart nobody knows any more why it waits for nothing. It stays closed until it is read again.
      if (isClosedShort(mail.id) && isUnsorted(mail)) continue;
      const fresh = mind.known.get(mail.id)?.comms;
      const row = byId.get(mail.id);
      const isMore = row?.state === 'needs_reply' && row.linkedReply?.firstLines && !row.linkedReply.outgoing && !fresh?.linkedReply?.firstLines;
      const item = (!row || isMore ? fresh : null) ?? (row && deps.item(row.id));
      if (!item || (!row && isOpen(mail))) {
        undecided = Math.min(undecided, mail.at);
        continue;
      }
      items.push(withSender(stands(item, thread, generation), mail));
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
      const isNextRead = next === null || byId.has(next.id) || (mind.known.has(next.id) && !isOpen(next));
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
    const pause = Math.max(textsWaitMs ?? 0, sendersWaitMs ?? 0, (trouble as ServiceError | null)?.waitMs ?? 0, PACE_MS - (deps.now() - now));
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
    /** Such mails that wait no more. They are read again too, but no trial is made with them. */
    closed: ZohoListed[];
  }

  /** Reads what the new mails say, and tries one first while nobody knows whether that leaves them unread. */
  async function readTexts({ ask, notes, mind, note, signal, isPaused, threads, waitsWith, hasRow, short, closed }: Texts) {
    let { tried, triedHeaders } = notes;
    let failed = 0;
    let waitMs: number | undefined;
    const wanted = () => threads.map(waitsWith).filter((mail) => mail !== null).filter((mail) => !hasRow(mail.id) && !mind.known.has(mail.id)).sort((a, b) => b.at - a.at);
    const mayTry = (mail: ZohoListed) => (mind.failures.get(mail.id) ?? 0) < TRIES;
    /** Whether nobody looked yet since the start what a mail says, or whether it may be read at all. */
    const isUnsorted = (mail: ZohoListed) => !mind.known.has(mail.id) && mayTry(mail);
    const result = () => ({ tried, failed, waitMs, isUnsorted });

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
    /** Reads one mail, or only its headers, and says whether that worked. */
    const readOne = async (mail: ZohoListed, headersAlone = false): Promise<boolean> => {
      try {
        const text = headersAlone ? oneLine(mail.summary) : mailText(await readContent(ask, notes.mailbox, notes.inbox, mail.id, signal), oneLine(mail.subject));
        const headers = await readHeaders(ask, notes.mailbox, notes.inbox, mail.id, signal);
        mind.failures.delete(mail.id);
        if (headersAlone) mind.sorted.add(mail.id);
        keep(mail, isByProgram(headers) ? null : itemOf(mail, text, headers, notes, headersAlone));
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
    const isDueAgain = (trial: ZohoNotes['tried']) => !trial || deps.now() - trial.at >= DAY_MS;
    const isDue = isDueAgain(tried);
    const isOnShort = (isDue && short.length > 0) || closed.some(isUnsorted)
      || (triedHeaders?.keeps ? short.some((mail) => !mind.sorted.has(mail.id) && mayTry(mail)) : isDueAgain(triedHeaders) && short.length > 0);
    if (!tried?.keeps && (wanted().length > 0 || isOnShort)) {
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
        // The headers alone tell a newsletter. They get a trial of their own, with the same care.
        const other = isUnread && !isPaused && !triedHeaders?.keeps && isDueAgain(triedHeaders)
          ? [...wanted(), ...short].find((mail) => mail !== one && page.ids.includes(mail.id)) : undefined;
        if (other) {
          triedHeaders = { keeps: false, at: deps.now() };
          note({ triedHeaders });
          if (await readOne(other, true) && (await unread()).ids.includes(other.id)) {
            triedHeaders = { ...triedHeaders, keeps: true };
            note({ triedHeaders });
          }
        }
      } catch (error) {
        stopsAll(error);
        return result();
      }
    }
    const longer = tried?.keeps || isUnread ? [...short, ...closed.filter(isUnsorted)].filter((mail) => (isUnread?.(mail)
      // A closed one that may not be read keeps its first lines, so that it is not asked about at each look.
      ? (triedHeaders?.keeps ? !mind.sorted.has(mail.id) : closed.includes(mail))
      : !mind.known.has(mail.id) || mind.known.get(mail.id)?.comms?.linkedReply?.firstLines)) : [];
    const seen = new Set<string>();
    let texts = 0;
    const next = () => [...wanted(), ...longer].find((mail) => !seen.has(mail.id) && mayTry(mail));
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      for (let mail = next(); mail && texts < TEXTS_A_LOOK && !isPaused; mail = next()) {
        seen.add(mail.id);
        const headersAlone = isUnread?.(mail) === true;
        if (headersAlone && !triedHeaders?.keeps) {
          keepFirstLines(mail);
          continue;
        }
        texts++;
        await readOne(mail, headersAlone);
      }
    }));
    return result();
  }

  interface Senders {
    ask: ZohoAsk;
    notes: ZohoNotes;
    mind: Memory;
    signal?: AbortSignal;
    own: ReadonlySet<string>;
    isPaused: boolean;
    /** The mails that wait and do not say yet whether the person ever wrote to their sender. */
    mails: ZohoListed[];
  }

  /** Finds out whether the person ever wrote to the senders of these mails: in the conversation, or by any mail that was sent to them. */
  async function findSenders({ ask, notes, mind, signal, own, isPaused, mails }: Senders) {
    let waitMs: number | undefined;
    const { mailbox, sent } = notes;
    const before = deps.now() + CLOCK_SLACK_MS;
    const recipients = ({ to, cc }: ZohoListed) => [to, cc].flatMap(addressesIn);
    const written = new Set<string>();
    for (const mail of mind.sent.values()) for (const one of [mail.thread, ...recipients(mail)]) written.add(one);
    /** True and false when that is known, null when Zoho cannot say, and undefined while it was not asked. */
    const wroteTo = (mail: ZohoListed): boolean | null | undefined => {
      const address = addressesIn(mail.from)[0];
      if (!address) return null;
      if (written.has(mail.thread) || written.has(address)) return true;
      const known = [mind.wroteTo.get(address), mail.inTalk ? mind.wroteIn.get(mail.thread) : false];
      return known.includes(true) ? true : known.includes(undefined) ? undefined : known.includes(null) ? null : false;
    };
    const wroteIn = async (thread: string, id: string): Promise<boolean | null> => {
      const page = await readPage(ask, mailbox, { thread }, { limit: ZOHO_MOST, signal });
      if (page.mails.some((mail) => addressesIn(mail.from).some((address) => own.has(address)))) return true;
      return page.ids.includes(id) && page.odd.length === 0 && page.ids.length < ZOHO_MOST ? false : null;
    };
    const hasSent = (address: string) => hasSentTo(ask, mailbox, { sent, own }, address, before, signal);

    /** Asks one thing, and keeps the answer. One that does not come twice leaves it open for a day. */
    const learn = async (known: Map<string, boolean | null>, key: string, answer: () => Promise<boolean | null>) => {
      if (isPaused || known.has(key)) return;
      // The mail that began a conversation has its ID, and counts its own failures.
      const counted = `sender ${key}`;
      try {
        known.set(key, await answer());
        mind.failures.delete(counted);
      } catch (error) {
        if (!(error instanceof ServiceError) || error.problem === 'signed_out' || error.problem === 'gone') throw error;
        signal?.throwIfAborted();
        if (error.problem === 'busy') {
          isPaused = true;
          waitMs = error.waitMs;
          return;
        }
        const failures = (mind.failures.get(counted) ?? 0) + 1;
        mind.failures.set(counted, failures);
        if (failures >= TRIES || !error.passing) known.set(key, null);
      }
    };
    // The person may write to somebody at any time, so a "never" holds for the mails of one look.
    for (const known of [mind.wroteTo, mind.wroteIn]) for (const [key, wrote] of known) if (wrote === false && key !== PROOF) known.delete(key);
    // What stayed open is asked again each day, and with it the proof, unless that is there.
    if (mails.length > 0 && deps.now() - mind.openAgainAt >= DAY_MS) {
      mind.openAgainAt = deps.now();
      for (const known of [mind.wroteTo, mind.wroteIn]) {
        for (const [key, wrote] of known) {
          if (wrote !== null && !(key === PROOF && wrote === false)) continue;
          known.delete(key);
          mind.failures.delete(`sender ${key}`);
        }
      }
    }
    const open = mails.filter((mail) => wroteTo(mail) === undefined).sort((a, b) => b.at - a.at).slice(0, SENDERS_A_LOOK);
    // Zoho does not say that a search finds sent mail, so it has to find one that was sent before its "none" counts.
    const isNothingSent = mind.sent.size === 0 && mind.sentFrom === -Infinity;
    if (open.length > 0 && !isNothingSent) {
      const example = [...mind.sent.values()].sort((a, b) => a.at - b.at).flatMap(recipients).find((address) => !own.has(address));
      await learn(mind.wroteTo, PROOF, async () => (example === undefined ? null : hasSent(example)));
    }
    const proof = isNothingSent || mind.wroteTo.get(PROOF);
    const byAddress = [...Map.groupBy(open, (mail) => addressesIn(mail.from)[0])];
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      for (let next = byAddress.shift(); next && !isPaused; next = byAddress.shift()) {
        const [address, its] = next;
        for (const { thread, id, inTalk } of its) if (inTalk) await learn(mind.wroteIn, thread, () => wroteIn(thread, id));
        // One yes is enough, and without the proof yet the search waits for the next look.
        if (proof === undefined || its.every((mail) => wroteTo(mail) === true)) continue;
        await learn(mind.wroteTo, address, async () => (isNothingSent ? false : proof ? hasSent(address) : null));
      }
    }));
    mind.sendersPaused = isPaused ? mind.sendersPaused + 1 : 0;
    // While Zoho goes on asking to wait, the mails come in without it, and a later look finds it out.
    return { wroteTo, waitMs, isOpen: (mail: ZohoListed) => mind.sendersPaused < TRIES && mails.includes(mail) && wroteTo(mail) === undefined };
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
