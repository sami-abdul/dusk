import { decodeHtmlEntities, looksLikeHtml } from '../../collectors/comms.js';
import { str } from '../../linked-accounts/ask.js';
import { PlaceUnread, type PlacesFor } from '../places.js';
import { atMost, each, keptFor, listIn, type Account } from './account.js';
import { partsOfMail, talkOfMails, textOfHtml, type Mail } from './mail.js';
import { ANYWHERE, talkPlace, type Found, type Read, type Talk } from './talk.js';
import { namesOfOthers, type Person, type Whose, type WhoseIs } from './whose.js';

const NAME = 'Zoho Mail';
/** The most that Zoho lists at once. */
const AT_ONCE = 200;
/** A conversation of more mails than this counts as not read. */
const MOST_MAILS = 300;
/** Zoho does not say how often it may be asked, and the Inbox needs its own questions. */
const AT_THE_SAME_TIME = 2;
/** Mails that came or went meanwhile are seen after this. */
const FRESH_MS = 5 * 60_000;
/** Without a time Zoho leaves out the mails of the last two minutes. Its clock and this one may differ. */
const CLOCK_SLACK_MS = 2 * 60_000;
const NOT_OPENED = 'the rest of a mail that you have not opened';
const NOT_GIVEN = 'the rest of a mail that Zoho did not hand out';
const REPLY_SUBJECT = /^(?:re|aw|antw|sv|vs|r|rif|ref)\s?:/i;
/** What Zoho writes above a quote: "---- On Mon, 03 Nov 2025 10:12:00 +0100 Lee Novak <lee@northwind.example> wrote ----" */
const WROTE = /^((?:> ?)*)-*[ \t]?(On [^\n]{6,210} wrote)[ \t]?-+$/gm;

/** `status` is as Zoho sends it. `to` and `cc` are null where Zoho left them out, which is another thing than nobody. */
interface Row {
  id: string; folder: string; thread: string; isAlone: boolean; at: number | null; status: string;
  from: string; sender: string; to: string | null; cc: string | null; bcc: string; subject: string; summary: string;
}
interface Folders { trash: Set<string>; unsent: Set<string> }
/** `talk` is null while only the names were read, because the mails belong to somebody else than the card that asked. */
interface Conversation { readAt: number; ids: ReadonlySet<string>; names: string[]; colleagues: string[]; talk: Talk | null; at: ReadonlyMap<string, number> }
interface Known { folders?: Folders; rows: Map<string, Row>; conversations: Map<string, Conversation>; texts: Map<string, ReturnType<typeof partsOfMail>> }
type Ask = (path: string) => Promise<unknown>;

const notRead = () => new PlaceUnread(`${NAME} could not be read.`);
/** An ID that came as a number too long for one is no longer the one that Zoho sent. */
const idOf = (value: unknown): string | null => ((typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{1,30}$/.test(String(value)) ? String(value) : null);
const lineOf = (value: unknown): string => decodeHtmlEntities(typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim();
const fieldOf = (value: unknown): string | null => (typeof value === 'string' ? lineOf(value) : null);

function rowOf(mail: Record<string, unknown>): Row {
  const [id, folder, thread, at] = [mail.messageId, mail.folderId, mail.threadId, mail.receivedTime ?? mail.receivedtime].map(idOf);
  if (!id || !folder) throw notRead();
  const isAlone = !thread || thread === '0';
  return {
    id, folder, isAlone, thread: isAlone ? id : thread, at: at ? Number(at) : null, status: String(mail.status), from: lineOf(mail.fromAddress), sender: lineOf(mail.sender),
    to: fieldOf(mail.toAddress), cc: fieldOf(mail.ccAddress), bcc: lineOf(mail.bccAddress), subject: lineOf(mail.subject), summary: lineOf(mail.summary),
  };
}
const rowsIn = (body: unknown) => listIn(NAME, { body }, 'body').map(rowOf);

/** Everybody in a field such as `"Lee Novak"<lee@northwind.example>, kim@northwind.example`. A comma in quotes parts nobody. */
const peopleIn = (field: string): Person[] => (field.match(/(?:"(?:\\.|[^"\\])*"?|[^,"])+/g) ?? []).flatMap((part) => {
  const address = /<([^<>]*)>[^<>]*$/.exec(part);
  const name = (address ? part.slice(0, address.index) : part).replace(/["\\]/g, '').trim();
  return name === 'Not Provided' ? [] : [address ? { address: address[1].trim(), names: [name] } : { address: name, names: [] }];
});

/** Letters and digits alone, since Zoho reads a search as a small language. "or" by itself would be one of its signs. */
const searchKeyOf = (words: readonly string[]): string =>
  words.flatMap((word) => word.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).filter((part) => part.toLowerCase() !== 'or').map((part) => `entire:${part}`).join('::');

/** The mails of a connected Zoho mailbox. It reads by words, and a mail comes with its conversation. */
export function zohoPlaces(account: () => Account | null, whoseIs: WhoseIs): PlacesFor {
  const memory = keptFor(NAME, account, (): Known => ({ rows: new Map(), conversations: new Map(), texts: new Map() }));
  const inTurn = atMost(AT_THE_SAME_TIME);

  /** Asks only as long as it is the mailbox that this reading began with, and as that one serves the card. */
  const askFor = (whose: Whose, kept: Known, signal: AbortSignal): Ask => {
    const failed = new AbortController();
    const either = AbortSignal.any([signal, failed.signal]);
    const still = () => {
      const { now, kept: same } = memory.of();
      if (same !== kept) throw new PlaceUnread(`${NAME} is not connected any more.`, 5_000);
      if (!whose.serves(now.route)) throw new PlaceUnread(`${NAME} is not there for this any more.`, 5_000);
    };
    return (path) => inTurn(async () => {
      either.throwIfAborted();
      try {
        still();
        const answer = await memory.ask(path, either);
        still();
        return answer;
      } catch (error) {
        // What was to be asked beside it is not asked any more.
        failed.abort(error);
        throw error;
      }
    });
  };

  async function foldersOf(kept: Known, ask: Ask): Promise<Folders> {
    if (kept.folders) return kept.folders;
    const all = listIn(NAME, { body: await ask('folders') }, 'body');
    const idsOf = (needed: string[], others: string[] = []) => {
      if (!needed.every((type) => all.some(({ folderType }) => folderType === type))) throw notRead();
      return new Set(all.flatMap(({ folderId, folderType }) => ([...needed, ...others].includes(String(folderType)) ? idOf(folderId) ?? [] : [])));
    };
    return (kept.folders = { trash: idsOf(['Trash', 'Spam']), unsent: idsOf(['Drafts'], ['Templates', 'Outbox']) });
  }

  const listQuery = (thread: string, start: number) => `messages/view?${new URLSearchParams({
    threadId: thread, includesent: 'true', includearchive: 'true', includeto: 'true', sortBy: 'date', sortorder: 'false', start: String(start), limit: String(AT_ONCE),
  }).toString()}`;

  /** The mails of a conversation, and one more than a look reads when there are more. */
  async function listed(thread: string, ask: Ask): Promise<Row[]> {
    const rows = new Map<string, Row>();
    let last: string | null = null;
    // Each page begins with the last mail of the one before. So none is missed when one came or went meanwhile, and a short page is no end.
    for (let start = 1; rows.size <= MOST_MAILS;) {
      const page = rowsIn(await ask(listQuery(thread, start)));
      const known = last === null ? 0 : page.findIndex(({ id }) => id === last) + 1;
      if (last !== null && !known) throw notRead();
      if (page.length === known) break;
      for (const row of page) rows.set(row.id, row);
      last = page.at(-1)!.id;
      start += page.length - 1;
    }
    return [...rows.values()];
  }

  /** The mails that count as opened. Zoho's pages do not say what the marks in a list mean, so its list of unread mails has to agree. */
  async function openedOf(rows: readonly Row[], thread: string, ask: Ask): Promise<ReadonlySet<string>> {
    if (rows.length === 1 && rows[0].isAlone) return new Set(rows[0].status === 'read' ? [rows[0].id] : []);
    const said = rows.filter(({ status }) => status === '1' || status === 'read');
    if (!said.length) return new Set();
    const unread = rowsIn(await ask(`${listQuery(thread, 1)}&status=unread`));
    return new Set(unread.length >= AT_ONCE ? [] : said.map(({ id }) => id).filter((id) => !unread.some((row) => row.id === id)));
  }

  /** What a mail says, as far as that leaves it as it is. */
  async function textOf({ id, folder, summary }: Row, mayRead: boolean, kept: Known, ask: Ask): Promise<ReturnType<typeof partsOfMail> & { incomplete?: string }> {
    const known = kept.texts.get(id);
    if (known) return known;
    if (!mayRead) return { own: summary, quotes: [], incomplete: NOT_OPENED };
    // Without the mark Zoho leaves out what the mail quotes, and that can hold a question that nobody else has.
    const answer = await ask(`folders/${folder}/messages/${id}/content?includeBlockContent=true`) as { content?: unknown } | undefined;
    if (typeof answer?.content !== 'string') return { own: summary, quotes: [], incomplete: NOT_GIVEN };
    const parts = partsOfMail((looksLikeHtml(answer.content) ? textOfHtml(answer.content) : decodeHtmlEntities(answer.content)).replace(WROTE, (_, marks: string, words: string) => `${marks}${words.replace(/ [+-]\d{4}(?= )/, '')}:`));
    kept.texts.set(id, parts);
    return parts;
  }

  /** The conversation with these mails. Its texts are read only when it may appear. */
  async function conversationOf(thread: string, wanted: readonly string[], whose: Whose, kept: Known, ask: Ask): Promise<Conversation> {
    const before = kept.conversations.get(thread);
    if (before && Date.now() - before.readAt < FRESH_MS && wanted.every((id) => before.ids.has(id)) && (before.talk || !whose.mayAppear(before.names, before.colleagues))) return before;
    const { trash, unsent } = await foldersOf(kept, ask);
    const { own, mailbox } = memory.of().now;
    const found = wanted.flatMap((id) => kept.rows.get(id) ?? []);
    let rows: Row[];
    let isWhole = true;
    if (found[0]?.isAlone) {
      const [row] = found;
      // Zoho's page shows a search without the recipients, also when they are asked for.
      const more = row.to === null || row.cc === null ? await ask(`folders/${row.folder}/messages/${row.id}/details`) : undefined;
      rows = [more ? { ...row, ...(({ to, cc, bcc }) => ({ to, cc, bcc }))(rowOf(more as Record<string, unknown>)) } : row];
    } else {
      rows = await listed(thread, ask);
      // A list without the mail that was found is not what Zoho's page says it is.
      const missing = found.filter(({ id }) => !rows.some((row) => row.id === id));
      isWhole = rows.length <= MOST_MAILS && !missing.length;
      rows.push(...missing);
    }
    const all = rows.filter(({ folder }) => !unsent.has(folder)).toSorted((a, b) => (a.at ?? 0) - (b.at ?? 0));
    const isSent = ({ folder }: Row) => folder === mailbox?.sent;
    const peopleOf = ({ from, sender, to, cc, bcc }: Row): Person[] => [{ address: from, names: [sender] }, ...[to ?? '', cc ?? '', bcc].flatMap(peopleIn)];
    // Without the recipients nobody can say whose a mail is, also when all of them got a blind copy.
    isWhole &&= all.every((row) => row.to !== null && row.cc !== null && (!isSent(row) || peopleOf(row).length > 1)) && (all.length < 2 || all.every(({ at }) => at !== null));
    const { names, colleagues } = namesOfOthers(all.flatMap(peopleOf), own.addresses);
    names.push(...new Set(all.map(({ subject }) => subject)));
    const conversation: Conversation = { readAt: Date.now(), ids: new Set(rows.map(({ id }) => id)), names, colleagues, talk: null, at: new Map() };
    kept.conversations.set(thread, conversation);
    if (!whose.mayAppear(names, colleagues)) return conversation;
    const opened = isWhole && !mailbox?.staysUnread ? await openedOf(all, thread, ask) : null;
    const mails = await each(all, async (row): Promise<Mail> => {
      const { own: said, quotes, incomplete } = await textOf(row, isWhole && (!opened || opened.has(row.id)), kept, ask);
      const isEmpty = !said && !quotes.length;
      return {
        id: `${thread}\n${row.id}`, by: isSent(row) ? 'person' : 'other', who: isSent(row) ? null : row.sender || row.from || null, at: row.at === null ? null : new Date(row.at).toISOString(), subject: row.subject || null,
        // Some people write all they want to say into the subject. An answer without words still counts for what stands behind it.
        own: said || (isEmpty ? row.subject || (incomplete ? '-' : '') : ''), quotes, ...(incomplete && { incomplete }),
        ...((trash.has(row.folder) || (isEmpty && (!row.subject || REPLY_SUBJECT.test(row.subject)))) && { isKept: true }),
      };
    });
    // Zoho names no address at which a mail opens.
    const { talk, at } = talkOfMails(mails, str(all.find(({ folder }) => !trash.has(folder))?.subject), null);
    const whole = { ...conversation, talk: { ...talk, gaps: isWhole ? [] : [ANYWHERE] }, at };
    kept.conversations.set(thread, whole);
    return whole;
  }

  const places: PlacesFor = (card, isAgreed = () => true) => {
    memory.askOnlyWhile(isAgreed);
    const whose = whoseIs(card);
    const now = memory.now();
    if (!whose || !now || !whose.serves(now.route)) return [];
    return [talkPlace({ id: 'zoho-mail', name: NAME, holds: 'mails, each one is an entry and comes with its conversation' }, {
      async find(words, signal) {
        const { kept } = memory.of();
        const ask = askFor(whose, kept, signal);
        const { trash, unsent } = await foldersOf(kept, ask);
        const found = new Map<string, Found & { held: string[] }>();
        let more = false;
        // An older mail with all of the words can lie behind many newer ones with one of them, so it is found by a search of its own.
        await each([...(words.length > 1 ? [words] : []), ...words.map((word) => [word])], async (some) => {
          const searchKey = searchKeyOf(some);
          if (!searchKey) return;
          const rows = rowsIn(await ask(`messages/search?${new URLSearchParams({ searchKey, receivedTime: String(Date.now() + CLOCK_SLACK_MS), start: '1', limit: String(AT_ONCE), includeto: 'true' }).toString()}`));
          more ||= rows.length >= AT_ONCE;
          for (const row of rows) {
            if (trash.has(row.folder) || unsent.has(row.folder)) continue;
            kept.rows.set(row.id, row);
            const key = `${row.thread}\n${row.id}`;
            found.set(key, { key, at: row.at === null ? null : new Date(row.at).toISOString(), held: [...new Set([...found.get(key)?.held ?? [], ...some])] });
          }
        });
        return { found: [...found.values()], more };
      },
      async read(keys, signal) {
        const { now, kept } = memory.of();
        if (!whose.serves(now.route)) return new Map();
        const ask = askFor(whose, kept, signal);
        const threads = [...Map.groupBy(keys, (key) => key.split('\n')[0])];
        const read = new Map(await each(threads, async ([thread, some]) => [thread, await conversationOf(thread, some.map((key) => key.split('\n')[1]), whose, kept, ask)] as const));
        return new Map(keys.flatMap((key): [string, Read][] => {
          const { talk, names, colleagues, at } = read.get(key.split('\n')[0])!;
          const index = at.get(key) ?? talk?.lines.findIndex(({ id }) => id === key) ?? -1;
          const mayShow = () => {
            const { now, kept: same } = memory.of();
            return same === kept && whose.serves(now.route) && whose.mayAppear(names, colleagues);
          };
          return talk?.lines[index] && mayShow() ? [[key, { talk, at: index, mayShow }]] : [];
        }));
      },
    }, 'whole')];
  };
  return Object.assign(places, { isConnected: () => memory.now() !== null });
}
