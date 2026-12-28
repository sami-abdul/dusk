import type { VaultAdapter } from '../../adapters/types.js';
import { looksLikeHtml, type NotedMessage, type NoteTalk } from '../../collectors/comms.js';
import type { PlacesFor, Writer } from '../places.js';
import { holdsWord } from '../words.js';
import { partsOfMail, talkOfMails, textOfHtml } from './mail.js';
import { heldIn, isHeldBack, OLDER, talkPlace, turns, type Brought, type Found, type Line, type Read, type Talk } from './talk.js';
import type { Whose, WhoseIs } from './whose.js';

/** Anybody can write any sender above a mail, so one counts as the person's only from the folder of what they sent. */
function writerIn({ channel, isSent }: NoteTalk, { isOperator, external }: NotedMessage): Writer {
  const isMail = channel === 'Email' || (channel === 'Missive' && external !== false);
  return isOperator && (!isMail || isSent) ? 'person' : 'other';
}

const MONTHS = 'January February March April May June July August September October November December'.split(' ');
/** The name of a call with its day. No note says at what hour one was, so the day stands in the name and nowhere as a time. */
function withDay(title: string, day: string | null): string {
  if (!day) return title;
  const [year, month, date] = day.split('-').map(Number);
  const name = `${MONTHS[month - 1]?.slice(0, 3)}[a-z]*\\.?`;
  const isThere = title.includes(day) || new RegExp(`(?<!\\d)(?:0?${date}\\.? ${name},? ${year}|${name} 0?${date},? ${year})(?!\\d)`, 'i').test(title);
  return isThere ? title : `${title}, ${day}`;
}

/** What the parser of Comms takes out of a mail: quotes, older mails in the same note, and the words that it does not have. */
const broughtBy = ({ whole = [] }: NotedMessage): Brought[] => whole.flatMap(({ subject, text, isOwn }): Brought[] => {
  if (text === null) return [{ subject, text: '', isCut: true }];
  const { own, quotes } = partsOfMail(looksLikeHtml(text) ? textOfHtml(text) : text);
  return [{ subject, text: own, isOwn }, ...quotes];
});

/** Notes that share their key or the ID of their thread, each such group as one. */
function conversationsIn(notes: readonly NoteTalk[]): NoteTalk[][] {
  const groups = new Map<string, NoteTalk[]>();
  for (const note of notes) {
    const names = [`key ${note.key}`, ...(note.thread ? [`thread ${note.thread}`] : [])];
    const all = [...new Set(names.flatMap((name) => (groups.has(name) ? [groups.get(name)!] : [])))].flat();
    all.push(note);
    for (const { key, thread } of all) for (const name of [`key ${key}`, ...(thread ? [`thread ${thread}`] : [])]) groups.set(name, all);
  }
  return [...new Set(groups.values())];
}

/** The parts of one conversation as one, the oldest message first. The file of a day can repeat the end of the one before. */
function talkOf(parts: readonly NoteTalk[], whose: Whose): Talk {
  const seen = new Map<string, Line>();
  const { channel, title, day } = parts[0];
  const isMail = channel === 'Email' || channel === 'Missive';
  const names = parts.flatMap((part) => part.names);
  const away = new Map<string, boolean>();
  /** Whether somebody of another client wrote it, in a chat that names none. Those who write mails count for all of the conversation. */
  const isAway = (sender: string) => {
    if (isMail || channel === 'Calls') return false;
    if (!away.has(sender)) away.set(sender, !whose.mayWrite(names, [sender]));
    return away.get(sender)!;
  };
  for (const part of parts.toSorted((a, b) => a.file.localeCompare(b.file))) {
    for (const message of part.messages) {
      const name = message.syntheticId ? JSON.stringify([message.sender, message.sentAt, message.text || (message.subject ?? part.title)]) : message.id;
      const by = writerIn(part, message);
      seen.set(name, {
        // One that was edited since keeps its place and its key.
        id: seen.get(name)?.id ?? `${part.file}\n${message.id}`, by, who: by === 'person' ? null : message.sender, at: message.sentAt, text: message.text, subject: message.subject ?? part.title,
        ...(message.whole && { brings: broughtBy(message) }), ...(by === 'other' && isAway(message.sender) && { isKept: true }),
        ...(part.channel === 'Calls' && { within: part.day, isSpoken: true }),
        ...(message.truncated && { incomplete: 'the rest of a long message', isCut: true }),
      });
    }
  }
  const all = [...seen.values()];
  if (isMail) return talkOfMails(all.map((one) => ({ ...one, ...partsOfMail(one.text) })), title, null).talk;
  return { title: channel === 'Calls' ? withDay(title, day) : title, url: null, lines: all.map(({ subject: _, ...line }) => line) };
}

/** The conversations in the notes on this computer that belong to the card. */
export function notePlaces(vault: Pick<VaultAdapter, 'talks' | 'isAvailable'>, whoseIs: WhoseIs): PlacesFor {
  const places: PlacesFor = (card) => {
    const whose = whoseIs(card);
    if (!whose || !vault.isAvailable()) return [];
    // It never stands under one client in Comms and under another one here.
    const mayShow = (parts: readonly NoteTalk[]) => vault.isAvailable() && parts.every(({ hints }) => whose.isFiled(hints)) &&
      whose.mayAppear(parts.flatMap(({ names }) => names), parts.flatMap(({ colleagues }) => colleagues));
    const conversations = async (isWanted: (part: NoteTalk) => boolean, signal: AbortSignal) => {
      const all: { parts: NoteTalk[]; talk: Talk }[] = [];
      const turn = turns();
      for (const parts of conversationsIn(await vault.talks(signal))) {
        await turn();
        if (parts.some(isWanted) && mayShow(parts)) all.push({ parts, talk: talkOf(parts, whose) });
      }
      return all;
    };
    return [talkPlace({ id: 'notes', name: 'Notes', holds: 'chats, mails and calls that were filed as notes, each message is an entry, and each call is one with its transcript. The day of a call stands in its title' }, {
      async find(words, signal) {
        const all = await conversations(({ title, messages }) => words.some((word) => holdsWord(title, word) || messages.some(({ text }) => holdsWord(text, word))), signal);
        const found: Found[] = [];
        const turn = turns();
        for (const { talk } of all) {
          found.push(...heldIn(talk, words));
          await turn();
        }
        return { found, more: false, ...(all.some(({ talk }) => isHeldBack(talk, words)) && { incomplete: OLDER }) };
      },
      async read(keys, signal) {
        const files = new Set(keys.map((key) => key.split('\n')[0]));
        const at = new Map((await conversations(({ file }) => files.has(file), signal)).flatMap(({ parts, talk }) => talk.lines.map(({ id }, index): [string, Read] => [id, { talk, at: index, mayShow: () => mayShow(parts) }])));
        return new Map(keys.flatMap((key) => (at.has(key) ? [[key, at.get(key)!] as const] : [])));
      },
    }, 'around')];
  };
  return Object.assign(places, { isConnected: () => vault.isAvailable() });
}
