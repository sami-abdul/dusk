import { commsDisplayName } from '@dusk/shared/comms-people';
import { dealtWithUpTo, hasUnreadVoiceNote, isVoiceNoteText, lastOwnReactionIndex, type FirstLookMessage } from './first-look.js';
import { madeUpBeside, NO_NAME_RE, oneLine, sendable } from './summaries.js';
import type { PreparedTurnChat, TurnAnswer, TurnAnswerEntry, TurnInputMessage, TurnQuestionBatch } from './turn-question.js';

export const MAX_LINE_CHARS = 160;

/** A checked, safe reading for one chat from a turn question batch. */
export interface CheckedTurnReading {
  /** Real chat ID. */
  chatId: string;
  /** Hash of the messages that were read. */
  state: string;
  /** Final verdict after code checks (`unsure` and unread voice notes count as waiting). */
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
  /** Checked plain-English sentence of what they want (<= 160 chars, passes `madeUpBeside`, empty if failed or not waiting). */
  wants: string;
  /** Checked plain-English reason nobody waits (<= 160 chars, passes `madeUpBeside`, empty if failed or waiting). */
  why: string;
  /** Code guard that modified the raw model answer, if any. */
  override: 'own_reaction' | 'voice_note' | 'unsure' | 'no_inbound' | null;
  /** Whether the model's `wants` or `why` text failed safety checks and was discarded. */
  droppedSentence: boolean;
}

const PHOTO_RE = /^\[(?:photo|image|picture)(?:\s+omitted)?\](?:\s|$)/i;
const VIDEO_RE = /^\[(?:video)(?:\s+omitted)?\](?:\s|$)/i;
const DOC_RE = /^\[(?:document|file|attachment)(?:\s+omitted)?\](?:\s|$)/i;

function safeSpeaker(chat: PreparedTurnChat, message: FirstLookMessage | undefined): string {
  const fromSender = message && !message.isOperator ? sendable(commsDisplayName(message.sender)).trim() : '';
  if (fromSender && !NO_NAME_RE.test(fromSender)) return fromSender;
  if (!chat.isGroup && chat.safeContact) return chat.safeContact;
  return 'They';
}

/** Code-generated plain sentence when the plan is unsure or a voice note prevents clearing. */
export function unsureWordsFor(chat: PreparedTurnChat, message: FirstLookMessage | undefined): string {
  const who = safeSpeaker(chat, message);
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
  if (!clean || isMadeUp(clean)) return { text: '', dropped: true };
  return { text: clean, dropped: false };
}

function findFirstOpenAfter(
  chat: PreparedTurnChat,
  afterIndex: number,
  preferVoiceNote: boolean
): { index: number; message: TurnInputMessage } | null {
  const dealtAt = dealtWithUpTo(chat.messages);
  if (preferVoiceNote) {
    for (let i = Math.max(dealtAt, afterIndex) + 1; i < chat.messages.length; i += 1) {
      const m = chat.messages[i];
      if (!m.isOperator && isVoiceNoteText(m.text)) return { index: i, message: m };
    }
  }
  // Prefer the first message that the first look marked open (after the last own reaction).
  if (chat.firstLookOpenIds.length > 0) {
    const openSet = new Set(chat.firstLookOpenIds);
    for (let i = afterIndex + 1; i < chat.messages.length; i += 1) {
      const m = chat.messages[i];
      if (!m.isOperator && m.id && openSet.has(m.id)) return { index: i, message: m };
    }
  }
  // Next prefer the first non-operator message after dealtWithUpTo.
  for (let i = Math.max(dealtAt, afterIndex) + 1; i < chat.messages.length; i += 1) {
    const m = chat.messages[i];
    if (!m.isOperator) return { index: i, message: m };
  }
  // Finally (e.g. plan put a chat back after an off-topic own reply), take the newest non-operator message after last own reaction.
  for (let i = chat.messages.length - 1; i > afterIndex; i -= 1) {
    const m = chat.messages[i];
    if (!m.isOperator) return { index: i, message: m };
  }
  return null;
}

/**
 * Checks a single chat entry against all code invariants.
 */
export function checkOneChatReading(chat: PreparedTurnChat, entry: TurnAnswerEntry): CheckedTurnReading {
  const reactAt = lastOwnReactionIndex(chat.messages);
  const hasInboundAfterReaction = chat.messages.some((m, idx) => idx > reactAt && !m.isOperator);
  const isMadeUp = madeUpBeside(chat.sentText);

  // An own reaction settles everything up to it: if nothing from others came after it, the plan never takes it back.
  if (reactAt >= 0 && !hasInboundAfterReaction) {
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
      wants: '',
      why: entry.waits === 'no' ? whyCheck.text : '',
      override: entry.waits === 'no' ? null : 'own_reaction',
      droppedSentence: entry.waits === 'no' ? whyCheck.dropped : false,
    };
  }

  // Nobody else wrote at all (operator-only chat).
  if (!hasInboundAfterReaction) {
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
      wants: '',
      why: entry.waits === 'no' ? whyCheck.text : '',
      override: entry.waits === 'no' ? null : 'no_inbound',
      droppedSentence: entry.waits === 'no' ? whyCheck.dropped : false,
    };
  }

  // A voice note of theirs after dealtWithUpTo is never a "no".
  const unreadVoice = hasUnreadVoiceNote(chat.messages);
  if (entry.waits === 'no' && !unreadVoice) {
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
      wants: '',
      why: whyCheck.text,
      override: null,
      droppedSentence: whyCheck.dropped,
    };
  }

  const forcedByVoice = entry.waits === 'no' && unreadVoice;
  const isUnsure = entry.waits === 'unsure';

  // Validate `since`: must be a message of somebody else strictly after `reactAt`.
  let chosenIndex = -1;
  let chosenMessage: TurnInputMessage | undefined;
  if (!forcedByVoice && entry.since !== null && entry.since >= 1 && entry.since <= chat.messages.length) {
    const idx = entry.since - 1;
    const candidate = chat.messages[idx];
    if (!candidate.isOperator && idx > reactAt) {
      chosenIndex = idx;
      chosenMessage = candidate;
    }
  }
  if (!chosenMessage) {
    const fallback = findFirstOpenAfter(chat, reactAt, forcedByVoice || isUnsure);
    if (fallback) {
      chosenIndex = fallback.index;
      chosenMessage = fallback.message;
    }
  }

  // `unsure` never changes what the first look says: it keeps what waits, and puts nothing back.
  if (isUnsure && !chat.firstLookWaits) {
    return {
      chatId: chat.id,
      state: chat.state,
      waits: false,
      rawWaits: entry.waits,
      sinceNumber: null,
      sinceId: null,
      sinceItemId: null,
      sinceAt: null,
      wants: '',
      why: '',
      override: 'unsure',
      droppedSentence: false,
    };
  }

  // For `unsure` (on a chat the first look already marks waiting) or voice-note override, code writes the sentence.
  if (forcedByVoice || isUnsure) {
    return {
      chatId: chat.id,
      state: chat.state,
      waits: true,
      rawWaits: entry.waits,
      sinceNumber: chosenIndex >= 0 ? chosenIndex + 1 : null,
      sinceId: chosenMessage?.id ? chosenMessage.id : null,
      sinceItemId: chosenMessage?.itemId ?? null,
      sinceAt: chosenMessage?.sentAt ?? null,
      wants: unsureWordsFor(chat, chosenMessage),
      why: '',
      override: forcedByVoice ? 'voice_note' : 'unsure',
      droppedSentence: false,
    };
  }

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
    wants: wantsCheck.text,
    why: '',
    override: null,
    droppedSentence: wantsCheck.dropped,
  };
}

/**
 * Checks a full batch answer against its `TurnQuestionBatch`.
 * Unknown IDs are ignored; duplicate IDs count as not read; missing chats count as not read.
 */
export function checkTurnAnswer(batch: TurnQuestionBatch, answer: TurnAnswer): Map<string, CheckedTurnReading> {
  const counts = new Map<string, number>();
  for (const entry of answer.chats) {
    counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  }
  const results = new Map<string, CheckedTurnReading>();
  for (const entry of answer.chats) {
    if (counts.get(entry.id) !== 1) continue;
    const chat = batch.byPromptId.get(entry.id);
    if (!chat) continue;
    results.set(chat.id, checkOneChatReading(chat, entry));
  }
  return results;
}
