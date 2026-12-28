import { list, rec, str } from '../../linked-accounts/ask.js';
import { PlaceUnread, type PlacesFor } from '../places.js';
import { askAccount, each, keptFor, type Account } from './account.js';
import { partsOfMail, talkOfMails, type Mail } from './mail.js';
import { talkPlace, type Found, type Talk } from './talk.js';
import type { WhoseIs } from './whose.js';

const NAME = 'Outlook';
const AT_ONCE = 100;
/** A conversation of more mails than this comes without its rest. */
const MOST_MAILS = 300;
/** Mails that came or went meanwhile are seen after this. */
const FRESH_MS = 5 * 60_000;
const FIELDS = 'id,conversationId,parentFolderId,subject,from,toRecipients,ccRecipients,sentDateTime,isDraft,webLink,body';

interface Folders { sent: string | null; left: Set<string> }
interface Conversation { readAt: number; talk: Talk; names: string[]; at: ReadonlyMap<string, number> }
interface Known { folders?: Folders; conversations: Map<string, Conversation> }

/** Microsoft reads a search as a small language, in which some signs mean something. Words side by side all have to be there. */
const searched = (words: readonly string[]) => words.join(' ').replace(/["\\:()<>=*&#%+]/g, ' ').replace(/(^|\s)-+/g, '$1').replace(/\s+/g, ' ').trim();
const nameOf = (box: unknown) => str(rec(rec(box).emailAddress).name) ?? str(rec(rec(box).emailAddress).address);
const namesOf = (box: unknown) => [str(rec(rec(box).emailAddress).address), str(rec(rec(box).emailAddress).name)].filter((name) => name !== null);

/** The mails of a connected Outlook account. It reads by words, and a mail comes with its conversation. */
export function outlookPlaces(account: () => Account | null, whoseIs: WhoseIs): PlacesFor {
  const ask = askAccount(NAME, account);
  const keptOf = keptFor((): Known => ({ conversations: new Map() }));
  const known = () => {
    const now = account();
    if (!now) throw new PlaceUnread(`${NAME} is not connected any more.`, 0);
    return { now, kept: keptOf(now.generation) };
  };

  async function foldersOf(kept: Known, signal: AbortSignal): Promise<Folders> {
    const idOf = async (name: string) => str(rec(await ask(`mailFolders/${name}?$select=id`, signal)).id);
    const [sent, ...left] = await each(['sentitems', 'deleteditems', 'junkemail', 'drafts'], idOf);
    return kept.folders ??= { sent, left: new Set(left.filter((id) => id !== null)) };
  }

  async function conversationOf(id: string, signal: AbortSignal): Promise<Conversation> {
    const { now, kept } = known();
    const before = kept.conversations.get(id);
    if (before && Date.now() - before.readAt < FRESH_MS) return before;
    const folders = await foldersOf(kept, signal);
    const mails: Record<string, unknown>[] = [];
    const filter = encodeURIComponent(`conversationId eq '${id.replaceAll("'", "''")}'`);
    for (let skip = 0; skip < MOST_MAILS; skip += AT_ONCE) {
      const page = list(rec(await ask(`messages?$filter=${filter}&$top=${AT_ONCE}&$skip=${skip}&$select=${FIELDS}`, signal, { Prefer: 'outlook.body-content-type="text"' })).value);
      mails.push(...page.map(rec));
      if (page.length < AT_ONCE) break;
    }
    const read = mails.filter(({ isDraft, parentFolderId }) => isDraft !== true && !folders.left.has(String(parentFolderId)))
      .toSorted((a, b) => String(a.sentDateTime).localeCompare(String(b.sentDateTime)));
    const { talk, at } = talkOfMails(read.flatMap((mail): Mail[] => {
      const key = str(mail.id);
      // Anybody can write any sender. Only the folder of what the person sent says that they wrote it.
      const isOwn = folders.sent !== null && mail.parentFolderId === folders.sent;
      return key ? [{ id: `${id}\n${key}`, by: isOwn ? 'person' : 'other', who: isOwn ? null : nameOf(mail.from), at: str(mail.sentDateTime), ...partsOfMail(str(rec(mail.body).content) ?? '') }] : [];
    }), str(read[0]?.subject), str(read.at(-1)?.webLink));
    const own = new Set(now.own.addresses.map((address) => address.toLowerCase()));
    const people = read.flatMap(({ from, toRecipients, ccRecipients }) => [from, ...list(toRecipients), ...list(ccRecipients)].map(namesOf)).filter(([address]) => !own.has(address?.toLowerCase() ?? ''));
    const conversation = { readAt: Date.now(), talk, at, names: [...new Set([...people.flat(), talk.title ?? ''])] };
    kept.conversations.set(id, conversation);
    return conversation;
  }

  const places: PlacesFor = (card) => {
    const whose = whoseIs(card);
    const now = account();
    if (!whose || !now || !whose.serves(now.route)) return [];
    return [talkPlace({ id: 'outlook-zoho', name: NAME, holds: 'mails, each one is an entry and comes with its conversation' }, {
      async find(words, signal) {
        const { folders = await foldersOf(known().kept, signal) } = known().kept;
        const found = new Map<string, Found & { held: string[] }>();
        let more = false;
        // The newest come first, so an older one with all of the words is found by a search of its own.
        await each([...(words.length > 1 ? [words] : []), ...words.map((word) => [word])], async (some) => {
          const search = searched(some);
          if (!search) return;
          const page = rec(await ask(`messages?$search=${encodeURIComponent(`"${search}"`)}&$top=${AT_ONCE}&$select=id,conversationId,parentFolderId,sentDateTime,isDraft`, signal));
          more ||= Boolean(page['@odata.nextLink']);
          for (const mail of list(page.value).map(rec)) {
            if (mail.isDraft === true || folders.left.has(String(mail.parentFolderId)) || !str(mail.id) || !str(mail.conversationId)) continue;
            const key = `${str(mail.conversationId)}\n${str(mail.id)}`;
            const held = found.get(key)?.held ?? [];
            found.set(key, { key, at: str(mail.sentDateTime), held: [...new Set([...held, ...some])] });
          }
        });
        return { found: [...found.values()], more };
      },
      async read(keys, signal) {
        const { now: { route } } = known();
        if (!whose.serves(route)) return new Map();
        const ids = [...new Set(keys.map((key) => key.split('\n')[0]))];
        const read = new Map(await each(ids, async (id) => [id, await conversationOf(id, signal)] as const));
        return new Map(keys.flatMap((key) => {
          const { talk, names, at } = read.get(key.split('\n')[0])!;
          const index = at.get(key) ?? talk.lines.findIndex((line) => line.id === key);
          return index >= 0 && talk.lines[index] && whose.mayAppear(...names) ? [[key, { talk, at: index }] as const] : [];
        }));
      },
    }, 'whole')];
  };
  return Object.assign(places, { isConnected: () => account() !== null });
}
