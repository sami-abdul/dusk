import { list, rec, str } from '../../linked-accounts/ask.js';
import { PlaceUnread, type PlacesFor } from '../places.js';
import { holdsWord } from '../words.js';
import { askAccount, keptFor, ReadBack, type Account } from './account.js';
import { partsOfMail, talkOfMails, textOfHtml, type Mail } from './mail.js';
import { heldIn, LINES_AROUND, looseFrom, talkPlace, type Talk } from './talk.js';
import type { WhoseIs } from './whose.js';

const NAME = 'Missive';
/** Missive answers 900 questions in a quarter of an hour. A look takes less than half of them, and the Inbox has the rest. */
const PAUSE_MS = 2_500;
const PAGE = 50;
/** Missive sends at most so many messages at once. */
const MESSAGES = 10;
/** So many conversations are opened: those that a word names, and the newest others. */
const MOST_OPENED = 150;
/** So many of the newest messages of a conversation are read. */
const MOST_MESSAGES = 60;
/** After this, the list is asked for what came since. */
const FRESH_MS = 20 * 60_000;

interface Conversation {
  id: string; activeAt: number; title: string | null; people: string[]; url: string | null; hasMessages: boolean;
  mails: Map<string, Omit<Mail, 'own' | 'quotes'> & Partial<Pick<Mail, 'own' | 'quotes'>>>;
  /** Where the next older page begins, and null when all are here. Undefined before the first page. */
  until?: number | null;
}
interface Known {
  me?: string; all: Map<string, Conversation>;
  /** As in a conversation. `since`: the newest activity of the last round, up to which this one reads. */
  until: number | null; isListed: boolean; since: number; listedAt: number;
}

const secondsOf = (value: unknown) => (typeof value === 'number' ? value : 0);
const isoOf = (seconds: number) => (seconds ? new Date(seconds * 1000).toISOString() : null);
/** The next `until`, or null on the last page. Every message or conversation of that second comes again. */
const olderThan = (page: readonly unknown[], limit: number, field: string): number | null => {
  const times = page.map((one) => secondsOf(rec(one)[field]));
  return page.length < limit || new Set(times).size < 2 ? null : Math.min(...times);
};
/** The people first, since they say most about whose it is. */
const namesOf = ({ people, title }: Conversation) => [...people, ...(title ? [title] : [])];
const isRead = ({ until, mails }: Conversation) => until !== undefined && ((until === null || mails.size >= MOST_MESSAGES) && [...mails.values()].every(({ own }) => own !== undefined));

function talkOf({ mails, title, url, until }: Conversation): Talk {
  const read = [...mails.values()].filter((mail): mail is Mail => mail.own !== undefined).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const { talk } = talkOfMails(read, title, url);
  if (until === null) return talk;
  return { ...talk, lines: looseFrom(talk.lines, 0).map((line, index) => (index === LINES_AROUND ? { ...line, incomplete: 'older messages of this conversation' } : line)) };
}

/** The conversations of a connected Missive account. It cannot be searched, so Dusk reads it back, the likeliest first. */
export function missivePlaces(account: () => Account | null, whoseIs: WhoseIs, pauseMs = PAUSE_MS): PlacesFor {
  const ask = askAccount(NAME, account);
  const keptOf = keptFor(() => ({ back: new ReadBack(() => pauseMs), known: { all: new Map(), until: null, isListed: false, since: 0, listedAt: 0 } as Known }));
  const kept = () => {
    const now = account();
    if (!now) throw new PlaceUnread(`${NAME} is not connected any more.`, 0);
    return { ...keptOf(now.generation), now };
  };

  async function listMore(known: Known, signal: AbortSignal): Promise<void> {
    if (known.isListed) Object.assign(known, { isListed: false, until: null, since: Math.max(0, ...[...known.all.values()].map(({ activeAt }) => activeAt)) });
    const page = list(rec(await ask(`conversations?all=true&limit=${PAGE}${known.until === null ? '' : `&until=${known.until}`}`, signal)).conversations);
    for (const raw of page.map(rec)) {
      const id = str(raw.id);
      const activeAt = secondsOf(raw.last_activity_at);
      if (!id || known.all.get(id)?.activeAt === activeAt) continue;
      const own = list(raw.users).map(rec).find((user) => user.id === known.me);
      if (own?.trashed === true || own?.junked === true) {
        known.all.delete(id);
        continue;
      }
      const title = str(raw.subject) ?? str(raw.latest_message_subject);
      const people = [...list(raw.external_authors), ...list(raw.authors)].map(rec).flatMap(({ address, name }) => [str(address), str(name)]);
      known.all.set(id, {
        id, activeAt, title, url: str(raw.web_url), people: [...new Set(people.filter((name) => name !== null))],
        hasMessages: raw.messages_count !== 0, mails: new Map(),
      });
    }
    const until = olderThan(page, PAGE, 'last_activity_at');
    known.isListed = until === null || until <= known.since;
    known.until = until;
    if (known.isListed) known.listedAt = Date.now();
  }

  async function openMore(one: Conversation, { me, own }: { me: string | undefined; own: ReadonlySet<string> }, signal: AbortSignal): Promise<void> {
    const waiting = [...one.mails.values()].filter(({ own }) => own === undefined).slice(0, MESSAGES);
    if (waiting.length) {
      const body = rec(await ask(`messages/${waiting.map(({ id }) => encodeURIComponent(id.split('\n')[1])).join(',')}`, signal)).messages;
      const texts = new Map((Array.isArray(body) ? body : [body]).map(rec).map((mail) => [mail.id, str(mail.body)]));
      for (const mail of waiting) Object.assign(mail, partsOfMail(textOfHtml(texts.get(mail.id.split('\n')[1]) ?? '')));
      return;
    }
    const answer = await ask(`conversations/${encodeURIComponent(one.id)}/messages?limit=${MESSAGES}${one.until ? `&until=${one.until}` : ''}`, signal);
    const page = list(rec(answer).messages);
    let isNew = false;
    for (const raw of page.map(rec)) {
      const id = str(raw.id) && `${one.id}\n${str(raw.id)}`;
      if (!id || one.mails.has(id)) continue;
      isNew = true;
      const author = rec(raw.author);
      // Missive names the author of what was sent from it. Anybody can write any sender above a mail.
      const isOwn = Boolean(me) && author.id === me;
      const from = rec(raw.from_field);
      // A mail that nobody has answered names its other side only here.
      const others = [from, ...list(raw.to_fields).map(rec), ...list(raw.cc_fields).map(rec)].filter(({ address }) => !own.has(str(address)?.toLowerCase() ?? ''));
      one.people = [...new Set([...one.people, ...others.flatMap(({ address, name, username }) => [str(address), str(name), str(username)]).filter((name) => name !== null)])];
      one.mails.set(id, { id, by: isOwn ? 'person' : 'other', who: isOwn ? null : str(author.name) ?? str(from.name) ?? str(from.address) ?? str(from.username), at: isoOf(secondsOf(raw.delivered_at)) });
    }
    one.until = isNew ? olderThan(page, MESSAGES, 'delivered_at') : null;
  }

  /** What to read next for these words: the list first, and as soon as a conversation there is named by a word, that one. */
  const nextFor = (known: Known, words: readonly string[], isMine: (one: Conversation) => boolean) => (): ((signal: AbortSignal) => Promise<void>) | null => {
    if (known.me === undefined) return async (signal) => { known.me = str(list(rec(await ask('users', signal)).users).map(rec).find(({ me }) => me === true)?.id) ?? ''; };
    const all = [...known.all.values()].filter((one) => one.hasMessages && isMine(one)).sort((a, b) => b.activeAt - a.activeAt);
    const named = all.map((one) => ({ one, held: words.filter((word) => namesOf(one).some((name) => holdsWord(name, word))).length })).filter(({ held }) => held)
      .sort((a, b) => b.held - a.held).slice(0, MOST_OPENED).map(({ one }) => one);
    const open = (one: Conversation | undefined) => one && ((signal: AbortSignal) => openMore(one, { me: known.me, own: new Set(kept().now.own.addresses.map((address) => address.toLowerCase())) }, signal));
    const isStale = known.isListed && Date.now() - known.listedAt > FRESH_MS;
    return open(named.find((one) => !isRead(one))) ?? (!known.isListed || isStale ? (signal) => listMore(known, signal) : null) ??
      open([...named, ...all.filter((one) => !named.includes(one))].slice(0, MOST_OPENED).find((one) => !isRead(one))) ?? null;
  };

  const places: PlacesFor = (card) => {
    const whose = whoseIs(card);
    const now = account();
    if (!whose || !now || !whose.serves(now.route)) return [];
    const mine = (one: Conversation) => whose.serves(kept().now.route) && whose.mayAppear(...namesOf(one));
    return [talkPlace({ id: 'missive', name: NAME, holds: 'mails and other messages, each one is an entry and comes with its conversation' }, {
      async find(words, signal) {
        const { back, known } = kept();
        const again = await back.go(nextFor(known, words, mine), signal);
        const all = [...known.all.values()].filter(mine);
        return { found: all.filter(isRead).flatMap((one) => heldIn(talkOf(one), words)), more: all.some((one) => one.hasMessages && !isRead(one)), ...(again && { again }) };
      },
      async read(keys) {
        const { known } = kept();
        const talks = new Map([...new Set(keys.map((key) => key.split('\n')[0]))].flatMap((id) => {
          const one = known.all.get(id);
          return one && isRead(one) && mine(one) ? [[id, talkOf(one)] as const] : [];
        }));
        return new Map(keys.flatMap((key) => {
          const talk = talks.get(key.split('\n')[0]);
          const at = talk?.lines.findIndex(({ id }) => id === key) ?? -1;
          return talk && at >= 0 ? [[key, { talk, at }] as const] : [];
        }));
      },
    }, 'whole')];
  };
  return Object.assign(places, { isConnected: () => account() !== null });
}
