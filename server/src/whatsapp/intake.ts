import crypto from 'node:crypto';
import { BRAND } from '@dusk/shared/brand';
import {
  FULL_DISK_ACCESS_SETTINGS_URL, WHATSAPP_MAC_KEY_PREFIX, whatsappMacConversationKey,
  type FullDiskAccessHelp, type WhatsAppChatsResponse, type WhatsAppSelection, type WhatsAppStatusResponse,
} from '@dusk/shared/whatsapp';
import {
  type WhatsAppConversation, type WhatsAppMacAdapter, type WhatsAppReadFailure,
} from '../adapters/whatsapp-mac.js';
import { classifyCommsAttention, messagesForAttention } from '../collectors/comms.js';
import { classifyWorkspace } from '../config.js';
import type { Store } from '../db.js';
import type { CommsItem, CommsMessage, HealthCheck, RuntimeConfig } from '../types.js';

const SETTINGS_KEY = 'whatsapp_mac_settings';
const WINDOW_MS = 7 * 24 * 3600 * 1000;
const MESSAGES_PER_CHAT = 40;

interface StoredSettings {
  connectedAt: string | null;
  allChats: boolean;
  chatIds: string[];
}

const EMPTY: StoredSettings = { connectedAt: null, allChats: false, chatIds: [] };

/** Bundle IDs and `TERM_PROGRAM` values of the apps people start a server from. */
const KNOWN_APPS: Record<string, string> = {
  'com.apple.Terminal': 'Terminal',
  Apple_Terminal: 'Terminal',
  'com.googlecode.iterm2': 'iTerm',
  'iTerm.app': 'iTerm',
  'com.microsoft.VSCode': 'Visual Studio Code',
  vscode: 'Visual Studio Code',
  'dev.warp.Warp-Stable': 'Warp',
  WarpTerminal: 'Warp',
  'com.mitchellh.ghostty': 'Ghostty',
  ghostty: 'Ghostty',
};

/**
 * What macOS asks about: the app Dusk was started from, or, when it runs as a background service
 * with no app around it, the Node.js program itself.
 */
export function fullDiskAccessHelp(env: NodeJS.ProcessEnv, executablePath: string): FullDiskAccessHelp {
  const bundle = env.__CFBundleIdentifier?.trim();
  const term = env.TERM_PROGRAM?.trim();
  // Only an app people can find in Applications is named. Anything else, such as tmux or an unknown
  // bundle ID, falls back to the Node.js program, which can always be added by its path.
  const fromApp = (bundle && KNOWN_APPS[bundle]) || (term && KNOWN_APPS[term]) || '';
  const name = BRAND.name;
  if (fromApp) {
    return {
      appName: fromApp,
      executablePath,
      settingsUrl: FULL_DISK_ACCESS_SETTINGS_URL,
      steps: [
        'Open System Settings, then Privacy & Security, then Full Disk Access.',
        `Turn on ${fromApp}. If it is not in the list, press the + button, add ${fromApp} from Applications, and turn it on.`,
        `Quit ${fromApp} and open it again, then start ${name} again. macOS applies the change only to programs started after it.`,
        'Come back here and press Try again.',
      ],
    };
  }
  return {
    appName: 'Node.js',
    executablePath,
    settingsUrl: FULL_DISK_ACCESS_SETTINGS_URL,
    steps: [
      'Open System Settings, then Privacy & Security, then Full Disk Access.',
      `Press the + button, press Command-Shift-G, paste ${executablePath} and press Open. This is the program that runs ${name}.`,
      'Turn it on in the list.',
      `Restart ${name}. macOS applies the change only to programs started after it.`,
      'Come back here and press Try again.',
    ],
  };
}

function messageFor(state: WhatsAppStatusResponse['state'], missing: string[]): string {
  const name = BRAND.name;
  switch (state) {
    case 'not_mac':
      return `WhatsApp works only when ${name} runs on the Mac where the WhatsApp app is installed.`;
    case 'not_installed':
      return 'WhatsApp is not set up on this Mac. Install the WhatsApp app from the App Store, sign in, then try again.';
    case 'not_connected':
      return `Connect to let ${name} read the WhatsApp chats you choose on this Mac. It reads them and never sends.`;
    case 'needs_full_disk_access':
      return `macOS needs your permission before ${name} can read WhatsApp's messages on this Mac.`;
    case 'schema_mismatch':
      return `This version of WhatsApp stores messages differently from what ${name} knows, so nothing was read. Missing: ${missing.join(', ')}.`;
    case 'unreadable':
      return `${name} could not read WhatsApp's messages. It tries again on the next sync.`;
    case 'ready':
      return `${name} reads the chats you chose. Replies open in WhatsApp for you to send.`;
  }
}

function itemId(chatId: string): string {
  return `comm_wamac_${crypto.createHash('sha1').update(chatId).digest('hex').slice(0, 14)}`;
}

export interface WhatsAppCollectResult {
  items: CommsItem[];
  ok: boolean;
}

/** WhatsApp on the Mac: the user's consent and chat choice, and the conversations it feeds Comms. */
export class WhatsAppIntake {
  private lastFailure: WhatsAppReadFailure | null = null;
  private lastFailureAt: string | null = null;
  private lastReadAt: string | null = null;

  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly adapter: WhatsAppMacAdapter,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly executablePath: string = process.execPath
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

  private save(settings: StoredSettings): void {
    this.store.setMeta(SETTINGS_KEY, JSON.stringify(settings));
  }

  private build(
    state: WhatsAppStatusResponse['state'], settings: StoredSettings, missing: string[] = []
  ): WhatsAppStatusResponse {
    return {
      state,
      message: messageFor(state, missing),
      connected: settings.connectedAt !== null,
      connectedAt: settings.connectedAt,
      selection: { allChats: settings.allChats, chatIds: [...settings.chatIds] },
      fullDiskAccess: state === 'needs_full_disk_access' ? fullDiskAccessHelp(this.env, this.executablePath) : null,
      missing,
      lastReadAt: this.lastReadAt,
    };
  }

  private fromFailure(failure: WhatsAppReadFailure, settings: StoredSettings): WhatsAppStatusResponse {
    return this.build(failure.reason, settings, failure.reason === 'schema_mismatch' ? failure.missing : []);
  }

  /**
   * Before the user connects, only the platform and whether WhatsApp is installed are looked at.
   * The database is opened only after Connect.
   */
  status(): WhatsAppStatusResponse {
    const settings = this.settings();
    if (!this.adapter.isMac()) return this.build('not_mac', settings);
    if (settings.connectedAt === null) {
      return this.build(this.adapter.installed() ? 'not_connected' : 'not_installed', settings);
    }
    const check = this.adapter.check();
    if (!check.ok) return this.fromFailure(check, settings);
    return this.build('ready', settings);
  }

  connect(): WhatsAppStatusResponse {
    const settings = this.settings();
    if (!this.adapter.isMac()) return this.build('not_mac', settings);
    if (settings.connectedAt === null) this.save({ ...settings, connectedAt: new Date().toISOString() });
    return this.status();
  }

  chats(): WhatsAppChatsResponse {
    const status = this.status();
    if (status.state !== 'ready') return { status, chats: [] };
    const result = this.adapter.listChats();
    if (!result.ok) return { status: this.fromFailure(result, this.settings()), chats: [] };
    return { status, chats: result.value };
  }

  /** Saves the choice and removes what Dusk stored from chats no longer chosen. */
  setSelection(selection: WhatsAppSelection): WhatsAppStatusResponse {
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
  disconnect(): WhatsAppStatusResponse {
    this.store.deleteMeta(SETTINGS_KEY);
    this.store.deleteCommsByConversationPrefix(WHATSAPP_MAC_KEY_PREFIX, new Set());
    this.lastFailure = null;
    this.lastReadAt = null;
    return this.status();
  }

  /** The chosen chats as Comms conversations. Nothing, and no error, when WhatsApp is not connected. */
  collect(nowMs: number = Date.now()): WhatsAppCollectResult {
    const settings = this.settings();
    if (!this.adapter.isMac() || settings.connectedAt === null) return { items: [], ok: false };
    if (!settings.allChats && settings.chatIds.length === 0) return { items: [], ok: true };
    const result = this.adapter.readConversations(
      settings.allChats ? null : settings.chatIds, nowMs - WINDOW_MS, MESSAGES_PER_CHAT
    );
    if (!result.ok) {
      if (this.lastFailure?.reason !== result.reason) {
        console.warn(`[whatsapp-mac] read failed: ${result.reason}`);
      }
      this.lastFailure = result;
      this.lastFailureAt = new Date(nowMs).toISOString();
      return { items: [], ok: false };
    }
    this.lastFailure = null;
    this.lastReadAt = new Date(nowMs).toISOString();
    return { items: result.value.map((conversation) => this.toItem(conversation)), ok: true };
  }

  /** The row for Health while the chosen chats cannot be read. None while they can, or when none was chosen. */
  health(): HealthCheck[] {
    const failure = this.lastFailure;
    const settings = this.settings();
    if (!failure || settings.connectedAt === null || (!settings.allChats && settings.chatIds.length === 0)) return [];
    // A read that failed on its own is tried again. The others wait for the person, or for a new version.
    const waits = failure.reason !== 'unreadable';
    return [{
      id: 'connector:whatsapp', category: 'connector', name: 'WhatsApp', state: waits ? 'broken' : 'degraded',
      summary: failure.reason === 'schema_mismatch'
        ? `This version of WhatsApp keeps its messages in a way ${BRAND.name} does not know yet.`
        : messageFor(failure.reason, []),
      detail: null, repairHint: waits ? 'Open Settings, Connectors and open WhatsApp.' : null,
      lastCheckedAt: this.lastFailureAt!, lastSuccessAt: this.lastReadAt,
    }];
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
    const commsMessages: CommsMessage[] = messages.map((message) => ({
      id: message.id,
      sender: message.sender,
      isOperator: message.fromMe,
      sentAt: message.sentAt,
      text: message.text,
    }));
    const last = commsMessages.at(-1)!;
    // A photo or voice note is a real message here, not a bridge stub: the same rule as the tidy-up.
    const attentionView = messagesForAttention(whatsappMacConversationKey(chat.id), commsMessages);
    // A chat holding only the user's stickers still gets an item: the rules then see the sticker.
    const forAttention = attentionView.length > 0 ? attentionView : commsMessages;
    const attentionLast = forAttention.at(-1)!;
    const workspace = classifyWorkspace(this.config, chat.name, 'comms');
    // The tidy-up reads the stored full text as its tail block, so the first read does too.
    const fullText = commsMessages.map((message) => `${message.sender}: ${message.text}`).join('\n');
    const attention = classifyCommsAttention({
      channel: 'WhatsApp',
      parsed: {
        lastSender: attentionLast.sender,
        lastLine: attentionLast.text,
        tailBlock: fullText,
        isOperatorLast: attentionLast.isOperator,
        messages: forAttention,
      },
      operatorNames: this.config.operatorNames,
      teamMemberNames: this.config.workspaces.find((ws) => ws.id === workspace)?.teamMemberNames ?? [],
    });
    const inbound = commsMessages.findLast((message) => !message.isOperator);
    const updatedAt = last.sentAt ?? chat.lastMessageAt ?? new Date().toISOString();
    return {
      id: itemId(chat.id),
      workspace,
      channel: 'WhatsApp',
      direction: attention.direction,
      state: attention.state,
      conversationKey: whatsappMacConversationKey(chat.id),
      sourceMessageId: inbound?.id ?? null,
      lastInboundAt: inbound?.sentAt ?? null,
      lastActivityAt: last.sentAt,
      waitReason: attention.waitReason,
      contact: chat.name,
      subject: chat.kind === 'group' ? `${chat.name} (group)` : chat.name,
      preview: `${last.sender}: ${last.text}`.slice(0, 260),
      fullText,
      messages: commsMessages,
      sourceFile: null,
      threadId: null,
      threadLink: null,
      createdAt: commsMessages[0]?.sentAt ?? updatedAt,
      updatedAt,
    };
  }
}
