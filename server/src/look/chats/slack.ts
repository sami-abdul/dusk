import { setImmediate as nextTurn } from 'node:timers/promises';
import { list, rec, str } from '../../linked-accounts/ask.js';
import { PlaceUnread, type PlacesFor, type Writer } from '../places.js';
import { holdsWord } from '../words.js';
import { keptFor, listIn, ReadBack, type Account } from './account.js';
import { heldIn, OLDER, talkPlace, type Found, type Gap, type Line, type Read, type Talk } from './talk.js';
import type { Whose, WhoseIs } from './whose.js';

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

/** `isRoot`: it stands in the channel itself, as an answer does that was also sent there. `isGone`: it was deleted since. */
interface Said { user: string | null; bot: string | null; thread: string; text: string; files: number; isRoot: boolean; isGone?: boolean }
/** The page that comes next, and the newest answer that Slack named, or how many there are. Empty while nobody knows. */
interface Thread {
  cursor: string; latest: string; newest?: string;
  /** How many answers Slack counts, and those that it brought. */
  count?: number; got?: Set<string>;
}
interface Channel {
  id: string; name: string | null; user: string | null;
  /** By the time that names a message in Slack. */
  said: Map<string, Said>;
  /** Threads whose answers are still to be read, and those that Slack refuses or brings only in part. These stay not read, and nobody asks for them again. */
  threads: Map<string, Thread>; refused: Map<string, Thread>;
  /** The newest answer that Slack named when a thread was read to its end. */
  answered: Map<string, string>;
  /** Where the next older page begins, and null when the first message is here. Undefined before the first page. */
  cursor?: string | null;
  /** Slack said that there is more, and not where. */
  isShort?: boolean;
  /** The oldest message of this way back. */
  from: string;
  /** The newest message of the way back that goes on, and of the last one that came to its end. A later one ends where it meets that. */
  newest: string; upTo?: string;
  pages: number; readAt: number;
  /** Who wrote in it: the number of a person, or the name of an app. */
  writers: Set<string>;
  /** Counts what was read of it or changed. */
  version: number;
  /** As a conversation, for as long as nothing new was read. */
  talk?: { of: string; talk: Talk };
}
interface Known {
  me?: string;
  /** All names of each person, the one that is shown first. */
  users: Map<string, readonly string[]>; channels: Map<string, Channel>;
  /** The page of a list that comes next, and null when all of it is here. */
  lists: { users: string | null; channels: string | null }; isNarrow: boolean;
  /** When both lists were here, and the channels of the list that is being read. */
  listedAt: number; listed: Set<string>;
  /** Counts what the lists brought. */
  version: number;
}
/** In milliseconds, with the millionths of a second that Slack counts. */
const momentOf = (ts: string) => Number(ts) * 1000;
/** Less than the time between any two messages. */
const MOMENT = 0.0005;
const isTime = (ts: string) => /^\d+\.\d+$/.test(ts);

const namesOf = ({ name, user }: Channel, { users }: Known): readonly string[] => (user ? users.get(user) ?? [] : name ? [name, name.replace(/[-_]+/g, ' ')] : []);

/** One line for each message, an answer below the message that it answers. `own`: the person. */
function talkOf(channel: Channel, known: Known, own: readonly string[], whose: Whose): Talk {
  const names = namesOf(channel, known);
  const away = new Set([...channel.writers].filter((writer) => !own.includes(writer) && !whose.mayWrite(names, known.users.get(writer) ?? [writer])));
  const of = JSON.stringify([channel.version, known.version, own, [...away]]);
  if (channel.talk?.of === of) return channel.talk.talk;
  const nameOf = (user: string | null) => (user && known.users.get(user)?.[0]) || null;
  const said = [...channel.said].toSorted(([a, one], [b, other]) => Number(one.thread) - Number(other.thread) || Number(a) - Number(b));
  const lines = said.map(([ts, { user, bot, text, files, thread, isRoot, isGone }]): Line => {
    const by: Writer = user && !bot && own.includes(user) ? 'person' : 'other';
    return {
      id: `${channel.id}\n${ts}`, by, who: by === 'person' ? null : bot ?? nameOf(user), at: new Date(momentOf(ts)).toISOString(), moment: momentOf(ts),
      ...((isGone || away.has(bot ?? user ?? '')) && { isKept: true }),
      text: readable(text, nameOf) || (files ? '[File]' : ''), ...(files && { incomplete: files === 1 ? 'a file' : `${files} files` }), strands: [...(isRoot ? [channel.id] : []), thread],
    };
  });
  const title = channel.user ? nameOf(channel.user) ?? 'Direct message' : `#${channel.name ?? channel.id}`;
  // Newer than the last way back that came to its end, and older than what this one brought.
  const older: Gap = { after: channel.upTo ? momentOf(channel.upTo) : -Infinity, upTo: momentOf(channel.from) - MOMENT };
  const gaps = [
    ...(channel.cursor === null && !channel.isShort ? [] : [older, { ...older, strand: channel.id }]),
    ...[...channel.threads, ...channel.refused].map(([thread, { latest }]): Gap => ({ after: momentOf(thread), upTo: isTime(latest) ? momentOf(latest) : Infinity, strand: thread })),
  ];
  const talk = { title, url: null, lines, gaps };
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

/** All names of a person, the one that they are known by first. */
function namesIn(user: Record<string, unknown>): string[] {
  const profile = rec(user.profile);
  return [...new Set([user.real_name, profile.real_name, profile.display_name, user.name, profile.real_name_normalized, profile.display_name_normalized].flatMap((name) => str(name) ?? []))];
}
const wordsOf = (name: string) => name.toLowerCase().normalize('NFC').split(/\s+/).filter(Boolean);

/** The channels that Dusk was added to and its direct messages. They cannot be searched, so Dusk reads them back, the likeliest first. */
export function slackPlaces(account: () => Account | null, whoseIs: WhoseIs, limits: { usual: number; narrow: number; most?: number } = { usual: PAUSE_MS, narrow: NARROW_PAUSE_MS }): PlacesFor {
  const memory = keptFor(NAME, account, () => {
    const known: Known = { users: new Map(), channels: new Map(), lists: { users: '', channels: '' }, isNarrow: false, listedAt: 0, listed: new Set(), version: 0 };
    return { known, back: new ReadBack(() => (known.isNarrow && isForMessages ? limits.narrow : limits.usual)) };
  });
  /** Whether the last question was for messages. Slack holds back only these from an app that is on no list. */
  let isForMessages = false;
  /** Null when this one channel or thread is closed to the app. */
  async function read(path: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    isForMessages = /^conversations\.(?:history|replies)/.test(path);
    const body = rec(await memory.ask(path, signal));
    if (body.ok === true || body.error === GONE) return body;
    if ((isForMessages || path.startsWith('users.info')) && NOT_HERE.has(String(body.error))) return null;
    throw new PlaceUnread(`${NAME} could not be read.`);
  }
  const cursorOf = (body: Record<string, unknown>) => str(rec(body.response_metadata).next_cursor);
  const after = (cursor: string | null | undefined) => (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');

  function take(channel: Channel, messages: Record<string, unknown>[], isFromChannel: boolean): void {
    channel.version += 1;
    for (const raw of messages) {
      const ts = str(raw.ts)!;
      const thread = str(raw.thread_ts) ?? ts;
      const before = channel.said.get(ts);
      if (isFromChannel) {
        const latest = str(raw.latest_reply) ?? String(raw.reply_count);
        const known = channel.threads.get(thread) ?? channel.refused.get(thread);
        if (raw.reply_count && thread === ts) {
          const count = Number(raw.reply_count);
          if (known) Object.assign(known, { latest, count });
          else if (channel.answered.get(ts) !== latest) channel.threads.set(ts, { cursor: '', latest, count });
        } else if (thread !== ts && !before) {
          // One that was also sent to the channel can come after its thread was read, and then there is more in that.
          if (known) known.latest = '';
          else channel.threads.set(thread, { cursor: '', latest: '' });
        }
      }
      if (str(raw.subtype) && !SHOWN.has(String(raw.subtype))) {
        if (before) before.isGone = true;
        continue;
      }
      const text = str(raw.text) ?? list(raw.attachments).map((one) => str(rec(one).text) ?? str(rec(one).fallback)).filter(Boolean).join('\n');
      const user = str(raw.user);
      const bot = str(raw.bot_id) && (str(raw.username) ?? str(rec(raw.bot_profile).name) ?? 'an app');
      if (bot ?? user) channel.writers.add((bot ?? user)!);
      // One that was changed since counts as it is now.
      channel.said.set(ts, {
        user, bot, thread, text, files: list(raw.files).length, isRoot: isFromChannel || thread === ts || before?.isRoot === true,
      });
    }
  }
  /** The messages of a page. One without its time could stand anywhere, so the page is no answer then. */
  function messagesIn(body: Record<string, unknown>): Record<string, unknown>[] {
    const messages = listIn(NAME, body, 'messages');
    if (!messages.every(({ ts }) => typeof ts === 'string' && isTime(ts))) throw new PlaceUnread(`${NAME} could not be read.`);
    return messages;
  }

  async function listMore(known: Known, what: 'users' | 'channels', signal: AbortSignal): Promise<void> {
    const body = await read(`${what === 'users' ? 'users.list?' : 'conversations.list?types=im,public_channel&'}limit=${PAGE}${after(known.lists[what])}`, signal) ?? {};
    if (body.error === GONE) {
      known.lists[what] = '';
      return;
    }
    const all = listIn(NAME, body, what === 'users' ? 'members' : 'channels', 'id');
    known.version += 1;
    for (const one of all) {
      const id = String(one.id);
      if (what === 'users') known.users.set(id, namesIn(one));
      else if (one.is_im !== true && one.is_member !== true) continue;
      else if (known.channels.has(id)) known.channels.get(id)!.name = str(one.name);
      else known.channels.set(id, { id, name: str(one.name), user: str(one.user), said: new Map(), threads: new Map(), refused: new Map(), answered: new Map(), writers: new Set(), from: '', newest: '', pages: 0, readAt: 0, version: 0 });
    }
    if (what === 'channels') for (const one of all) if (one.is_im === true || one.is_member === true) known.listed.add(String(one.id));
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
    if (!body) {
      known.channels.delete(channel.id);
      return;
    }
    const messages = messagesIn(body);
    if (!channel.cursor) channel.readAt = Date.now();
    channel.pages += 1;
    // The newest first, whatever the order of the page is.
    const times = messages.map(({ ts }) => String(ts)).sort((a, b) => Number(b) - Number(a));
    const next = cursorOf(body);
    known.isNarrow ||= next !== null && messages.length <= NARROW_PAGE;
    if (!channel.cursor) channel.newest = times[0] ?? '';
    const { upTo } = channel;
    const meets = upTo !== undefined && times.some((ts) => Number(ts) <= Number(upTo));
    channel.cursor = meets ? null : next;
    channel.isShort = !meets && next === null && body.has_more === true;
    if (channel.cursor === null && !channel.isShort) channel.upTo = channel.newest || upTo || '';
    channel.from = times.at(-1) ?? channel.from;
    take(channel, messages, true);
  }

  async function readThread(channel: Channel, thread: string, signal: AbortSignal): Promise<void> {
    const one = channel.threads.get(thread)!;
    const { cursor } = one;
    const body = await read(`conversations.replies?channel=${channel.id}&ts=${thread}&limit=${PAGE}${after(cursor)}`, signal);
    if (body?.error === GONE) {
      one.cursor = '';
      return;
    }
    if (!body) {
      channel.version += 1;
      channel.threads.delete(thread);
      channel.refused.set(thread, one);
      return;
    }
    const messages = messagesIn(body);
    take(channel, messages, false);
    one.newest = [one.newest ?? '', ...messages.map(({ ts }) => String(ts))].reduce((a, b) => (Number(b) > Number(a) ? b : a));
    const root = messages.find(({ ts }) => ts === thread);
    if (typeof root?.reply_count === 'number') one.count = root.reply_count;
    one.got ??= new Set();
    for (const { ts } of messages) if (ts !== thread) one.got.add(String(ts));
    const next = cursorOf(body);
    if (next) {
      one.cursor = next;
      return;
    }
    channel.threads.delete(thread);
    if (body.has_more === true || one.got.size < (one.count ?? 0)) channel.refused.set(thread, { ...one, latest: '' });
    else {
      channel.answered.set(thread, one.latest || one.newest);
    }
  }

  /** What to read next for these words. A page further back costs as much as the first page of a channel that is less likely. */
  const nextFor = (known: Known, words: readonly string[], isMine: (channel: Channel) => boolean) => (): ((signal: AbortSignal) => Promise<void>) | null => {
    if (known.me === undefined) return async (signal) => { known.me = str((await read('auth.test', signal))?.user_id) ?? ''; };
    if (known.listedAt && Date.now() - known.listedAt > FRESH_MS) Object.assign(known, { listedAt: 0, lists: { users: '', channels: '' } });
    for (const what of ['channels', 'users'] as const) if (known.lists[what] !== null) return (signal) => listMore(known, what, signal);
    // Somebody from another workspace is in no list, and without a name nobody can say whose the chat with them is.
    const unknown = [...known.channels.values()].find(({ user }) => user && !known.users.has(user))?.user;
    if (unknown) return async (signal) => { known.version += 1; known.users.set(unknown, namesIn(rec((await read(`users.info?user=${unknown}`, signal))?.user))); };
    const channels = [...known.channels.values()].filter(isMine);
    if (channels.reduce((sum, { said }) => sum + said.size, 0) >= (limits.most ?? MOST_MESSAGES)) return null;
    let best: { cost: number; read: (signal: AbortSignal) => Promise<void> } | null = null;
    const offer = (cost: number, read: (signal: AbortSignal) => Promise<void>) => { if (!best || cost < best.cost) best = { cost, read }; };
    for (const channel of channels) {
      const name = channel.user ? namesOf(channel, known).join(' ') : (channel.name ?? '').replace(/[-_]+/g, ' ');
      const cost = channel.pages + (words.some((word) => holdsWord(name, word)) ? 0 : channel.user ? 2 : 4);
      if (channel.cursor !== null || Date.now() - channel.readAt > FRESH_MS) offer(channel.cursor === null ? cost - channel.pages : cost, (signal) => readMore(channel, known, signal));
      for (const [thread] of channel.threads) {
        const text = channel.said.get(thread)?.text ?? '';
        offer(words.some((word) => holdsWord(text, word)) ? cost - channel.pages : cost + 2, (signal) => readThread(channel, thread, signal));
      }
    }
    return (best as { read: (signal: AbortSignal) => Promise<void> } | null)?.read ?? null;
  };

  const places: PlacesFor = (card, isAgreed = () => true) => {
    memory.askOnlyWhile(isAgreed);
    const whose = whoseIs(card);
    const now = memory.now();
    if (!whose || !now || !whose.serves(now.route)) return [];
    const mine = (known: Known, channel: Channel) => {
      const names = namesOf(channel, known);
      return whose.serves(memory.of().now.route) && (!channel.user || names.length > 0) && whose.mayAppear(names);
    };
    /** Who the person is. Slack says it only to an app that signs in as them. Any other one knows them by their full name, when nobody else has it. */
    const ownOf = ({ me, users }: Known) => {
      const full = new Set(memory.of().now.own.names.map(wordsOf).filter(({ length }) => length > 1).map((words) => words.join(' ')));
      const alike = [...users].filter(([, [name = '']]) => full.has(wordsOf(name).join(' '))).map(([id]) => id);
      return [...(me ? [me] : []), ...(alike.length === 1 ? alike : [])];
    };
    return [memory.only(whose, talkPlace({ id: 'slack', name: NAME, holds: 'channels and direct messages, each message is an entry' }, {
      async find(words, signal) {
        const { kept: { back, known } } = memory.of();
        const again = await back.go(nextFor(known, words, (one) => mine(known, one)), signal);
        const own = ownOf(known);
        const all = [...known.channels.values()].filter((one) => mine(known, one));
        const found: Found[] = [];
        for (const one of all) {
          found.push(...heldIn(talkOf(one, known, own, whose), words));
          // A large channel takes a moment, and everything else has its turn in between.
          await nextTurn();
        }
        const more = all.some(({ cursor, isShort, threads, refused }) => cursor !== null || isShort || threads.size + refused.size > 0);
        return { found, more, ...(again ? { again } : more && { incomplete: OLDER }) };
      },
      async read(keys) {
        const { now: { generation }, kept: { known } } = memory.of();
        const own = ownOf(known);
        const talks = new Map([...new Set(keys.map((key) => key.split('\n')[0]))].flatMap((id) => {
          const one = known.channels.get(id);
          return one && mine(known, one) ? [[id, talkOf(one, known, own, whose)] as const] : [];
        }));
        return new Map(keys.flatMap((key): [string, Read][] => {
          const [id] = key.split('\n');
          const talk = talks.get(id);
          const at = talk?.lines.findIndex((line) => line.id === key) ?? -1;
          const mayShow = () => memory.of().now.generation === generation && known.channels.has(id) && mine(known, known.channels.get(id)!);
          return talk && at >= 0 ? [[key, { talk, at, mayShow }]] : [];
        }));
      },
    }, 'around'))];
  };
  return Object.assign(places, { isConnected: () => memory.now() !== null });
}
