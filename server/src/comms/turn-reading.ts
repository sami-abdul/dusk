import { commsDisplayName } from '@dusk/shared/comms-people';
import { dealtWithUpTo, hasOwnReaction, hasUnreadVoiceNote, isVoiceNoteText, type FirstLookMessage } from './first-look.js';
import { nameKey } from './own-messages.js';
import { madeUpBeside, NO_NAME_RE, oneLine, sendable } from './summaries.js';
import { hasOutputIdentifier, type PreparedTurnChat, type TurnAnswer, type TurnAnswerEntry, type TurnInputMessage, type TurnQuestionBatch } from './turn-question.js';

export const MAX_LINE_CHARS = 160;

/** A checked, safe reading for one chat from a turn question batch. */
export interface CheckedTurnReading {
  /** Real chat ID. */
  chatId: string;
  /** Hash of the messages that were read. */
  state: string;
  /** Final verdict after code checks. */
  waits: boolean;
  /** Original raw model verdict before code overrides. */
  rawWaits: TurnAnswerEntry['waits'];
  /** 1-based message number in the sent messages, or null when `waits` is false. */
  sinceNumber: number | null;
  /** ID of the `since` message (empty string normalized to null). */
  sinceId: string | null;
  /** Row ID of the `since` message when merged across multiple `comms_items` rows. */
  sinceItemId: string | null;
  /** Timestamp of the `since` message. */
  sinceAt: string | null;
  /** Validated author names in this chat that the plan recognized as the person under another spelling. */
  youAuthors: string[];
  /** Checked plain-English sentence of what they want (<= 160 chars, passes `madeUpBeside`, empty if failed or not waiting). */
  wants: string;
  /** Checked plain-English reason nobody waits (<= 160 chars, passes `madeUpBeside`, empty if failed or waiting). */
  why: string;
  /** Code guard that modified the raw model answer, if any. */
  override:
    | 'own_reaction'
    | 'voice_note'
    | 'unsure'
    | 'unparsed'
    | 'no_inbound'
    | 'incomplete_evidence'
    | 'batch_recheck'
    | 'direct_question'
    | null;
  /** True when a multi-chat batch proposed clearing a direct question and must be rechecked alone. */
  needsRecheck?: boolean;
  /** Whether the model's `wants` or `why` text failed safety checks and was discarded. */
  droppedSentence: boolean;
}

const PHOTO_RE = /^\[(?:photo|image|picture)(?:\s+omitted)?\](?:\s|$)/i;
const VIDEO_RE = /^\[(?:video)(?:\s+omitted)?\](?:\s|$)/i;
const DOC_RE = /^\[(?:document|file|attachment)(?:\s+omitted)?\](?:\s|$)/i;

const foldName = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Whether a display name might be the person themself (used only so an `unsure` sentence never names the person). */
function looksLikeSelfLabel(label: string, knownOwnNames: readonly string[], youAuthors: ReadonlySet<string>): boolean {
  if (!label) return false;
  if (youAuthors.has(label)) return true;
  const folded = foldName(label);
  if (!folded) return false;
  for (const author of youAuthors) {
    if (foldName(author) === folded) return true;
  }
  const words = folded.split(' ');
  for (const own of knownOwnNames) {
    const fOwn = foldName(own);
    if (!fOwn) continue;
    if (folded === fOwn) return true;
    const ownWords = fOwn.split(' ');
    // Never name "Mia Fernanda Costa" in an unsure sentence when Dusk knows the person as "Mia" or "Mia Costa".
    if (ownWords.length === 1 && fOwn.length >= 2 && (words[0] === fOwn || folded.startsWith(`${fOwn} `))) return true;
    if (ownWords.length >= 2 && ownWords.every((w) => words.includes(w))) return true;
  }
  return false;
}

function safeSpeaker(
  chat: PreparedTurnChat,
  message: FirstLookMessage | undefined,
  youAuthors: ReadonlySet<string>
): string {
  const fromSender = message && !message.isOperator ? sendable(commsDisplayName(message.sender)).trim() : '';
  if (fromSender && !NO_NAME_RE.test(fromSender) && !looksLikeSelfLabel(fromSender, chat.knownOwnNames, youAuthors)) {
    return fromSender;
  }
  if (!chat.isGroup && chat.safeContact && !looksLikeSelfLabel(chat.safeContact, chat.knownOwnNames, youAuthors)) {
    return chat.safeContact;
  }
  return 'They';
}

/** Code-generated plain sentence when the plan is unsure or a voice note prevents clearing. Never names the person. */
export function unsureWordsFor(
  chat: PreparedTurnChat,
  message: FirstLookMessage | undefined,
  youAuthors: ReadonlySet<string> = new Set()
): string {
  const who = safeSpeaker(chat, message, youAuthors);
  const text = (message?.text ?? '').trim();
  if (isVoiceNoteText(text)) return `${who} sent a voice note.`;
  if (PHOTO_RE.test(text)) return `${who} sent a photo.`;
  if (VIDEO_RE.test(text)) return `${who} sent a video.`;
  if (DOC_RE.test(text)) return `${who} sent a file.`;
  return who === 'They' ? 'They may still be waiting for your reply.' : `${who} may still be waiting for your reply.`;
}

function checkedSentence(raw: string, isMadeUp: (text: string) => boolean): { text: string; dropped: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { text: '', dropped: false };
  // Reject control characters (besides ordinary whitespace that `oneLine` collapses).
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/.test(trimmed)) {
    return { text: '', dropped: true };
  }
  const clean = oneLine(trimmed, MAX_LINE_CHARS);
  if (!clean || hasOutputIdentifier(clean) || isMadeUp(clean)) return { text: '', dropped: true };
  return { text: clean, dropped: false };
}

function findFirstOpenAfter(
  chat: PreparedTurnChat,
  afterIndex: number,
  isSelf: (idx: number) => boolean,
  preferVoiceNote: boolean
): { index: number; message: TurnInputMessage } | null {
  const effectiveMessages = chat.messages.map((m, idx) => (isSelf(idx) ? { ...m, isOperator: true } : m));
  const dealtAt = dealtWithUpTo(effectiveMessages);
  const eligible = (idx: number) => !isSelf(idx) && !hasOwnReaction(chat.messages[idx]);
  if (preferVoiceNote) {
    for (let i = Math.max(dealtAt, afterIndex) + 1; i < chat.messages.length; i += 1) {
      if (eligible(i) && isVoiceNoteText(chat.messages[i].text)) return { index: i, message: chat.messages[i] };
    }
  }
  if (chat.firstLookOpenIds.length > 0) {
    const openSet = new Set(chat.firstLookOpenIds);
    for (let i = afterIndex + 1; i < chat.messages.length; i += 1) {
      const m = chat.messages[i];
      if (eligible(i) && m.id && openSet.has(m.id)) return { index: i, message: m };
    }
  }
  for (let i = Math.max(dealtAt, afterIndex) + 1; i < chat.messages.length; i += 1) {
    if (eligible(i)) return { index: i, message: chat.messages[i] };
  }
  for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
    if (eligible(i)) return { index: i, message: chat.messages[i] };
  }
  return null;
}

/**
 * Checks a single chat entry against all code invariants.
 */
export function checkOneChatReading(
  chat: PreparedTurnChat,
  answered: TurnAnswerEntry,
  opts: { batchSize?: number } = {}
): CheckedTurnReading {
  // One that waits since a mail before these waits since the first of them.
  const since = answered.since ? Math.max(1, answered.since - chat.earlierCount) : answered.since;
  const entry = { ...answered, since };
  const isMadeUp = madeUpBeside(chat.sentText);

  // Keep tool and user identity decisions authoritative: never accept `youAuthors` on tool-authoritative
  // channels or for any author the user explicitly marked "This is not me".
  const deniedKeys = new Set(chat.deniedOwnNames.map(nameKey));
  const nonOpSafeNames = new Set(
    chat.senderSafeNames.filter((name, idx) => Boolean(name) && !chat.messages[idx].isOperator)
  );
  const youAuthors = chat.toolAuthoritative
    ? []
    : [...new Set(
        (entry.youAuthors ?? [])
          .map((n) => n.trim())
          .filter((n) => nonOpSafeNames.has(n) && !deniedKeys.has(nameKey(n)))
      )];
  const youAuthorSet = new Set(youAuthors);
  const isOrigSelf = (idx: number) => chat.messages[idx].isOperator;
  const isEffectiveSelf = (idx: number) => chat.messages[idx].isOperator || youAuthorSet.has(chat.senderSafeNames[idx]);
  const effectiveMessages = chat.messages.map((m, idx) => (isEffectiveSelf(idx) ? { ...m, isOperator: true } : m));

  // Evaluate own-reaction, no-inbound, and voice/media guards against FULL-conversation ORIGINAL
  // senders (never sliced `chat.messages` alone and never weakened by `youAuthors`), and check
  // voice/media and cut-evidence guards BEFORE any early clear.
  const unreadVoiceOrMedia = chat.hasUnreadVoiceOrMedia || hasUnreadVoiceNote(chat.messages);
  const blockEarlyClear = unreadVoiceOrMedia || (chat.openEvidenceCut && chat.firstLookWaits);

  // An unparsed note row (no real message from a person) may be cleared, never put onto the waiting list.
  if (chat.firstLookReason === 'unparsed' && !chat.firstLookWaits) {
    const whyCheck = checkedSentence(entry.why, isMadeUp);
    return {
      chatId: chat.id,
      state: chat.state,
      waits: false,
      rawWaits: entry.waits,
      sinceNumber: null,
      sinceId: null,
      sinceItemId: null,
      sinceAt: null,
      youAuthors,
      wants: '',
      why: entry.waits === 'no' ? whyCheck.text : '',
      override: entry.waits === 'no' ? null : 'unparsed',
      droppedSentence: entry.waits === 'no' ? whyCheck.dropped : false,
    };
  }

  // Every inbound message across the full chat is already answered by an own reaction: never take it back.
  if (!blockEarlyClear && chat.origReactAt >= 0 && !chat.origHasUnreactedInbound) {
    const whyCheck = checkedSentence(entry.why, isMadeUp);
    return {
      chatId: chat.id,
      state: chat.state,
      waits: false,
      rawWaits: entry.waits,
      sinceNumber: null,
      sinceId: null,
      sinceItemId: null,
      sinceAt: null,
      youAuthors,
      wants: '',
      why: entry.waits === 'no' ? whyCheck.text : '',
      override: entry.waits === 'no' ? null : 'own_reaction',
      droppedSentence: entry.waits === 'no' ? whyCheck.dropped : false,
    };
  }

  // Nobody else wrote across the full chat (operator-only chat based on original senders).
  if (!blockEarlyClear && !chat.origHasUnreactedInbound) {
    const whyCheck = checkedSentence(entry.why, isMadeUp);
    return {
      chatId: chat.id,
      state: chat.state,
      waits: false,
      rawWaits: entry.waits,
      sinceNumber: null,
      sinceId: null,
      sinceItemId: null,
      sinceAt: null,
      youAuthors,
      wants: '',
      why: entry.waits === 'no' ? whyCheck.text : '',
      override: entry.waits === 'no' ? null : 'no_inbound',
      droppedSentence: entry.waits === 'no' ? whyCheck.dropped : false,
    };
  }

  const pickSinceMessage = (
    useEffectiveSelf: boolean,
    preferVoiceNote: boolean,
    allowEntrySince: boolean,
    preferFullFallback = false
  ): { chosenIndex: number; chosenMessage: TurnInputMessage | undefined } => {
    const selfFn = useEffectiveSelf ? isEffectiveSelf : isOrigSelf;
    const msgs = useEffectiveSelf ? effectiveMessages : chat.messages;
    const dealt = dealtWithUpTo(msgs);
    if (preferVoiceNote && chat.firstVoiceFallback) {
      const idx = chat.messages.indexOf(chat.firstVoiceFallback);
      if (idx >= 0) return { chosenIndex: idx, chosenMessage: chat.messages[idx] };
      return { chosenIndex: -1, chosenMessage: chat.firstVoiceFallback };
    }
    if (preferFullFallback && chat.firstOpenFallback) {
      const idx = chat.messages.indexOf(chat.firstOpenFallback);
      if (idx >= 0) return { chosenIndex: idx, chosenMessage: chat.messages[idx] };
      return { chosenIndex: -1, chosenMessage: chat.firstOpenFallback };
    }
    if (allowEntrySince && entry.since !== null && entry.since >= 1 && entry.since <= chat.messages.length) {
      const idx = entry.since - 1;
      if (!selfFn(idx) && !hasOwnReaction(chat.messages[idx])) {
        return { chosenIndex: idx, chosenMessage: chat.messages[idx] };
      }
    }
    const fallback = findFirstOpenAfter(chat, dealt, selfFn, preferVoiceNote);
    if (fallback) {
      return { chosenIndex: fallback.index, chosenMessage: fallback.message };
    }
    if (chat.firstOpenFallback) {
      return { chosenIndex: -1, chosenMessage: chat.firstOpenFallback };
    }
    return { chosenIndex: -1, chosenMessage: undefined };
  };

  // `unsure` never changes what the first look says (using original senders): it keeps what waits,
  // and puts nothing back. Never let `youAuthors` convert `unsure` into clearing a waiting chat.
  if (entry.waits === 'unsure') {
    if (!chat.firstLookWaits) {
      return {
        chatId: chat.id,
        state: chat.state,
        waits: false,
        rawWaits: entry.waits,
        sinceNumber: null,
        sinceId: null,
        sinceItemId: null,
        sinceAt: null,
        youAuthors,
        wants: '',
        why: '',
        override: 'unsure',
        droppedSentence: false,
      };
    }
    const { chosenIndex, chosenMessage } = pickSinceMessage(false, true, true);
    return {
      chatId: chat.id,
      state: chat.state,
      waits: true,
      rawWaits: entry.waits,
      sinceNumber: chosenIndex >= 0 ? chosenIndex + 1 : null,
      sinceId: chosenMessage?.id ? chosenMessage.id : null,
      sinceItemId: chosenMessage?.itemId ?? null,
      sinceAt: chosenMessage?.sentAt ?? null,
      youAuthors,
      wants: unsureWordsFor(chat, chosenMessage, youAuthorSet),
      why: '',
      override: 'unsure',
      droppedSentence: false,
    };
  }

  // Evaluate all clear-refusal guards on `entry.waits === 'no'`.
  if (entry.waits === 'no') {
    const keepWaiting = (
      override: 'voice_note' | 'incomplete_evidence' | 'batch_recheck' | 'direct_question',
      needsRecheck = false
    ): CheckedTurnReading => {
      const { chosenIndex, chosenMessage } = pickSinceMessage(
        false,
        override === 'voice_note',
        false,
        override === 'incomplete_evidence'
      );
      return {
        chatId: chat.id,
        state: chat.state,
        waits: true,
        rawWaits: entry.waits,
        sinceNumber: chosenIndex >= 0 ? chosenIndex + 1 : null,
        sinceId: chosenMessage?.id ? chosenMessage.id : null,
        sinceItemId: chosenMessage?.itemId ?? null,
        sinceAt: chosenMessage?.sentAt ?? null,
        youAuthors,
        wants: unsureWordsFor(chat, chosenMessage, youAuthorSet),
        why: '',
        override,
        ...(needsRecheck ? { needsRecheck: true } : {}),
        droppedSentence: false,
      };
    };

    // 1. A voice note or unread WhatsApp media from original senders is never a "no".
    if (unreadVoiceOrMedia) return keepWaiting('voice_note');
    // 2. If open evidence was omitted (24-msg cap / 30d window) or clipped (>2,000 chars), never clear.
    if (chat.openEvidenceCut && chat.firstLookWaits) return keepWaiting('incomplete_evidence');
    // 3. In a multi-chat batch, never clear a chat with an open direct question without an isolated recheck.
    if ((opts.batchSize ?? 1) > 1 && chat.hasOpenDirectQuestion) return keepWaiting('batch_recheck', true);
    // 4. Even alone, never clear a solitary unanswered direct question in a 1-on-1 non-Cc chat. Whoever sells something
    //    to a stranger always asks one, so there the plan's answer counts.
    if (chat.isSolitaryDirectQuestion && !chat.isFromStranger) return keepWaiting('direct_question');

    const whyCheck = checkedSentence(entry.why, isMadeUp);
    return {
      chatId: chat.id,
      state: chat.state,
      waits: false,
      rawWaits: entry.waits,
      sinceNumber: null,
      sinceId: null,
      sinceItemId: null,
      sinceAt: null,
      youAuthors,
      wants: '',
      why: whyCheck.text,
      override: null,
      droppedSentence: whyCheck.dropped,
    };
  }

  // `entry.waits === 'yes'`: validate `since` (never pointing to operator or recognized `youAuthors`).
  const { chosenIndex, chosenMessage } = pickSinceMessage(true, false, true);
  const wantsCheck = checkedSentence(entry.wants, isMadeUp);
  return {
    chatId: chat.id,
    state: chat.state,
    waits: true,
    rawWaits: entry.waits,
    sinceNumber: chosenIndex >= 0 ? chosenIndex + 1 : null,
    sinceId: chosenMessage?.id ? chosenMessage.id : null,
    sinceItemId: chosenMessage?.itemId ?? null,
    sinceAt: chosenMessage?.sentAt ?? null,
    youAuthors,
    wants: wantsCheck.text,
    why: '',
    override: null,
    droppedSentence: wantsCheck.dropped,
  };
}

/**
 * Checks a full batch answer against its `TurnQuestionBatch`.
 * For a single-chat batch with a single returned entry, that entry applies to the sole chat even if
 * the model copied the frame token instead of the inner JSON `id`. In multi-chat batches, unknown
 * IDs are ignored, duplicate IDs count as not read, and missing chats count as not read.
 */
export function checkTurnAnswer(batch: TurnQuestionBatch, answer: TurnAnswer): Map<string, CheckedTurnReading> {
  const batchSize = batch.chats.length;
  if (batchSize === 1 && answer.chats.length === 1) {
    const chat = batch.chats[0];
    return new Map([[chat.id, checkOneChatReading(chat, answer.chats[0], { batchSize })]]);
  }
  const counts = new Map<string, number>();
  for (const entry of answer.chats) {
    counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  }
  const results = new Map<string, CheckedTurnReading>();
  for (const entry of answer.chats) {
    if (counts.get(entry.id) !== 1) continue;
    const chat = batch.byPromptId.get(entry.id);
    if (!chat) continue;
    results.set(chat.id, checkOneChatReading(chat, entry, { batchSize }));
  }
  return results;
}
