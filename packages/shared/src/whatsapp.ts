/**
 * WhatsApp on the Mac: what the server reports about the desktop app's database, the chats it
 * lists, and how a reply reaches WhatsApp without the app sending anything itself.
 */

/** Prefix of the conversation key of a chat read from the desktop app's database. */
export const WHATSAPP_MAC_KEY_PREFIX = 'whatsapp-mac:';

/** The note a WhatsApp app message with media and no text gets, keyed by its `ZMESSAGETYPE`. */
export const WHATSAPP_MEDIA_LABELS: Readonly<Record<number, string>> = {
  1: '[Photo]',
  2: '[Video]',
  3: '[Voice note]',
  4: '[Contact]',
  5: '[Location]',
  8: '[Document]',
  11: '[Video]',
  15: '[Sticker]',
};
// A sticker is a reaction, not a request, so it stays a note that waits on nobody, as in vault logs.
const MEDIA_LABEL_TEXTS: ReadonlySet<string> = new Set(
  Object.values(WHATSAPP_MEDIA_LABELS).filter((label) => label !== '[Sticker]')
);

/** Whether a message's text is one of the media notes above, other than a sticker, written by Dusk. */
export function isWhatsAppMediaLabel(text: string): boolean {
  return MEDIA_LABEL_TEXTS.has(text);
}

/**
 * A captioned media message without the note in front, as builds before the note was added stored
 * it. Event keys use this, so a chat archived or cleared before that update keeps its state.
 */
export function withoutWhatsAppMediaNote(text: string): string {
  for (const label of MEDIA_LABEL_TEXTS) if (text.startsWith(`${label} `)) return text.slice(label.length + 1);
  return text;
}

/** Whether a message carries media: a media note alone, or one followed by the media's caption. */
export function hasWhatsAppMedia(text: string): boolean {
  if (MEDIA_LABEL_TEXTS.has(text)) return true;
  for (const label of MEDIA_LABEL_TEXTS) if (text.startsWith(`${label} `)) return true;
  return false;
}

/**
 * System Settings at Full Disk Access, on macOS 13 and later. From macOS 27.3 it can open one page
 * too high, at Privacy & Security, so a step that uses it also names the page to press.
 */
export const FULL_DISK_ACCESS_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles';

export const WHATSAPP_MAC_STATES = [
  'not_mac',
  'not_installed',
  /** The app is on the Mac, but it has no chats file yet. WhatsApp makes that when the person signs in. */
  'not_opened',
  'not_connected',
  /** macOS holds the read while its own question is on the screen. */
  'asking',
  'needs_full_disk_access',
  'busy',
  'schema_mismatch',
  'unreadable',
  'ready',
] as const;
export type WhatsAppMacState = (typeof WHATSAPP_MAC_STATES)[number];

/** The program macOS gives Full Disk Access to, and how this version of macOS goes about it. */
export interface FullDiskAccessHelp {
  /** Its name in macOS's list: an app such as Terminal, or a bare program such as `node`. */
  name: string;
  /** The app or the file to add with the plus button. */
  path: string;
  kind: 'app' | 'program';
  settingsUrl: string;
  /** From 27.3 macOS asks the user to confirm each part of the permission. True when the version is unknown. */
  confirms: boolean;
  /** macOS 26.1 and 26.2 leave a bare program out of the list, although it counts. */
  unlisted: boolean;
}

export interface WhatsAppSelection {
  /** Every chat, including chats that start later. */
  allChats: boolean;
  chatIds: string[];
}

/** `GET /api/whatsapp`. */
export interface WhatsAppStatusResponse {
  state: WhatsAppMacState;
  connected: boolean;
  connectedAt: string | null;
  selection: WhatsAppSelection;
  /** For `needs_full_disk_access` and `asking`. */
  fullDiskAccess: FullDiskAccessHelp | null;
  /** For `schema_mismatch`: the tables and columns this WhatsApp version lacks. */
  missing: string[];
  lastReadAt: string | null;
}

export interface WhatsAppChat {
  /** WhatsApp's own chat ID (its JID). */
  id: string;
  /** What WhatsApp shows for the chat: the saved name, else the number, else the name they gave themselves. */
  name: string;
  /** The name a person gave themselves, for a chat shown by its number. Marked with `~`, as in WhatsApp. */
  alias: string | null;
  kind: 'person' | 'group';
  lastMessageAt: string | null;
  archived: boolean;
}

/** `GET /api/whatsapp/chats`. */
export interface WhatsAppChatsResponse {
  status: WhatsAppStatusResponse;
  chats: WhatsAppChat[];
}

export type WhatsAppReplyTarget =
  /** Opens the chat with the reply typed in. The user presses Send. */
  | { kind: 'prefilled'; href: string }
  /** No link fills a reply into this chat: copy it, open WhatsApp, the user pastes it. */
  | { kind: 'paste'; href: string };

export function isWhatsAppMacConversation(conversationKey: string | null | undefined): boolean {
  return typeof conversationKey === 'string' && conversationKey.startsWith(WHATSAPP_MAC_KEY_PREFIX);
}

export function whatsappMacConversationKey(chatId: string): string {
  return `${WHATSAPP_MAC_KEY_PREFIX}${chatId}`;
}

/** The phone number in a person's chat ID, digits only, or `null` for a group or a linked ID. */
export function whatsappPhoneFromChatId(chatId: string): string | null {
  const match = /^(\d{6,15})@s\.whatsapp\.net$/.exec(chatId.trim());
  return match ? match[1] : null;
}

/**
 * How a reply to this conversation reaches WhatsApp. `null` when the conversation is not one the
 * desktop reader filed. A person's chat with a phone number gets `whatsapp://send`, which opens the
 * chat with the reply typed in; a group or a chat known only by a linked ID has no such link.
 */
export function whatsappReplyTarget(
  conversationKey: string | null | undefined,
  text: string
): WhatsAppReplyTarget | null {
  if (!isWhatsAppMacConversation(conversationKey)) return null;
  const chatId = conversationKey!.slice(WHATSAPP_MAC_KEY_PREFIX.length);
  const phone = whatsappPhoneFromChatId(chatId);
  if (!phone) return { kind: 'paste', href: 'whatsapp://' };
  const query = `phone=${phone}${text.trim() ? `&text=${encodeURIComponent(text)}` : ''}`;
  return { kind: 'prefilled', href: `whatsapp://send?${query}` };
}
