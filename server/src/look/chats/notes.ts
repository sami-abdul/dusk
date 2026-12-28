import type { VaultAdapter } from '../../adapters/types.js';
import type { NoteTalk } from '../../collectors/comms.js';
import type { CommsMessage } from '../../types.js';
import type { PlacesFor, Writer } from '../places.js';
import { holdsWord } from '../words.js';
import { partsOfMail, talkOfMails } from './mail.js';
import { heldIn, talkPlace, type Line, type Talk } from './talk.js';
import type { WhoseIs } from './whose.js';

/** Anybody can write any sender above a mail, so one counts as the person's only from the folder of what they sent. */
function writerIn({ channel, isSent }: NoteTalk, { isOperator, external }: CommsMessage): Writer {
  const isMail = channel === 'Email' || (channel === 'Missive' && external !== false);
  return isOperator && (!isMail || isSent) ? 'person' : 'other';
}

/** The parts of one conversation as one, the oldest message first. The file of a day can repeat the end of the one before. */
function talkOf(parts: readonly NoteTalk[]): Talk {
  const seen = new Set<string>();
  const all = parts.toSorted((a, b) => a.file.localeCompare(b.file)).flatMap((part) => part.messages.flatMap((message) => {
    const name = JSON.stringify([message.sender, message.sentAt, message.text]);
    if (seen.has(name)) return [];
    seen.add(name);
    const by = writerIn(part, message);
    return [{ id: `${part.file}\n${message.id}`, by, who: by === 'person' ? null : message.sender, at: message.sentAt, text: message.text, isCut: message.truncated }];
  }));
  const { channel, title } = parts[0];
  if (channel === 'Email' || channel === 'Missive') return talkOfMails(all.map((one) => ({ ...one, ...partsOfMail(one.text) })), title, null).talk;
  return { title, url: null, lines: all.map(({ isCut, ...line }): Line => ({ ...line, ...(isCut && { incomplete: 'the rest of a long message' }) })) };
}

/** The conversations in the notes on this computer that belong to the card. */
export function notePlaces(vault: Pick<VaultAdapter, 'talks' | 'isAvailable'>, whoseIs: WhoseIs): PlacesFor {
  const places: PlacesFor = (card) => {
    const whose = whoseIs(card);
    if (!whose || !vault.isAvailable()) return [];
    const conversations = async (isWanted: (part: NoteTalk) => boolean, signal: AbortSignal): Promise<Talk[]> => {
      const all = Map.groupBy((await vault.talks(signal)).filter(({ names }) => whose.mayAppear(...names)), ({ key }) => key);
      return [...all.values()].filter((parts) => parts.some(isWanted)).map(talkOf);
    };
    return [talkPlace({ id: 'notes', name: 'Notes', holds: 'chats, mails and calls that were filed as notes, each message is an entry' }, {
      async find(words, signal) {
        const all = await conversations(({ title, messages }) => words.some((word) => holdsWord(title, word) || messages.some(({ text }) => holdsWord(text, word))), signal);
        return { found: all.flatMap((talk) => heldIn(talk, words)), more: false };
      },
      async read(keys, signal) {
        const files = new Set(keys.map((key) => key.split('\n')[0]));
        const at = new Map((await conversations(({ file }) => files.has(file), signal)).flatMap((talk) => talk.lines.map(({ id }, index) => [id, { talk, at: index }] as const)));
        return new Map(keys.flatMap((key) => (at.has(key) ? [[key, at.get(key)!] as const] : [])));
      },
    }, 'around')];
  };
  return Object.assign(places, { isConnected: () => vault.isAvailable() });
}
