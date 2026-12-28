import { setImmediate as nextTurn } from 'node:timers/promises';
import { list, rec, str } from '../../linked-accounts/ask.js';
import { PlaceUnread, type PlacesFor, type Writer } from '../places.js';
import { holdsWord } from '../words.js';
import { askAccount, keptFor, ReadBack, type Account } from './account.js';
import { heldIn, LINES_AROUND, looseFrom, OLDER, talkPlace, type Found, type Line, type Talk } from './talk.js';
import type { WhoseIs } from './whose.js';

const NAME = 'Slack';
/** Slack answers about fifty questions a minute. A look takes less than half of them, and the Inbox has the rest. */
const PAUSE_MS = 3_000;
/** An app that is on no list of Slack's may ask once a minute, for fifteen messages. Most of these turns stay with the Inbox. */
const NARROW_PAUSE_MS = 180_000;
const NARROW_PAGE = 15;
const PAGE = 500;
const MOST_MESSAGES = 100_000;
/** After this, the lists are read again, and a channel is asked for what came since. */
const FRESH_MS = 30 * 60_000;
const SHOWN = new Set(['thread_broadcast', 'me_message', 'file_share', 'bot_message']);
/** The name of a page that Slack no longer knows. Its list or channel begins anew then. */
const GONE = 'invalid_cursor';
/** Slack no longer lets the app into this one channel or thread. The others are still read. */
const NOT_HERE = new Set(['channel_not_found', 'not_in_channel', 'thread_not_found', 'user_not_found', 'user_not_visible', 'missing_scope', 'channel_is_limited_access', 'is_archived']);

interface Said { user: string | null; bot: string | null; thread: string; text: string; files: number }
interface Channel {
  id: string; name: string | null; user: string | null;
  /** By the time that names a message in Slack. */
  said: Map<string, Said>;
  /** Threads whose answers are still to be read, with the page that comes next and the newest answer that Slack named. */
  threads: Map<string, { cursor: string; latest: string }>;
  /** The newest answer that Slack named when a thread was read to its end. */
  answered: Map<string, string>;
  /** Where the next older page begins, and null when the first message is here. Undefined before the first page. */
  cursor?: string | null;
  /** The oldest message of this way back. */
  from: string;
  /** The newest message of the way back that goes on, and of the last one that came to its end. A later one ends where it meets that. */
  newest: string; upTo?: string;
  pages: number; readAt: number;
  /** As a conversation, for as long as nothing new was read. */
  talk?: { of: string; talk: Talk };
}
interface Known {
  me?: string; users: Map<string, string>; channels: Map<string, Channel>;
  /** The page of a list that comes next, and null when all of it is here. */
  lists: { users: string | null; channels: string | null }; isNarrow: boolean;
  /** When both lists were here, and the channels of the list that is being read. */
  listedAt: number; listed: Set<string>;
}

/** One line for each message, an answer below the message that it answers. `own`: the person. */
function talkOf(channel: Channel, known: Known, own: readonly string[]): Talk {
  const of = JSON.stringify([channel.said.size, channel.cursor === null, channel.from, [...channel.threads.keys()], known.users.size, own]);
  if (channel.talk?.of === of) return channel.talk.talk;
  const nameOf = (user: string | null) => (user && known.users.get(user)) || null;
  const said = [...channel.said].toSorted(([a, one], [b, other]) => Number(one.thread) - Number(other.thread) || Number(a) - Number(b));
  // A thread stands together, so an answer in the channel can be far from a question that was asked a moment before it.
  const inTime = said.map(([ts], index) => ({ ts: Number(ts), index })).sort((a, b) => a.ts - b.ts);
  const places = new Map(inTime.map(({ index }, place) => [index, place]));
  const before = (index: number) => {
    const place = places.get(index)!;
    const some = inTime.slice(Math.max(0, place - LINES_AROUND), place);
    const isUnread = [...channel.threads].some(([thread, { latest }]) => Number(thread) < inTime[place].ts && Number(latest) >= (some[0]?.ts ?? Infinity));
    return isUnread ? null : some.map((one) => lines[one.index].text);
  };
  const lines = said.map(([ts, { user, bot, text, files, thread }], index): Line => {
    const by: Writer = user && !bot && own.includes(user) ? 'person' : 'other';
    return {
      id: `${channel.id}\n${ts}`, by, who: by === 'person' ? null : bot ?? nameOf(user), at: new Date(Number(ts) * 1000).toISOString(),
      before: () => before(index), text: readable(text, nameOf) || (files ? '[File]' : ''), ...(files && { incomplete: files === 1 ? 'a file' : `${files} files` }),
      // An answer that was also sent to the channel is there before the thread that it stands in.
      ...(thread !== ts && (!channel.said.has(thread) || channel.threads.has(thread)) && { isLoose: true }),
    };
  });
  const title = channel.user ? nameOf(channel.user) ?? 'Direct message' : `#${channel.name ?? channel.id}`;
  // The oldest message of a page can be one that is not shown, such as a word that somebody joined.
  const from = said.findIndex(([, { thread }]) => Number(thread) >= Number(channel.from));
  const talk = { title, url: null, lines: channel.cursor === null || from < 0 ? lines : looseFrom(lines, from) };
  channel.talk = { of, talk };
  return talk;
}

/** Slack's marks as a person sees them: names in place of numbers, and a link with its address. */
function readable(text: string, nameOf: (user: string) => string | null): string {
  return text.replace(/<([^<>]+)>/g, (_, inside: string) => {
    const [target, label] = inside.split('|');
    if (target.startsWith('@')) return `@${label ?? nameOf(target.slice(1)) ?? 'somebody'}`;
    if (target.startsWith('#')) return `#${label || 'a channel'}`;
    if (target.startsWith('!')) return label ?? `@${target.slice(1).split('^')[0]}`;
    const address = target.replace(/^mailto:/, '');
    return label && !address.includes(label) ? `${label} (${address})` : address;
  }).replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').trim();
}

const nameIn = (user: Record<string, unknown>) => str(user.real_name) ?? str(rec(user.profile).real_name) ?? str(rec(user.profile).display_name) ?? str(user.name);
const wordsOf = (name: string) => name.toLowerCase().normalize('NFC').split(/\s+/).filter(Boolean);

/** The channels that Dusk was added to and its direct messages. They cannot be searched, so Dusk reads them back, the likeliest first. */
export function slackPlaces(account: () => Account | null, whoseIs: WhoseIs, limits: { usual: number; narrow: number; most?: number } = { usual: PAUSE_MS, narrow: NARROW_PAUSE_MS }): PlacesFor {
  const ask = askAccount(NAME, account);
  const memory = keptFor(NAME, account, () => {
    const known: Known = { users: new Map(), channels: new Map(), lists: { users: '', channels: '' }, isNarrow: false, listedAt: 0, listed: new Set() };
    return { known, back: new ReadBack(() => (known.isNarrow && isForMessages ? limits.narrow : limits.usual)) };
  });
  /** Whether the last question was for messages. Slack holds back only these from an app that is on no list. */
  let isForMessages = false;
  /** Null when this one channel or thread is closed to the app. */
  async function read(path: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    isForMessages = /^conversations\.(?:history|replies)/.test(path);
    const body = rec(await ask(path, signal));
    if (body.ok === true || body.error === GONE) return body;
    if ((isForMessages || path.startsWith('users.info')) && NOT_HERE.has(String(body.error))) return null;
    throw new PlaceUnread(`${NAME} could not be read.`);
  }
  const cursorOf = (body: Record<string, unknown>) => str(rec(body.response_metadata).next_cursor);
  const after = (cursor: string | null | undefined) => (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');

  function take(channel: Channel, messages: unknown[], isFromChannel: boolean): void {
    for (const raw of messages.map(rec)) {
      const ts = str(raw.ts);
      if (!ts || !/^\d+\.\d+$/.test(ts)) continue;
      const isRoot = raw.reply_count && (raw.thread_ts === undefined || raw.thread_ts === ts);
      const latest = str(raw.latest_reply) ?? String(raw.reply_count);
      if (isRoot && channel.answered.get(ts) !== latest && !channel.threads.has(ts)) channel.threads.set(ts, { cursor: '', latest });
      // One that was also sent to the channel can come after its thread was read, and then there is more in that.
      const thread = str(raw.thread_ts) ?? ts;
      if (isFromChannel && thread !== ts && !channel.said.has(ts) && !channel.threads.has(thread)) channel.threads.set(thread, { cursor: '', latest: ts });
      if (channel.said.has(ts) || (str(raw.subtype) && !SHOWN.has(String(raw.subtype)))) continue;
      const text = str(raw.text) ?? list(raw.attachments).map((one) => str(rec(one).text) ?? str(rec(one).fallback)).filter(Boolean).join('\n');
      channel.said.set(ts, {
        user: str(raw.user), bot: str(raw.bot_id) && (str(raw.username) ?? str(rec(raw.bot_profile).name) ?? 'an app'),
        thread, text, files: list(raw.files).length,
      });
    }
  }

  async function listMore(known: Known, what: 'users' | 'channels', signal: AbortSignal): Promise<void> {
    const body = await read(`${what === 'users' ? 'users.list?' : 'conversations.list?types=im,public_channel&'}limit=${PAGE}${after(known.lists[what])}`, signal) ?? {};
    if (body.error === GONE) {
      known.lists[what] = '';
      return;
    }
    for (const one of list(what === 'users' ? body.members : body.channels).map(rec)) {
      const id = str(one.id);
      if (!id) continue;
      if (what === 'users') known.users.set(id, nameIn(one) ?? '');
      else if (one.is_im !== true && one.is_member !== true) continue;
      else if (known.channels.has(id)) known.channels.get(id)!.name = str(one.name);
      else known.channels.set(id, { id, name: str(one.name), user: str(one.user), said: new Map(), threads: new Map(), answered: new Map(), from: '', newest: '', pages: 0, readAt: 0 });
    }
    if (what === 'channels') for (const one of list(body.channels).map(rec)) if (one.is_im === true || one.is_member === true) known.listed.add(String(one.id));
    known.lists[what] = cursorOf(body);
    if (known.lists.users !== null || known.lists.channels !== null) return;
    // A channel that is no longer in the list is one that the app was taken out of.
    for (const id of known.channels.keys()) if (!known.listed.has(id)) known.channels.delete(id);
    Object.assign(known, { listedAt: Date.now(), listed: new Set() });
  }

  async function readMore(channel: Channel, known: Known, signal: AbortSignal): Promise<void> {
    const body = await read(`conversations.history?channel=${channel.id}&limit=${PAGE}${after(channel.cursor)}`, signal);
    if (body?.error === GONE) {
      channel.cursor = undefined;
      return;
    }
    if (!channel.cursor) channel.readAt = Date.now();
    channel.pages += 1;
    if (!body) {
      known.channels.delete(channel.id);
      return;
    }
    const messages = list(body.messages);
    const times = messages.flatMap((one) => str(rec(one).ts) ?? []);
    const next = cursorOf(body);
    known.isNarrow ||= next !== null && messages.length <= NARROW_PAGE;
    if (!channel.cursor) channel.newest = times[0] ?? '';
    const { upTo } = channel;
    channel.cursor = upTo !== undefined && times.some((ts) => Number(ts) <= Number(upTo)) ? null : next;
    if (channel.cursor === null) channel.upTo = channel.newest || upTo || '';
    channel.from = times.at(-1) ?? channel.from;
    take(channel, messages, true);
  }

  async function readThread(channel: Channel, thread: string, signal: AbortSignal): Promise<void> {
    const { cursor, latest } = channel.threads.get(thread)!;
    const body = await read(`conversations.replies?channel=${channel.id}&ts=${thread}&limit=${PAGE}${after(cursor)}`, signal);
    if (body?.error === GONE) {
      channel.threads.set(thread, { cursor: '', latest });
      return;
    }
    const next = body && cursorOf(body);
    if (body) take(channel, list(body.messages).map((one) => ({ ...rec(one), reply_count: 0 })), false);
    if (next) channel.threads.set(thread, { cursor: next, latest });
    else {
      channel.threads.delete(thread);
      channel.answered.set(thread, latest);
    }
  }

  /** What to read next for these words. A page further back costs as much as the first page of a channel that is less likely. */
  const nextFor = (known: Known, words: readonly string[], isMine: (channel: Channel) => boolean) => (): ((signal: AbortSignal) => Promise<void>) | null => {
    if (known.me === undefined) return async (signal) => { known.me = str((await read('auth.test', signal))?.user_id) ?? ''; };
    if (known.listedAt && Date.now() - known.listedAt > FRESH_MS) Object.assign(known, { listedAt: 0, lists: { users: '', channels: '' } });
    for (const what of ['channels', 'users'] as const) if (known.lists[what] !== null) return (signal) => listMore(known, what, signal);
    // Somebody from another workspace is in no list, and without a name nobody can say whose the chat with them is.
    const unknown = [...known.channels.values()].find(({ user }) => user && !known.users.has(user))?.user;
    if (unknown) return async (signal) => { known.users.set(unknown, nameIn(rec((await read(`users.info?user=${unknown}`, signal))?.user)) ?? ''); };
    const channels = [...known.channels.values()].filter(isMine);
    if (channels.reduce((sum, { said }) => sum + said.size, 0) >= (limits.most ?? MOST_MESSAGES)) return null;
    let best: { cost: number; read: (signal: AbortSignal) => Promise<void> } | null = null;
    const offer = (cost: number, read: (signal: AbortSignal) => Promise<void>) => { if (!best || cost < best.cost) best = { cost, read }; };
    for (const channel of channels) {
      const name = channel.user ? known.users.get(channel.user) ?? '' : (channel.name ?? '').replace(/[-_]+/g, ' ');
      const cost = channel.pages + (words.some((word) => holdsWord(name, word)) ? 0 : channel.user ? 2 : 4);
      if (channel.cursor !== null || Date.now() - channel.readAt > FRESH_MS) offer(channel.cursor === null ? cost - channel.pages : cost, (signal) => readMore(channel, known, signal));
      for (const [thread] of channel.threads) {
        const text = channel.said.get(thread)?.text ?? '';
        offer(words.some((word) => holdsWord(text, word)) ? cost - channel.pages : cost + 2, (signal) => readThread(channel, thread, signal));
      }
    }
    return (best as { read: (signal: AbortSignal) => Promise<void> } | null)?.read ?? null;
  };

  const places: PlacesFor = (card) => {
    const whose = whoseIs(card);
    const now = memory.now();
    if (!whose || !now || !whose.serves(now.route)) return [];
    const mine = (known: Known, { name, user }: Channel) =>
      whose.serves(memory.of().now.route) && (user ? Boolean(known.users.get(user)) && whose.mayAppear(known.users.get(user)) : whose.mayAppear(name, name?.replace(/[-_]+/g, ' ')));
    /** Who the person is. Slack says it only to an app that signs in as them. Any other one knows them by their full name, when nobody else has it. */
    const ownOf = ({ me, users }: Known) => {
      const full = new Set(memory.of().now.own.names.map(wordsOf).filter(({ length }) => length > 1).map((words) => words.join(' ')));
      const alike = [...users].filter(([, name]) => full.has(wordsOf(name).join(' '))).map(([id]) => id);
      return [...(me ? [me] : []), ...(alike.length === 1 ? alike : [])];
    };
    return [talkPlace({ id: 'slack', name: NAME, holds: 'channels and direct messages, each message is an entry' }, {
      async find(words, signal) {
        const { kept: { back, known } } = memory.of();
        const again = await back.go(nextFor(known, words, (one) => mine(known, one)), signal);
        const own = ownOf(known);
        const all = [...known.channels.values()].filter((one) => mine(known, one));
        const found: Found[] = [];
        for (const one of all) {
          found.push(...heldIn(talkOf(one, known, own), words));
          // A large channel takes a moment, and everything else has its turn in between.
          await nextTurn();
        }
        const more = all.some(({ cursor, threads }) => cursor !== null || threads.size > 0);
        return { found, more, ...(again ? { again } : more && { incomplete: OLDER }) };
      },
      async read(keys) {
        const { kept: { known } } = memory.of();
        const own = ownOf(known);
        const talks = new Map([...new Set(keys.map((key) => key.split('\n')[0]))].flatMap((id) => {
          const one = known.channels.get(id);
          return one && mine(known, one) ? [[id, talkOf(one, known, own)] as const] : [];
        }));
        return new Map(keys.flatMap((key) => {
          const talk = talks.get(key.split('\n')[0]);
          const at = talk?.lines.findIndex(({ id }) => id === key) ?? -1;
          return talk && at >= 0 ? [[key, { talk, at }] as const] : [];
        }));
      },
    }, 'around')];
  };
  return Object.assign(places, { isConnected: () => memory.now() !== null });
}
