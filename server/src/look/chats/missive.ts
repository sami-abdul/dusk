import { list, rec, str } from '../../linked-accounts/ask.js';
import type { PlacesFor } from '../places.js';
import { holdsWord } from '../words.js';
import { keptFor, listIn, ReadBack, type Account } from './account.js';
import { partsOfMail, talkOfMails, textOfHtml, UNREAD, type Mail } from './mail.js';
import { heldIn, isHeldBack, OLDER, talkPlace, type Read, type Talk } from './talk.js';
import { namesOfOthers, type Person, type WhoseIs } from './whose.js';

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
  id: string; activeAt: number; title: string | null; people: Person[]; url: string | null;
  /** How many messages Missive counts, where it says so. */
  count: number | null;
  /** `tries`: how often its text was asked for and did not come. `isPicture`: it names an attachment and no words. */
  mails: Map<string, Omit<Mail, 'own' | 'quotes'> & Partial<Pick<Mail, 'own' | 'quotes'>> & { tries?: number; hasPreview: boolean; isPicture: boolean }>;
  /** Where the next older page begins, and null after the last one. Undefined before the first page. */
  until?: number | null;
  /** Older messages exist that Missive does not give. */
  isCut?: boolean;
  /** Its messages never came, so it counts as not read. */
  isClosed?: boolean;
}
interface Known {
  me?: string; all: Map<string, Conversation>;
  /** As in a conversation. `since`: the newest activity of the last round, up to which this one reads. */
  until: number | null; isListed: boolean; since: number; listedAt: number;
}

const secondsOf = (value: unknown) => (typeof value === 'number' ? value : 0);
const isoOf = (seconds: number) => (seconds ? new Date(seconds * 1000).toISOString() : null);
/** The next `until`, or null on the last page, also where a full page of one second leads nowhere. Every message or conversation of that second comes again. */
const olderThan = (page: readonly unknown[], limit: number, field: string): number | null => {
  const times = page.map((one) => secondsOf(rec(one)[field]));
  return page.length < limit || new Set(times).size < 2 ? null : Math.min(...times);
};
/** What a word can name it by. */
const namesIn = ({ people, title }: Conversation) => [...people.flatMap(({ address, names }) => [address ?? '', ...names]), title ?? ''];
const personOf = ({ address, name, username }: Record<string, unknown>): Person => ({ address: str(address), names: [str(name), str(username)].filter((one) => one !== null) });
const isRead = ({ until, mails, isClosed }: Conversation) => !isClosed && until !== undefined && ((until === null || mails.size >= MOST_MESSAGES) && [...mails.values()].every(({ own }) => own !== undefined));

function talkOf({ mails, title, url, until, isCut }: Conversation): Talk {
  const read = [...mails.values()].filter((mail): mail is typeof mail & Mail => mail.own !== undefined).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const { talk } = talkOfMails(read, title, url);
  return until === null && !isCut ? talk : { ...talk, gaps: [{ after: -Infinity, upTo: Date.parse(read[0]?.at ?? '') || Infinity }] };
}

/** The conversations of a connected Missive account. It cannot be searched, so Dusk reads it back, the likeliest first. */
export function missivePlaces(account: () => Account | null, whoseIs: WhoseIs, pauseMs = PAUSE_MS): PlacesFor {
  const memory = keptFor(NAME, account, () => ({ back: new ReadBack(() => pauseMs), known: { all: new Map(), until: null, isListed: false, since: 0, listedAt: 0 } as Known }));
  const { ask } = memory;

  async function listMore(known: Known, signal: AbortSignal): Promise<void> {
    if (known.isListed) Object.assign(known, { isListed: false, until: null, since: Math.max(0, ...[...known.all.values()].map(({ activeAt }) => activeAt)) });
    const page = listIn(NAME, await ask(`conversations?all=true&limit=${PAGE}${known.until === null ? '' : `&until=${known.until}`}`, signal), 'conversations', 'id');
    for (const raw of page) {
      const id = String(raw.id);
      const activeAt = secondsOf(raw.last_activity_at);
      const own = list(raw.users).map(rec).find((user) => user.id === known.me);
      if (own?.trashed === true || own?.junked === true) {
        known.all.delete(id);
        continue;
      }
      if (known.all.get(id)?.activeAt === activeAt) continue;
      const title = str(raw.subject) ?? str(raw.latest_message_subject);
      known.all.set(id, {
        id, activeAt, title, url: str(raw.web_url), people: [...list(raw.external_authors), ...list(raw.authors)].map(rec).map(personOf),
        count: typeof raw.messages_count === 'number' ? raw.messages_count : null, mails: new Map(),
      });
    }
    const until = olderThan(page, PAGE, 'last_activity_at');
    known.isListed = until === null || until <= known.since;
    known.until = until;
    if (known.isListed) known.listedAt = Date.now();
  }

  async function openMore(one: Conversation, me: string | undefined, signal: AbortSignal): Promise<void> {
    const waiting = [...one.mails.values()].filter(({ own }) => own === undefined).slice(0, MESSAGES);
    if (waiting.length) {
      const answer = await ask(`messages/${waiting.map(({ id }) => encodeURIComponent(id.split('\n')[1])).join(',')}`, signal);
      const { messages } = rec(answer);
      // One alone comes without a list around it.
      const some = answer === undefined ? [] : Array.isArray(messages) || !str(rec(messages).id) ? listIn(NAME, answer, 'messages') : [rec(messages)];
      const texts = new Map(some.map(({ id, body }) => [id, body]));
      for (const mail of waiting) {
        const text = texts.get(mail.id.split('\n')[1]);
        if (text === null || text === '') Object.assign(mail, mail.isPicture || (text === '' && !mail.hasPreview) ? { own: '', quotes: [] } : UNREAD);
        else if (typeof text === 'string') Object.assign(mail, partsOfMail(textOfHtml(text)));
        else if ((mail.tries = (mail.tries ?? 0) + 1) > 1) Object.assign(mail, UNREAD);
      }
      return;
    }
    const answer = await ask(`conversations/${encodeURIComponent(one.id)}/messages?limit=${MESSAGES}${one.until ? `&until=${one.until}` : ''}`, signal);
    if (answer === undefined) {
      one.isClosed = true;
      return;
    }
    const page = listIn(NAME, answer, 'messages', 'id');
    if (!page.length && !one.mails.size && one.count) {
      one.isClosed = true;
      return;
    }
    let isNew = false;
    for (const raw of page) {
      const id = `${one.id}\n${str(raw.id)}`;
      if (one.mails.has(id)) continue;
      isNew = true;
      const author = rec(raw.author);
      // Missive names the author of what was sent from it. Anybody can write any sender above a mail.
      const isOwn = Boolean(me) && author.id === me;
      const from = rec(raw.from_field);
      // A mail that nobody has answered names its other side only here.
      const people = [from, ...[raw.to_fields, raw.cc_fields, raw.bcc_fields].flatMap(list).map(rec)].map(personOf);
      one.people = [...new Map([...one.people, ...people].map((person) => [JSON.stringify(person), person])).values()];
      const hasPreview = str(raw.preview) !== null;
      one.mails.set(id, { id, hasPreview, isPicture: !hasPreview && list(raw.attachments).length > 0, subject: str(raw.subject) ?? one.title, by: isOwn ? 'person' : 'other', who: isOwn ? null : str(author.name) ?? str(from.name) ?? str(from.address) ?? str(from.username), at: isoOf(secondsOf(raw.delivered_at)) });
    }
    one.until = isNew ? olderThan(page, MESSAGES, 'delivered_at') : null;
    // When fewer came than Missive counts, it is the oldest ones that are missing.
    one.isCut = one.until === null && (page.length >= MESSAGES || one.mails.size < (one.count ?? 0));
  }

  /** What to read next for these words: the list first, and as soon as a conversation there is named by a word, that one. */
  const nextFor = (known: Known, words: readonly string[], isMine: (one: Conversation) => boolean) => (): ((signal: AbortSignal) => Promise<void>) | null => {
    if (known.me === undefined) return async (signal) => { known.me = str(listIn(NAME, await ask('users', signal), 'users').find(({ me }) => me === true)?.id) ?? ''; };
    const all = [...known.all.values()].filter((one) => one.count !== 0 && !one.isClosed && isMine(one)).sort((a, b) => b.activeAt - a.activeAt);
    const named = all.map((one) => ({ one, held: words.filter((word) => namesIn(one).some((name) => holdsWord(name, word))).length })).filter(({ held }) => held)
      .sort((a, b) => b.held - a.held).slice(0, MOST_OPENED).map(({ one }) => one);
    const open = (one: Conversation | undefined) => one && ((signal: AbortSignal) => openMore(one, known.me, signal));
    const isStale = known.isListed && Date.now() - known.listedAt > FRESH_MS;
    return open(named.find((one) => !isRead(one))) ?? (!known.isListed || isStale ? (signal) => listMore(known, signal) : null) ??
      open([...named, ...all.filter((one) => !named.includes(one))].slice(0, MOST_OPENED).find((one) => !isRead(one))) ?? null;
  };

  const places: PlacesFor = (card, isAgreed = () => true) => {
    memory.askOnlyWhile(isAgreed);
    const whose = whoseIs(card);
    const now = memory.now();
    if (!whose || !now || !whose.serves(now.route)) return [];
    const mine = (one: Conversation) => {
      const { now: { route, own } } = memory.of();
      const { names, colleagues } = namesOfOthers(one.people, own.addresses);
      return whose.serves(route) && whose.mayAppear([...names, one.title, ...new Set([...one.mails.values()].map(({ subject }) => subject))], colleagues);
    };
    return [memory.only(whose, talkPlace({ id: 'missive', name: NAME, holds: 'mails and other messages, each one is an entry and comes with its conversation' }, {
      async find(words, signal) {
        const { kept: { back, known } } = memory.of();
        const again = await back.go(nextFor(known, words, mine), signal);
        const all = [...known.all.values()].filter(mine);
        const talks = all.filter(isRead).map(talkOf);
        const more = all.some((one) => one.count !== 0 && !isRead(one)) || talks.some((talk) => isHeldBack(talk, words));
        return { found: talks.flatMap((talk) => heldIn(talk, words)), more, ...(again ? { again } : more && { incomplete: OLDER }) };
      },
      async read(keys) {
        const { now: { generation }, kept: { known } } = memory.of();
        const talks = new Map([...new Set(keys.map((key) => key.split('\n')[0]))].flatMap((id) => {
          const one = known.all.get(id);
          return one && isRead(one) && mine(one) ? [[id, talkOf(one)] as const] : [];
        }));
        return new Map(keys.flatMap((key): [string, Read][] => {
          const [id] = key.split('\n');
          const talk = talks.get(id);
          const at = talk?.lines.findIndex((line) => line.id === key) ?? -1;
          const mayShow = () => memory.of().now.generation === generation && known.all.has(id) && mine(known.all.get(id)!);
          return talk && at >= 0 ? [[key, { talk, at, mayShow }]] : [];
        }));
      },
    }, 'whole'))];
  };
  return Object.assign(places, { isConnected: () => memory.now() !== null });
}
