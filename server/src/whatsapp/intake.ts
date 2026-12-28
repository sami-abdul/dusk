import crypto from 'node:crypto';
import { BRAND } from '@dusk/shared/brand';
import {
  WHATSAPP_MAC_KEY_PREFIX, whatsappMacConversationKey,
  type WhatsAppChat, type WhatsAppChatsResponse, type WhatsAppSelection, type WhatsAppStatusResponse,
} from '@dusk/shared/whatsapp';
import { createMacOs, type MacOs } from '../adapters/macos.js';
import {
  namelessLabel, type WhatsAppConversation, type WhatsAppMacAdapter, type WhatsAppMessageKey, type WhatsAppReadFailure,
} from '../adapters/whatsapp-mac.js';
import { classifyCommsAttention, messagesForAttention } from '../collectors/comms.js';
import { namesOf } from '../comms/own-messages.js';
import { classifyWorkspace } from '../config.js';
import type { Store } from '../db.js';
import { readableText } from '../long-texts.js';
import type { CommsItem, CommsMessage, HealthCheck, RuntimeConfig } from '../types.js';
import { isNoName, LINKED_ID_DIGITS, mentionsIn, unnamedMember, whatsappName } from './names.js';

const SETTINGS_KEY = 'whatsapp_mac_settings';
const WINDOW_MS = 7 * 24 * 3600 * 1000;
const MESSAGES_PER_CHAT = 40;
/** Cap on older (>7d) chats checked for added or retracted own reactions on each poll. */
const MAX_OLDER_REACTION_CHATS = 30;

interface StoredSettings {
  connectedAt: string | null;
  allChats: boolean;
  chatIds: string[];
}

const EMPTY: StoredSettings = { connectedAt: null, allChats: false, chatIds: [] };

function itemId(chatId: string): string {
  return `comm_wamac_${crypto.createHash('sha1').update(chatId).digest('hex').slice(0, 14)}`;
}

const subjectOf = (name: string, kind: WhatsAppChat['kind']): string => (kind === 'group' ? `${name} (group)` : name);

const wordsOf = (messages: readonly CommsMessage[]): Pick<CommsItem, 'preview' | 'fullText'> => {
  const lines = messages.map(({ sender, text }) => `${sender}: ${text}`);
  return { preview: (lines.at(-1) ?? '').slice(0, 260), fullText: lines.join('\n') };
};

/** Whether somebody in a stored conversation has no name, or one that is a note or a number of WhatsApp's own. */
const hasUnnamed = ({ contact, messages = [] }: CommsItem): boolean => !whatsappName(contact) || messages.some(({ sender, text, keyText }) =>
  isNoName(sender) || (keyText === undefined && mentionsIn(text).some(({ digits }) => digits.length >= LINKED_ID_DIGITS)));

export interface WhatsAppCollectResult {
  items: CommsItem[];
  ok: boolean;
}

/** WhatsApp on the Mac: the user's consent and chat choice, and the conversations it feeds Comms. */
export class WhatsAppIntake {
  private lastFailure: WhatsAppReadFailure | null = null;
  private lastFailureAt: string | null = null;
  private lastReadAt: string | null = null;
  private reactionsUnreadable = false;
  private lastReactionsReadAt: string | null = null;
  /** Reads that are left to name the older conversations. */
  private olderReads = 5;

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly adapter: WhatsAppMacAdapter,
    private readonly macos: MacOs = createMacOs()
  ) {}

  private settings(): StoredSettings {
    const raw = this.store.getMeta(SETTINGS_KEY);
    if (!raw) return { ...EMPTY };
    try {
      const parsed = JSON.parse(raw) as Partial<StoredSettings>;
      return {
        connectedAt: typeof parsed.connectedAt === 'string' ? parsed.connectedAt : null,
        allChats: parsed.allChats === true,
        chatIds: Array.isArray(parsed.chatIds) ? parsed.chatIds.filter((id): id is string => typeof id === 'string') : [],
      };
    } catch {
      return { ...EMPTY };
    }
  }

  /** The person connected WhatsApp, whether or not it can be read now. */
  get connected(): boolean {
    return this.settings().connectedAt !== null;
  }

  /** Whether the person chose this chat, by their choice as it is now. Without one, whether they chose any. */
  isChosen(chatId?: string): boolean {
    const { connectedAt, allChats, chatIds } = this.settings();
    return this.adapter.isMac() && connectedAt !== null && (allChats || (chatId === undefined ? chatIds.length > 0 : chatIds.includes(chatId)));
  }

  /** Messages of any age in the chosen chats that hold one of these words. `mayRead` can only take chats out. */
  find(words: readonly string[], mayRead: (chat: WhatsAppChat) => boolean, perChat: number, signal: AbortSignal) {
    return this.adapter.findMessages(words, (chat) => this.isChosen(chat.id) && mayRead(chat), perChat, signal);
  }

  /** The same for messages with those beside them. */
  around(keys: readonly WhatsAppMessageKey[], mayRead: (chat: WhatsAppChat) => boolean, before: number, after: number, signal: AbortSignal) {
    return this.adapter.messagesAround(keys, (chat) => this.isChosen(chat.id) && mayRead(chat), before, after, signal);
  }

  private save(settings: StoredSettings): void {
    this.store.setMeta(SETTINGS_KEY, JSON.stringify(settings));
  }

  private async build(
    state: WhatsAppStatusResponse['state'], settings: StoredSettings, missing: string[] = []
  ): Promise<WhatsAppStatusResponse> {
    return {
      state,
      connected: settings.connectedAt !== null,
      connectedAt: settings.connectedAt,
      selection: { allChats: settings.allChats, chatIds: [...settings.chatIds] },
      // The question on the screen names the program too.
      fullDiskAccess: state === 'needs_full_disk_access' || state === 'asking' ? await this.macos.fullDiskAccess() : null,
      missing,
      lastReadAt: this.lastReadAt,
    };
  }

  private fromFailure(failure: WhatsAppReadFailure): Promise<WhatsAppStatusResponse> {
    return this.build(failure.reason, this.settings(), failure.reason === 'schema_mismatch' ? failure.missing : []);
  }

  /**
   * Before the user connects, only the platform and whether WhatsApp is installed are looked at.
   * The database is opened only after Connect.
   */
  private async beforeConnect(): Promise<WhatsAppStatusResponse | null> {
    const settings = this.settings();
    if (!this.adapter.isMac()) return this.build('not_mac', settings);
    if (settings.connectedAt !== null) return null;
    return this.build(this.adapter.installed() ? 'not_connected' : 'not_installed', settings);
  }

  /** `now`: the user pressed for this check, so it opens the file even right after a refusal. */
  async status(now = false): Promise<WhatsAppStatusResponse> {
    const before = await this.beforeConnect();
    if (before) return before;
    const check = await this.adapter.check(now);
    // The user can disconnect while macOS holds the read.
    const gone = await this.beforeConnect();
    if (gone) return gone;
    return check.ok ? this.build('ready', this.settings()) : this.fromFailure(check);
  }

  async connect(): Promise<WhatsAppStatusResponse> {
    const settings = this.settings();
    if (this.adapter.isMac() && settings.connectedAt === null) {
      this.save({ ...settings, connectedAt: new Date().toISOString() });
    }
    return this.status(true);
  }

  async chats(now = false): Promise<WhatsAppChatsResponse> {
    const before = await this.beforeConnect();
    if (before) return { status: before, chats: [] };
    const result = await this.adapter.listChats(now);
    const gone = await this.beforeConnect();
    if (gone) return { status: gone, chats: [] };
    if (!result.ok) return { status: await this.fromFailure(result), chats: [] };
    return { status: await this.build('ready', this.settings()), chats: result.value };
  }

  /** Saves the choice and removes what the app stored from chats no longer chosen. */
  async setSelection(selection: WhatsAppSelection): Promise<WhatsAppStatusResponse> {
    const settings = this.settings();
    if (settings.connectedAt === null) return this.status();
    const chatIds = [...new Set(selection.chatIds.map((id) => id.trim()).filter(Boolean))];
    this.save({ ...settings, allChats: selection.allChats, chatIds });
    if (!selection.allChats) {
      this.store.deleteCommsByConversationPrefix(
        WHATSAPP_MAC_KEY_PREFIX, new Set(chatIds.map(whatsappMacConversationKey))
      );
    }
    return this.status();
  }

  /** The user withdrew their permission: stop reading and remove every stored WhatsApp chat. */
  async disconnect(): Promise<WhatsAppStatusResponse> {
    this.store.deleteMeta(SETTINGS_KEY);
    this.store.deleteCommsByConversationPrefix(WHATSAPP_MAC_KEY_PREFIX, new Set());
    this.lastFailure = null;
    this.lastReadAt = null;
    this.reactionsUnreadable = false;
    this.lastReactionsReadAt = null;
    return this.status();
  }

  /** The chosen chats as Comms conversations. Nothing, and no error, when WhatsApp is not connected. */
  async collect(nowMs: number = Date.now()): Promise<WhatsAppCollectResult> {
    const settings = this.settings();
    if (!this.adapter.isMac() || settings.connectedAt === null) return { items: [], ok: false };
    if (!settings.allChats && settings.chatIds.length === 0) return { items: [], ok: true };
    // A reaction does not move a chat's last-message date, so also watch up to MAX_OLDER_REACTION_CHATS
    // older stored chats that wait (emitted only when an own reaction appears) or already hold an own
    // reaction (re-read to notice retractions).
    const chosenSet = settings.allChats ? null : new Set(settings.chatIds);
    const always: string[] = [];
    const ifReacted: string[] = [];
    const since = nowMs - WINDOW_MS;
    for (const ref of this.store.listWhatsAppReactionWatch(WHATSAPP_MAC_KEY_PREFIX, new Date(since).toISOString(), MAX_OLDER_REACTION_CHATS)) {
      if (chosenSet && !chosenSet.has(ref.chatId)) continue;
      if (ref.hasOwnReaction) always.push(ref.chatId);
      else if (ref.needsReply) ifReacted.push(ref.chatId);
    }
    const olderChecks = always.length > 0 || ifReacted.length > 0 ? { always, ifReacted } : undefined;
    const result = await this.adapter.readConversations(
      settings.allChats ? null : settings.chatIds, since, MESSAGES_PER_CHAT, olderChecks
    );
    if (this.settings().connectedAt === null) return { items: [], ok: false };
    if (!result.ok) {
      if (this.lastFailure?.reason !== result.reason) {
        console.warn(`[whatsapp-mac] read failed: ${result.reason}`);
      }
      this.lastFailure = result;
      this.lastFailureAt = new Date(nowMs).toISOString();
      return { items: [], ok: false };
    }
    this.lastFailure = null;
    const checkedAt = new Date(nowMs).toISOString();
    this.lastReadAt = checkedAt;
    this.reactionsUnreadable = Boolean(result.reactionsUnreadable);
    if (!this.reactionsUnreadable) this.lastReactionsReadAt = checkedAt;
    const items = result.value.map((conversation) => this.toItem(result.namesLocked ? this.withStoredNames(conversation) : conversation));
    if (this.olderReads > 0) this.olderReads = (await this.nameOlder(new Set(items.map(({ id }) => id)))) ? 0 : this.olderReads - 1;
    return { items, ok: true };
  }

  /** Without the contacts somebody can have a lesser name than before. Then everybody keeps the one that is stored. */
  private withStoredNames({ chat, messages }: WhatsAppConversation): WhatsAppConversation {
    const stored = new Map((this.store.getCommsById(itemId(chat.id))?.messages ?? []).map((message) => [message.id, message]));
    const names = new Map(messages.flatMap(({ id, sender }) => {
      const before = stored.get(id)?.sender;
      return before && !isNoName(before) ? [[sender, before] as const] : [];
    }));
    return {
      chat: { ...chat, name: names.get(chat.name) ?? chat.name },
      messages: messages.map((message) => {
        const before = stored.get(message.id);
        const written = message.keyText ?? message.text;
        const hadNames = before && !before.truncated && before.keyText === written;
        return { ...message, sender: names.get(message.sender) ?? message.sender, ...(hadNames ? { text: before.text, keyText: written } : {}) };
      }),
    };
  }

  /**
   * Earlier versions took WhatsApp's own notes and numbers for names. The conversations of the last week get the right
   * ones as they are read. This gives them to the older ones, once after each start. False when they could not be read yet.
   */
  private async nameOlder(read: ReadonlySet<string>): Promise<boolean> {
    const isOlder = (item: CommsItem) => !read.has(item.id) && hasUnnamed(item);
    const chatIds = this.store.commsByConversationPrefix(WHATSAPP_MAC_KEY_PREFIX).filter(isOlder)
      .map(({ conversationKey }) => conversationKey!.slice(WHATSAPP_MAC_KEY_PREFIX.length));
    if (chatIds.length === 0) return true;
    const result = await this.adapter.readConversations(chatIds, 0, MESSAGES_PER_CHAT);
    if (!result.ok || result.namesLocked) return false;
    const named = new Map(result.value.map((conversation) => [itemId(conversation.chat.id), this.toItem(conversation)]));
    // The user can have archived one or taken it out during the read, so they are taken from the store again.
    for (const item of this.store.commsByConversationPrefix(WHATSAPP_MAC_KEY_PREFIX).filter(isOlder)) {
      const now = named.get(item.id);
      // What is gone from WhatsApp has nobody to ask any more.
      const chatId = item.conversationKey!.slice(WHATSAPP_MAC_KEY_PREFIX.length);
      const kind = chatId.endsWith('@g.us') ? 'group' : 'person';
      const contact = now?.contact ?? (whatsappName(item.contact) || namelessLabel(chatId, kind));
      const nobody = kind === 'group' ? unnamedMember('') : contact;
      const messages = (item.messages ?? []).map((message) => {
        const same = now?.messages?.find(({ id }) => id === message.id);
        const sender = same?.sender ?? (whatsappName(message.sender) || nobody);
        const isSameText = same && (same.keyText ?? same.text) === (message.keyText ?? message.text);
        const reactions = same?.reactions ?? message.reactions;
        return isSameText
          ? { ...message, sender, text: same.text, keyText: same.keyText, speaksTo: same.speaksTo, ...(reactions ? { reactions } : {}) }
          : { ...message, sender };
      });
      this.store.renameCommsPeople({ id: item.id, contact, subject: subjectOf(contact, kind), messages, ...wordsOf(messages) });
    }
    return true;
  }

  /**
   * The row for Health while the chosen chats cannot be read, with the reason in `detail`. None while they
   * can, while WhatsApp holds its file for a moment, or when no chat was chosen.
   */
  health(): HealthCheck[] {
    const failure = this.lastFailure;
    const settings = this.settings();
    if (settings.connectedAt === null || (!settings.allChats && settings.chatIds.length === 0)) return [];
    if (failure) {
      if (failure.reason === 'busy') return [];
      // A read that failed on its own is tried again. The others wait for the person, or for a new version.
      const waits = failure.reason !== 'unreadable';
      return [{
        id: 'connector:whatsapp', category: 'connector', name: 'WhatsApp', state: waits ? 'broken' : 'degraded',
        summary: 'The chosen WhatsApp chats cannot be read',
        detail: failure.reason, repairHint: waits ? 'Open Settings, Tools and open WhatsApp.' : null,
        lastCheckedAt: this.lastFailureAt!, lastSuccessAt: this.lastReadAt,
      }];
    }
    if (this.reactionsUnreadable && this.lastReadAt) {
      // Nothing the person does changes this, so it is a note about this computer and counts as no fault of a connector.
      return [{
        id: 'connector:whatsapp:reactions', category: 'host', name: 'Emoji reactions in WhatsApp', state: 'degraded',
        summary: `${BRAND.name} cannot read them with this version of WhatsApp. A chat you answer only with an emoji keeps waiting on you.`,
        detail: null, repairHint: null,
        lastCheckedAt: this.lastReadAt, lastSuccessAt: this.lastReactionsReadAt,
      }];
    }
    return [];
  }

  /**
   * The items still allowed now. A sync pass reads early and stores late, so a Disconnect or a
   * changed choice in between must not bring back conversations the user just took out.
   */
  keepChosen(items: readonly CommsItem[]): CommsItem[] {
    const settings = this.settings();
    if (!this.adapter.isMac() || settings.connectedAt === null) return [];
    if (settings.allChats) return [...items];
    const chosen = new Set(settings.chatIds.map(whatsappMacConversationKey));
    return items.filter((item) => typeof item.conversationKey === 'string' && chosen.has(item.conversationKey));
  }

  private toItem({ chat, messages }: WhatsAppConversation): CommsItem {
    const commsMessages: CommsMessage[] = messages.map((message) => {
      const text = readableText(message.text);
      return {
        id: message.id,
        sender: message.sender,
        isOperator: message.fromMe,
        sentAt: message.sentAt,
        text,
        ...(text === message.text ? {} : { truncated: true }),
        ...(message.keyText === undefined ? {} : { keyText: readableText(message.keyText) }),
        ...(message.speaksTo ? { speaksTo: message.speaksTo } : {}),
        ...(message.reactions?.length ? { reactions: message.reactions } : {}),
      };
    });
    const last = commsMessages.at(-1)!;
    // A photo or voice note is a real message here, not a bridge stub: the same rule as the tidy-up.
    const attentionView = messagesForAttention(whatsappMacConversationKey(chat.id), commsMessages);
    // A chat holding only the user's stickers still gets an item: the rules then see the sticker.
    const forAttention = attentionView.length > 0 ? attentionView : commsMessages;
    const attentionLast = forAttention.at(-1)!;
    const workspace = classifyWorkspace(this.config, chat.name, 'comms');
    // The tidy-up reads the stored full text as its tail block, so the first read does too.
    const words = wordsOf(commsMessages);
    const attention = classifyCommsAttention({
      channel: 'WhatsApp',
      parsed: {
        lastSender: attentionLast.sender,
        lastLine: attentionLast.text,
        tailBlock: words.fullText,
        isOperatorLast: attentionLast.isOperator,
        messages: forAttention,
      },
      operatorNames: namesOf(this.config),
      teamMemberNames: this.config.workspaces.find((ws) => ws.id === workspace)?.teamMemberNames ?? [],
    });
    const inbound = commsMessages.findLast((message) => !message.isOperator);
    // One whose date cannot be read goes by the message before it. By a later one, each answer would open an archived chat again.
    const inboundAt = commsMessages.slice(0, commsMessages.indexOf(inbound!) + 1).findLast((message) => message.sentAt)?.sentAt ?? null;
    // A message can have a date that cannot be read. Then its chat says when it came, or the message before it.
    const updatedAt = last.sentAt ?? chat.lastMessageAt ?? commsMessages.findLast((message) => message.sentAt)?.sentAt ?? new Date().toISOString();
    return {
      id: itemId(chat.id),
      workspace,
      channel: 'WhatsApp',
      direction: attention.direction,
      state: attention.state,
      conversationKey: whatsappMacConversationKey(chat.id),
      sourceMessageId: inbound?.id ?? null,
      lastInboundAt: inboundAt,
      lastActivityAt: last.sentAt,
      waitReason: attention.waitReason,
      contact: chat.name,
      subject: subjectOf(chat.name, chat.kind),
      ...words,
      messages: commsMessages,
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: commsMessages[0]?.sentAt ?? updatedAt,
      updatedAt,
    };
  }
}
