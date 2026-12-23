import { whatsappPhoneFromChatId, type WhatsAppChat, type WhatsAppSelection } from '@dusk/shared/whatsapp';

/** The rules of the chat list. A chat Dusk no longer finds in WhatsApp stays chosen until it is cleared. */

export const NO_PICKS: WhatsAppSelection = { allChats: false, chatIds: [] };

export function samePicks(a: WhatsAppSelection, b: WhatsAppSelection): boolean {
  if (a.allChats || b.allChats) return a.allChats === b.allChats;
  const left = new Set(a.chatIds);
  return left.size === new Set(b.chatIds).size && b.chatIds.every((id) => left.has(id));
}

/** Taking one chat out of "all chats" leaves the others chosen, and new chats no longer join by themselves. */
export function togglePick(picks: WhatsAppSelection, id: string, chats: readonly WhatsAppChat[]): WhatsAppSelection {
  if (picks.allChats) return { allChats: false, chatIds: chats.map((chat) => chat.id).filter((other) => other !== id) };
  const chatIds = picks.chatIds.filter((other) => other !== id);
  return { allChats: false, chatIds: chatIds.length === picks.chatIds.length ? [...chatIds, id] : chatIds };
}

/** Adds what a search found to the chats already chosen. */
export function addPicks(picks: WhatsAppSelection, found: readonly WhatsAppChat[]): WhatsAppSelection {
  if (picks.allChats) return picks;
  return { allChats: false, chatIds: [...new Set([...picks.chatIds, ...found.map((chat) => chat.id)])] };
}

const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** The digits of the number. A chat known by a linked ID has none in its ID, but can be shown by its number. */
const phoneOf = ({ id, name }: WhatsAppChat) =>
  whatsappPhoneFromChatId(id) ?? (/^\+?[\d\s().\u2010-\u2015-]+$/.test(name) ? name.replace(/\D/g, '') : '');

/** What a search looks through: the name, the name they gave themselves, and the digits of the number. */
export function searchTexts(chats: readonly WhatsAppChat[]): { chat: WhatsAppChat; text: string; phone: string }[] {
  return chats.map((chat) => ({ chat, text: plain(`${chat.name} ${chat.alias ?? ''}`), phone: phoneOf(chat) }));
}

/** A number may be typed with spaces, a plus, or the zero in front that is used at home. */
export function searchChats(texts: ReturnType<typeof searchTexts>, query: string): WhatsAppChat[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const digits = /^[\d\s+()./\u2010-\u2015-]+$/.test(query.trim()) ? query.replace(/\D/g, '') : '';
  // Two digits are in nearly every number.
  const numbers = [digits, digits.replace(/^0+/, '')].filter((number) => number.length > 2);
  return texts
    .filter(({ text, phone }) => words.every((word) => text.includes(word)) || numbers.some((number) => phone.includes(number)))
    .map(({ chat }) => chat);
}

/** A newer list in the order on the screen, so no row moves under the pointer. New chats come first. */
export function keepOrder(shown: readonly WhatsAppChat[], fresh: readonly WhatsAppChat[]): WhatsAppChat[] {
  const place = new Map(shown.map((chat, at) => [chat.id, at]));
  return [...fresh].sort((a, b) => (place.get(a.id) ?? -1) - (place.get(b.id) ?? -1));
}
