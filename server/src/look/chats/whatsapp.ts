import { WHATSAPP_MEDIA_LABELS, type WhatsAppChat } from '@dusk/shared/whatsapp';
import type { WhatsAppMessageKey, WhatsAppRead } from '../../adapters/whatsapp-mac.js';
import type { WhatsAppIntake } from '../../whatsapp/intake.js';
import { PlaceUnread, type PlacesFor } from '../places.js';
import { ANYWHERE, LINES_AROUND, LINES_BEFORE, talkPlace, type Line, type Read } from './talk.js';
import type { WhoseIs } from './whose.js';

/** WhatsApp holds its file for a moment, or macOS waits for the person's answer. */
const SOON_MS = 60_000;
/** Of a chat whose name holds a word so many of its newest messages count too. */
const PER_CHAT = 20;
/** Some more than are shown, since the last ones can share their second with one that is not read. */
const LINES_BEHIND = LINES_AROUND + 5;
const VOICE_NOTE = WHATSAPP_MEDIA_LABELS[3];

function valueOf<T>(read: WhatsAppRead<T>): T {
  if (read.ok) return read.value;
  // The person has to do something about the others, so there is no use in waiting long.
  throw new PlaceUnread('The chats of WhatsApp could not be read.', read.reason === 'busy' || read.reason === 'asking' ? SOON_MS : 5_000);
}

const keyOf = ({ place, chatId }: WhatsAppMessageKey): string => `${place}:${chatId}`;
const ofKey = (key: string): WhatsAppMessageKey => ({ place: key.slice(0, key.indexOf(':')), chatId: key.slice(key.indexOf(':') + 1) });

/** The chats of WhatsApp on this Mac that the person chose. */
export function whatsappPlaces(intake: Pick<WhatsAppIntake, 'isChosen' | 'find' | 'around'>, whoseIs: WhoseIs): PlacesFor {
  const places: PlacesFor = (card, isAgreed = () => true) => {
    const whose = whoseIs(card);
    if (!whose || !intake.isChosen()) return [];
    const mayRead = ({ name, alias }: WhatsAppChat) => isAgreed() && whose.mayAppear([name, alias]);
    return [talkPlace({ id: 'whatsapp', name: 'WhatsApp', holds: 'chats with people and groups, each message is an entry' }, {
      async find(words, signal) {
        const found = valueOf(await intake.find(words, mayRead, PER_CHAT, signal));
        return { found: found.map(({ sentAt, held, ...key }) => ({ key: keyOf(key), at: sentAt, held })), more: false };
      },
      async read(keys, signal) {
        const read = valueOf(await intake.around(keys.map(ofKey), mayRead, LINES_BEFORE, LINES_BEHIND, signal));
        const timeOf = (sentAt: string | null | undefined, unknown: number) => Date.parse(sentAt ?? '') || unknown;
        return new Map(read.map(({ key, chat, messages, at, places, undated }): [string, Read] => [keyOf(key), {
          at, mayShow: () => intake.isChosen(chat.id) && mayRead(chat), talk: {
            title: chat.kind === 'group' ? `${chat.name} (group)` : chat.name, url: null,
            gaps: [
              ...(at >= LINES_BEFORE ? [{ after: -Infinity, upTo: timeOf(messages[0].sentAt, Infinity) }] : []),
              // One of the same second as the last one can be missing too.
              // Nobody can say what came before one without a time.
              ...(undated.length >= LINES_BEFORE || messages[at].sentAt === null ? [ANYWHERE] : []),
              ...(messages.length > at + LINES_BEHIND ? [{ after: timeOf(messages.at(-1)!.sentAt, -Infinity) - 1, upTo: Infinity }] : []),
            ],
            lines: [...messages.map(({ fromMe, sender, text, sentAt }, index): Line => ({
              id: keyOf({ place: places[index], chatId: chat.id }), by: fromMe ? 'person' : 'other', who: fromMe ? null : sender, at: sentAt, text, ...(text === VOICE_NOTE && { incomplete: 'a voice note' }),
              ...(!fromMe && !whose.mayWrite([chat.name, chat.alias], [sender]) && { isKept: true }),
            })), ...undated.map((text, index): Line => ({ id: `${chat.id}/undated-${index}`, by: 'other', who: null, at: null, text, isKept: true }))],
          },
        }]));
      },
    }, 'around')];
  };
  return Object.assign(places, { isConnected: () => intake.isChosen() });
}
