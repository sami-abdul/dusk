import { decodeHtmlEntities, looksLikeHtml } from '../../collectors/comms.js';
import { addressesIn } from '../../comms/addresses.js';
import { rec, str } from '../../linked-accounts/ask.js';
import { PlaceUnread, type PlacesFor } from '../places.js';
import { atMost, each, keptFor, listIn, type Account } from './account.js';
import { partsOfMail, talkOfMails, textOfHtml, type Mail } from './mail.js';
import { ANYWHERE, REPLY, talkPlace, type Brought, type Found, type Read, type Talk } from './talk.js';
import { namesOfOthers, type Person, type Whose, type WhoseIs } from './whose.js';

const NAME = 'Zoho Mail';
/** The most that Zoho lists at once. */
const AT_ONCE = 200;
/** A conversation of more mails than this counts as not read. */
const MOST_MAILS = 300;
/** Zoho does not say how often it may be asked, and the Inbox needs its own questions. */
const AT_THE_SAME_TIME = 2;
/** Without a time Zoho leaves out the mails of the last two minutes. Its clock and this one may differ. */
const CLOCK_SLACK_MS = 2 * 60_000;
const NOT_OPENED = 'the rest of a mail that you have not opened';
const NOT_GIVEN = 'the rest of a mail that Zoho did not hand out';
/** `REPLY` knows no language that nobody thought of, so where a text is missing any short word before a colon counts too. */
const CAN_BE_REPLY = /^\s*(?:\[[^\]\n]*\]\s*)*[\p{L}\p{M}]{1,12}\s*(?:\[\d+\])?\s*[:：]/u;
/** What Zoho writes above a quote: "---- On Mon, 03 Nov 2025 10:12:00 +0100 Lee Novak <lee@northwind.example> wrote ----" */
const WROTE = /^((?:> ?)*)-*[ \t]?(On [^\n]{6,210} wrote)[ \t]?-+$/gm;

/**
 * `status` is as Zoho sends it. `to` and `cc` are null where Zoho left them out, which is another thing than nobody. `thread` is null
 * while no conversation is named, and `count` is how many mails Zoho counts in it, or 0.
 */
interface Row {
  id: string; folder: string; thread: string | null; count: number; at: number | null; status: string;
  from: string; sender: string; to: string | null; cc: string | null; bcc: string; subject: string; summary: string;
}
interface Folders { trash: Set<string>; unsent: Set<string> }
interface Conversation { talk: Talk; names: string[]; colleagues: string[]; at: ReadonlyMap<string, number> }
type Text = Pick<Mail, 'own' | 'quotes' | 'incomplete' | 'isCut' | 'brings'>;
/** Only what a mail says is kept. Its conversation is listed anew each time, since a mail that came meanwhile can name another client. */
interface Known { folders?: Folders; rows: Map<string, Row>; texts: Map<string, Text> }

const notRead = () => new PlaceUnread(`${NAME} could not be read.`);
/** Null for what is no ID, or no longer the one that Zoho sent because it was too long for a number. */
const idOf = (value: unknown): string | null => ((typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{1,30}$/.test(String(value)) ? String(value) : null);
const lineOf = (value: unknown): string => decodeHtmlEntities(typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim();
const fieldOf = (value: unknown): string | null => (typeof value === 'string' ? lineOf(value) : null);

function rowOf(mail: Record<string, unknown>): Row {
  const [id, folder, thread, at] = [mail.messageId, mail.folderId, mail.threadId, mail.receivedTime ?? mail.receivedtime].map(idOf);
  if (!id || !folder || (mail.threadId && !thread)) throw notRead();
  return {
    id, folder, thread: thread === '0' ? null : thread, count: Number(mail.threadCount) || 0, at: at ? Number(at) : null, status: String(mail.status), from: lineOf(mail.fromAddress), sender: lineOf(mail.sender),
    to: fieldOf(mail.toAddress), cc: fieldOf(mail.ccAddress), bcc: lineOf(mail.bccAddress), subject: lineOf(mail.subject), summary: lineOf(mail.summary),
  };
}
const rowsIn = (body: unknown) => listIn(NAME, { body }, 'body').map(rowOf);
const isMarkedOpened = ({ status }: Row) => status === '1' || status === 'read';
const isMarkedUnread = ({ status }: Row) => status === '0' || status === 'unread';

/** Everybody in a field such as `"Lee Novak"<lee@northwind.example>, kim@northwind.example`. A comma in quotes parts nobody. */
const peopleIn = (field: string): Person[] => (field === 'Not Provided' ? [] : (field.match(/(?:"(?:\\.|[^"\\])*"?|[^,"])+/g) ?? []).map((part) => {
  const address = /<([^<>]*)>[^<>]*$/.exec(part);
  const name = (address ? part.slice(0, address.index) : part).replace(/["\\]/g, '').trim();
  return address ? { address: address[1].trim(), names: [name] } : { address: name, names: [] };
}));

/** Letters and digits alone, since Zoho reads a search as a small language. "or" by itself would be one of its signs. */
const searchKeyOf = (words: readonly string[]): string =>
  words.flatMap((word) => word.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).filter((part) => part.toLowerCase() !== 'or').map((part) => `entire:${part}`).join('::');

/** The mails of a connected Zoho mailbox. It reads by words, and a mail comes with its conversation. */
export function zohoPlaces(account: () => Account | null, whoseIs: WhoseIs): PlacesFor {
  const memory = keptFor(NAME, account, (): Known => ({ rows: new Map(), texts: new Map() }));
  const inTurn = atMost(AT_THE_SAME_TIME);
  const ask = (path: string, signal: AbortSignal) => inTurn(() => memory.ask(path, signal));

  async function foldersOf(kept: Known, signal: AbortSignal): Promise<Folders> {
    if (kept.folders) return kept.folders;
    const all = listIn(NAME, { body: await ask('folders', signal) }, 'body').map(({ folderId, folderType }) => ({ id: idOf(folderId), type: folderType }));
    // Without its ID nobody knows which mails lie in a folder, and those of some may not show.
    if (all.some(({ id }) => !id)) throw notRead();
    const idsOf = (needed: string[], others: string[] = []) => {
      if (!needed.every((name) => all.some(({ type }) => type === name))) throw notRead();
      return new Set(all.flatMap(({ id, type }) => ([...needed, ...others].includes(String(type)) ? id! : [])));
    };
    return (kept.folders = { trash: idsOf(['Trash', 'Spam']), unsent: idsOf(['Drafts'], ['Templates', 'Outbox']) });
  }

  const listQuery = (thread: string, start: number) => `messages/view?${new URLSearchParams({
    threadId: thread, includesent: 'true', includearchive: 'true', includeto: 'true', sortBy: 'date', sortorder: 'false', start: String(start), limit: String(AT_ONCE),
  }).toString()}`;

  /** The mails of a conversation, and one more than a look reads when there are more. */
  async function listed(thread: string, signal: AbortSignal): Promise<Row[]> {
    const rows = new Map<string, Row>();
    let last: string | null = null;
    // Each page begins with the last mail of the one before. So none is missed when one came or went meanwhile, and a short page is no end.
    for (let start = 1; rows.size <= MOST_MAILS;) {
      const page = rowsIn(await ask(listQuery(thread, start), signal));
      const known = last === null ? 0 : page.findIndex(({ id }) => id === last) + 1;
      if (last !== null && !known) throw notRead();
      if (page.length === known) break;
      for (const row of page) rows.set(row.id, row);
      last = page.at(-1)!.id;
      start += page.length - 1;
    }
    return [...rows.values()];
  }

  /**
   * The mails that count as opened. Zoho's pages do not say what the marks in a list mean, so its list of unread mails has to agree.
   * When that list is cut, or lacks one that is marked as unread, nobody knows what else it lacks.
   */
  async function openedOf(rows: readonly Row[], thread: string, signal: AbortSignal): Promise<ReadonlySet<string>> {
    const said = rows.filter(isMarkedOpened);
    if (!said.length) return new Set();
    const unread = new Set(rowsIn(await ask(`${listQuery(thread, 1)}&status=unread`, signal)).map(({ id }) => id));
    const isCut = unread.size >= AT_ONCE || rows.some((row) => isMarkedUnread(row) && !unread.has(row.id));
    return new Set(isCut ? [] : said.map(({ id }) => id).filter((id) => !unread.has(id)));
  }

  const pathOf = ({ folder, id }: Row) => `folders/${folder}/messages/${id}`;
  /** A mail as Zoho knows it at this moment, or null when it is not there any more. */
  const nowOf = async (row: Row, asks: typeof memory.ask, signal: AbortSignal): Promise<Row | null> => {
    const body = await asks(`${pathOf(row)}/details`, signal);
    const now = body === undefined ? null : rowOf(rec(body));
    return now?.id === row.id ? now : null;
  };

  /**
   * What a mail says, as far as that leaves it as it is. Null when it is not opened, and undefined when Zoho does not hand it out.
   * `known`: how many mails of its conversation are known.
   */
  const textOf = (row: Row, known: number, staysUnread: boolean, kept: Known, signal: AbortSignal): Promise<Text | null | undefined> => inTurn(async () => {
    if (!staysUnread) {
      // In the same turn as the text, since the person can mark a mail as unread while others are read.
      const now = await nowOf(row, memory.ask, signal);
      if (!now) return undefined;
      if ((now.thread && now.thread !== row.thread) || now.count > known) throw notRead();
      if (!isMarkedOpened(now)) return null;
    }
    // Without the mark Zoho leaves out what the mail quotes, and that can hold a question that nobody else has.
    const { messageId, content } = rec(await memory.ask(`${pathOf(row)}/content?includeBlockContent=true`, signal));
    if (typeof content !== 'string' || idOf(messageId) !== row.id) return undefined;
    const text = partsOfMail((looksLikeHtml(content) ? textOfHtml(content) : decodeHtmlEntities(content)).replace(WROTE, (_, marks: string, words: string) => `${marks}${words.replace(/ [+-]\d{4}(?= )/, '')}:`));
    kept.texts.set(row.id, text);
    return text;
  });

  /** The first lines of a mail in place of its text. What it quotes is not known, so a word that can be a password stays here. */
  const firstLinesOf = ({ summary, subject }: Row, incomplete: string, isFirst: boolean): Text => {
    const brings: Brought[] = [{ text: 'password' }];
    // It answers something that is in no list, so nobody knows what it was asked for.
    if (isFirst && CAN_BE_REPLY.test(subject)) brings.push({ text: '', isCut: true });
    return { own: summary, quotes: [], incomplete, isCut: true, brings };
  };

  /** The conversation with these mails, or null when it may not appear. Then none of its texts is read. */
  async function conversationOf(thread: string, wanted: readonly string[], whose: Whose, kept: Known, signal: AbortSignal): Promise<Conversation | null> {
    const { trash, unsent } = await foldersOf(kept, signal);
    const { own, mailbox } = memory.of().now;
    const found = wanted.flatMap((id) => kept.rows.get(id) ?? []);
    let named = found.length ? found.find((row) => row.thread)?.thread ?? null : thread;
    let rows: Row[] = [];
    let isWhole = true;
    let isGone = false;
    if (!named) {
      // A search shows no recipients, also when they are asked for. And somebody can have answered the mail since then.
      const [row] = found;
      const now = await nowOf(row, ask, signal);
      named = now?.thread ?? null;
      const known = now ? { ...row, to: now.to, cc: now.cc, bcc: now.bcc } : row;
      kept.rows.set(row.id, known);
      isGone = now === null;
      isWhole = (now?.count ?? 0) < 2;
      rows = [known];
    }
    if (named) {
      rows = await listed(named, signal);
      // A list without the mail that was found, or with fewer than Zoho counts, is not what Zoho's page says it is.
      const missing = found.filter(({ id }) => !rows.some((row) => row.id === id));
      isWhole = rows.length <= MOST_MAILS && !missing.length && [...rows, ...found].every(({ count }) => count <= rows.length);
      rows.push(...missing);
    }
    const all = rows.filter(({ folder }) => !unsent.has(folder)).toSorted((a, b) => (a.at ?? 0) - (b.at ?? 0));
    const isSent = ({ folder }: Row) => folder === mailbox?.sent;
    const peopleOf = ({ from, sender, to, cc, bcc }: Row): Person[] => [{ address: from, names: [sender] }, ...[to ?? '', cc ?? '', bcc].flatMap(peopleIn)];
    const mine = new Set(own.addresses.map((address) => address.trim().toLowerCase()));
    const namesSomebody = ({ to, cc, bcc }: Row) => [to ?? '', cc ?? '', bcc].flatMap(addressesIn).some((address) => !mine.has(address));
    // Without the recipients nobody can say whose a mail is. One from the person that names nobody else can have gone to blind copies,
    // and its copy in the Inbox says as little.
    isWhole &&= all.every((row) => row.to !== null && row.cc !== null && (namesSomebody(row) || !(isSent(row) || addressesIn(row.from).some((address) => mine.has(address))))) && (all.length < 2 || all.every(({ at }) => at !== null));
    const { names, colleagues } = namesOfOthers(all.flatMap(peopleOf), own.addresses);
    names.push(...new Set(all.map(({ subject }) => subject)));
    if (!whose.mayAppear(names, colleagues)) return null;
    const staysUnread = mailbox?.staysUnread === true;
    const opened = !isWhole ? new Set() : staysUnread ? new Set(all.map(({ id }) => id)) : named ? await openedOf(all, named, signal) : new Set(all.filter(isMarkedOpened).map(({ id }) => id));
    const mails = await each(all, async (row): Promise<Mail> => {
      // One that went since it was found has only its first lines left, and the card says what is missing.
      const text = isGone ? undefined : kept.texts.get(row.id) ?? (opened.has(row.id) ? await textOf(row, rows.length, staysUnread, kept, signal) : null);
      const { own: said, quotes, ...rest } = text ?? firstLinesOf(row, text === null ? NOT_OPENED : NOT_GIVEN, row === all[0]);
      const isEmpty = !said && !quotes.length;
      // In the first lines nobody can tell what the person wrote from what they quoted.
      const isPersons = isSent(row) && Boolean(text);
      return {
        ...rest, id: `${thread}\n${row.id}`, by: isPersons ? 'person' : 'other', who: isSent(row) ? null : row.sender || row.from || null, at: row.at === null ? null : new Date(row.at).toISOString(), subject: row.subject || null,
        // Some people write all they want to say into the subject. An answer without words still counts for what stands behind it.
        own: said || (isEmpty ? row.subject : ''), quotes,
        ...((trash.has(row.folder) || (isEmpty && (!row.subject || REPLY.test(row.subject)))) && { isKept: true }),
      };
    });
    // Zoho names no address at which a mail opens.
    const { talk, at } = talkOfMails(mails, str(all.find(({ folder }) => !trash.has(folder))?.subject), null);
    return { talk: { ...talk, gaps: isWhole ? [] : [ANYWHERE] }, names, colleagues, at };
  }

  const places: PlacesFor = (card, isAgreed = () => true) => {
    memory.askOnlyWhile(isAgreed);
    const whose = whoseIs(card);
    const now = memory.now();
    if (!whose || !now || !whose.serves(now.route)) return [];
    return [memory.only(whose, talkPlace({ id: 'zoho-mail', name: NAME, holds: 'mails, each one is an entry and comes with its conversation' }, {
      async find(words, signal) {
        const { kept } = memory.of();
        const { trash, unsent } = await foldersOf(kept, signal);
        const found = new Map<string, Found & { held: string[] }>();
        let more = false;
        // An older mail with all of the words can lie behind many newer ones with one of them, so it is found by a search of its own.
        await each([...(words.length > 1 ? [words] : []), ...words.map((word) => [word])], async (some) => {
          const searchKey = searchKeyOf(some);
          if (!searchKey) return;
          const rows = rowsIn(await ask(`messages/search?${new URLSearchParams({ searchKey, receivedTime: String(Date.now() + CLOCK_SLACK_MS), start: '1', limit: String(AT_ONCE), includeto: 'true' }).toString()}`, signal));
          more ||= rows.length >= AT_ONCE;
          for (const row of rows) {
            if (trash.has(row.folder) || unsent.has(row.folder)) continue;
            kept.rows.set(row.id, row);
            const key = `${row.thread ?? row.id}\n${row.id}`;
            found.set(key, { key, at: row.at === null ? null : new Date(row.at).toISOString(), held: [...new Set([...found.get(key)?.held ?? [], ...some])] });
          }
        });
        return { found: [...found.values()], more };
      },
      async read(keys, signal) {
        const { now, kept } = memory.of();
        if (!whose.serves(now.route)) return new Map();
        const threads = [...Map.groupBy(keys, (key) => key.split('\n')[0])];
        const read = new Map(await each(threads, async ([thread, some]) => [thread, await conversationOf(thread, some.map((key) => key.split('\n')[1]), whose, kept, signal)] as const));
        return new Map(keys.flatMap((key): [string, Read][] => {
          const conversation = read.get(key.split('\n')[0]);
          if (!conversation) return [];
          const { talk, names, colleagues, at } = conversation;
          const index = at.get(key) ?? talk.lines.findIndex((line) => line.id === key && !line.isKept);
          const mayShow = () => {
            const { now: { generation, route } } = memory.of();
            return generation === now.generation && whose.serves(route) && whose.mayAppear(names, colleagues);
          };
          return index >= 0 && mayShow() ? [[key, { talk, at: index, mayShow }]] : [];
        }));
      },
    }, 'whole'))];
  };
  return Object.assign(places, { isConnected: () => memory.now() !== null });
}
