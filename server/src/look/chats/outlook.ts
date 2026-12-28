import { list, rec, str } from '../../linked-accounts/ask.js';
import { PlaceUnread, type PlacesFor } from '../places.js';
import { atMost, each, keptFor, listIn, type Account } from './account.js';
import { partsOfMail, talkOfMails, UNREAD, type Mail } from './mail.js';
import { ANYWHERE, talkPlace, type Found, type Read, type Talk } from './talk.js';
import { namesOfOthers, type Person, type WhoseIs } from './whose.js';

const NAME = 'Outlook';
const AT_ONCE = 100;
/** A conversation of more mails than this, or in more pages, counts as not read. */
const MOST_MAILS = 300;
const MOST_PAGES = 20;
/** Microsoft allows four questions at once to a mailbox, and the Inbox needs its own. */
const AT_THE_SAME_TIME = 2;
/** Mails that came or went meanwhile are seen after this. */
const FRESH_MS = 5 * 60_000;
const FIELDS = 'id,conversationId,parentFolderId,subject,from,toRecipients,ccRecipients,bccRecipients,sentDateTime,isDraft,webLink,body';

interface Folders { sent: string | null; left: Set<string> }
interface Conversation { readAt: number; talk: Talk; names: string[]; colleagues: string[]; at: ReadonlyMap<string, number> }
interface Known { folders?: Folders; conversations: Map<string, Conversation> }

/** Microsoft reads a search as a small language, in which some signs mean something. Words side by side all have to be there. */
const searched = (words: readonly string[]) => words.join(' ').replace(/["\\:()<>=*&#%+]/g, ' ').replace(/(^|\s)-+/g, '$1').replace(/\s+/g, ' ').trim();
const nameOf = (box: unknown) => str(rec(rec(box).emailAddress).name) ?? str(rec(rec(box).emailAddress).address);
const personOf = (box: unknown): Person => ({ address: str(rec(rec(box).emailAddress).address), names: [str(rec(rec(box).emailAddress).name) ?? ''] });

/** The mails of a connected Outlook account. It reads by words, and a mail comes with its conversation. */
export function outlookPlaces(account: () => Account | null, whoseIs: WhoseIs): PlacesFor {
  const memory = keptFor(NAME, account, (): Known => ({ conversations: new Map() }));
  const inTurn = atMost(AT_THE_SAME_TIME);
  const ask: typeof memory.ask = (...one) => inTurn(() => memory.ask(...one));

  async function foldersOf(kept: Known, signal: AbortSignal): Promise<Folders> {
    const idOf = async (name: string) => {
      const folder = await ask(`mailFolders/${name}?$select=id`, signal);
      const id = str(rec(folder).id);
      if (folder !== undefined && !id) throw new PlaceUnread(`${NAME} could not be read.`);
      return id;
    };
    const [sent, ...left] = await each(['sentitems', 'deleteditems', 'junkemail', 'drafts'], idOf);
    return kept.folders ??= { sent, left: new Set(left.filter((id) => id !== null)) };
  }

  async function conversationOf(id: string, signal: AbortSignal): Promise<Conversation> {
    const { now, kept } = memory.of();
    const before = kept.conversations.get(id);
    if (before && Date.now() - before.readAt < FRESH_MS) return before;
    const folders = await foldersOf(kept, signal);
    const mails: Record<string, unknown>[] = [];
    const filter = encodeURIComponent(`conversationId eq '${id.replaceAll("'", "''")}'`);
    // A page can be short, or empty, and still have another one behind it.
    let query: string | null = `?$filter=${filter}&$top=${AT_ONCE}&$select=${FIELDS}`;
    for (let page = 0; query && page < MOST_PAGES && mails.length < MOST_MAILS; page += 1) {
      const body = await ask(`messages${query}`, signal, { Prefer: 'outlook.body-content-type="text"' });
      mails.push(...listIn(NAME, body, 'value', 'id'));
      const next = rec(body)['@odata.nextLink'];
      if (next !== undefined && next !== null && !(typeof next === 'string' && URL.canParse(next) && new URL(next).search)) throw new PlaceUnread(`${NAME} could not be read.`);
      query = next ? new URL(String(next)).search : null;
    }
    const isLeft = (mail: Record<string, unknown>) => folders.left.has(String(mail.parentFolderId));
    const all = [...new Map(mails.map((mail) => [mail.id, mail])).values()].filter(({ isDraft }) => isDraft !== true).toSorted((a, b) => String(a.sentDateTime).localeCompare(String(b.sentDateTime)));
    const read = all.filter((mail) => !isLeft(mail));
    const { talk, at } = talkOfMails(all.map((mail): Mail => {
      const { content } = rec(mail.body);
      // Anybody can write any sender. Only the folder of what the person sent says that they wrote it.
      const isOwn = folders.sent !== null && mail.parentFolderId === folders.sent;
      return {
        id: `${id}\n${String(mail.id)}`, by: isOwn ? 'person' : 'other', who: isOwn ? null : nameOf(mail.from), at: str(mail.sentDateTime), subject: str(mail.subject), ...(isLeft(mail) && { isKept: true }),
        ...(typeof content === 'string' ? partsOfMail(content) : UNREAD),
      };
    }), str(read[0]?.subject), str(read.at(-1)?.webLink));
    const { names, colleagues } = namesOfOthers(all.flatMap(({ from, toRecipients, ccRecipients, bccRecipients }) => [from, ...[toRecipients, ccRecipients, bccRecipients].flatMap(list)].map(personOf)), now.own.addresses);
    const conversation = {
      readAt: Date.now(), talk: { ...talk, gaps: query ? [ANYWHERE] : [] }, at, colleagues, names: [...new Set([...names, ...all.map(({ subject }) => str(subject) ?? '')])],
    };
    kept.conversations.set(id, conversation);
    return conversation;
  }

  const places: PlacesFor = (card, isAgreed = () => true) => {
    memory.askOnlyWhile(isAgreed);
    const whose = whoseIs(card);
    const now = memory.now();
    if (!whose || !now || !whose.serves(now.route)) return [];
    return [memory.only(whose, talkPlace({ id: 'outlook-zoho', name: NAME, holds: 'mails, each one is an entry and comes with its conversation' }, {
      async find(words, signal) {
        const { kept } = memory.of();
        const { folders = await foldersOf(kept, signal) } = kept;
        const found = new Map<string, Found & { held: string[] }>();
        let more = false;
        // The newest come first, so an older one with all of the words is found by a search of its own.
        await each([...(words.length > 1 ? [words] : []), ...words.map((word) => [word])], async (some) => {
          const search = searched(some);
          if (!search) return;
          const page = await ask(`messages?$search=${encodeURIComponent(`"${search}"`)}&$top=${AT_ONCE}&$select=id,conversationId,parentFolderId,sentDateTime,isDraft`, signal);
          more ||= Boolean(rec(page)['@odata.nextLink']);
          for (const mail of listIn(NAME, page, 'value', 'id')) {
            if (mail.isDraft === true || folders.left.has(String(mail.parentFolderId))) continue;
            if (!str(mail.conversationId)) throw new PlaceUnread(`${NAME} could not be read.`);
            const key = `${str(mail.conversationId)}\n${str(mail.id)}`;
            const held = found.get(key)?.held ?? [];
            found.set(key, { key, at: str(mail.sentDateTime), held: [...new Set([...held, ...some])] });
          }
        });
        return { found: [...found.values()], more };
      },
      async read(keys, signal) {
        const { now } = memory.of();
        if (!whose.serves(now.route)) return new Map();
        const ids = [...new Set(keys.map((key) => key.split('\n')[0]))];
        const read = new Map(await each(ids, async (id) => [id, await conversationOf(id, signal)] as const));
        return new Map(keys.flatMap((key): [string, Read][] => {
          const { talk, names, colleagues, at } = read.get(key.split('\n')[0])!;
          const index = at.get(key) ?? talk.lines.findIndex((line) => line.id === key && !line.isKept);
          const mayShow = () => {
            const { now: { generation, route } } = memory.of();
            return generation === now.generation && whose.serves(route) && whose.mayAppear(names, colleagues);
          };
          return index >= 0 && talk.lines[index] && mayShow() ? [[key, { talk, at: index, mayShow }]] : [];
        }));
      },
    }, 'whole'))];
  };
  return Object.assign(places, { isConnected: () => memory.now() !== null });
}
