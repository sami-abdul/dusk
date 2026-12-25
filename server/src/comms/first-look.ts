import { hasQuestionMark } from '@dusk/shared/comms-people';
import { isWhatsAppMacConversation, isWhatsAppMediaLabel } from '@dusk/shared/whatsapp';
import type { CommsItem, CommsMessage, CommsWaitReason } from '../types.js';

/** A standing emoji reaction on a message (matches W13's `CommsReaction`). */
export interface MessageReaction {
  emoji: string;
  by: 'you' | 'other';
  name?: string;
  at: string | null;
}

/** A message with optional standing reactions. */
export type FirstLookMessage = CommsMessage & {
  reactions?: readonly MessageReaction[];
};

const VOICE_NOTE_RE = /^\[(?:voice(?: note)?|audio)(?:\s+omitted)?\](?:\s|$)/i;
const ALREADY_REPLIED_RE = /\b(?:already replied|replied\s+['"“‘]done[.!]?['"”’])/i;

/** Whether the operator put an emoji on this message of somebody else, and it still stands. */
export function hasOwnReaction(message: Pick<FirstLookMessage, 'isOperator' | 'reactions'>): boolean {
  return !message.isOperator && Boolean(message.reactions?.some((reaction) => reaction.by === 'you'));
}

/**
 * Whether an own reaction at `reactionIndex` leaves an earlier open question unsettled: true when
 * any non-operator message between `afterIndex` and `reactionIndex` has no own reaction and carries
 * a question mark outside URLs.
 */
export function unsettledByOwnReaction(
  messages: readonly FirstLookMessage[],
  reactionIndex: number,
  afterIndex = -1
): boolean {
  for (let i = afterIndex + 1; i < reactionIndex; i += 1) {
    const m = messages[i];
    if (m.isOperator || hasOwnReaction(m)) continue;
    if (hasQuestionMark(m.text)) return true;
  }
  return false;
}

/** Whether a message carries a voice note or audio clip that a text plan cannot hear. */
export function isVoiceNoteText(text: string): boolean {
  return VOICE_NOTE_RE.test(text.trim());
}

/**
 * The place of the last message that the person dealt with, by an own word (including a photo or
 * sticker) or an own reaction, or -1 when none. In a shared inbox with external messages, an
 * internal comment (`external === false`) does not answer an earlier unsettled external message.
 * An own reaction settles its own message and earlier non-question messages, while leaving any
 * earlier open inbound message with a question mark outside URLs unsettled (`-1` or last own word).
 */
export function dealtWithUpTo(messages: readonly FirstLookMessage[]): number {
  const hasExternal = messages.some((m) => m.external === true);
  let lastOwnWord = -1;
  let settled = -1;
  let hasUnsettledExternal = false;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    const isReact = hasOwnReaction(m);
    if (!hasExternal || m.external !== false) {
      if (m.isOperator) {
        lastOwnWord = i;
        settled = i;
        hasUnsettledExternal = false;
      } else if (isReact) {
        if (!unsettledByOwnReaction(messages, i, lastOwnWord)) {
          settled = i;
          hasUnsettledExternal = false;
        }
      } else if (hasExternal && m.external === true) {
        hasUnsettledExternal = true;
      }
    } else if (!hasUnsettledExternal) {
      if (m.isOperator) {
        lastOwnWord = i;
        settled = i;
      } else if (isReact && !unsettledByOwnReaction(messages, i, lastOwnWord)) {
        settled = i;
      }
    }
  }
  return settled;
}

/**
 * The place of the last message by somebody else that carries an own reaction from the person, or
 * -1 when none. In a shared inbox with external messages, reacting to an internal comment does not
 * settle an unsettled external message.
 */
export function lastOwnReactionIndex(messages: readonly FirstLookMessage[]): number {
  const hasExternal = messages.some((m) => m.external === true);
  if (!hasExternal) {
    return messages.findLastIndex(hasOwnReaction);
  }
  let lastReact = -1;
  let hasUnsettledExternal = false;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    const isReact = hasOwnReaction(m);
    if (m.external !== false) {
      if (m.isOperator || isReact) {
        hasUnsettledExternal = false;
        if (isReact) lastReact = i;
      } else if (m.external === true) {
        hasUnsettledExternal = true;
      }
    } else if (!hasUnsettledExternal && isReact) {
      lastReact = i;
    }
  }
  return lastReact;
}

/**
 * Whether an own emoji answers the message at an index: the one it stands on, and an earlier one
 * without a question mark. Ask it only about messages that the other rules call open, so that an
 * emoji can close what is open and never opens anything again.
 */
export function answeredByOwnReaction(messages: readonly FirstLookMessage[]): (index: number) => boolean {
  const last = lastOwnReactionIndex(messages);
  return (index) => index <= last && (hasOwnReaction(messages[index]) || !hasQuestionMark(messages[index].text));
}

/** Whether any non-operator, non-own-reacted message after `dealtWithUpTo` is a voice note. */
export function hasUnreadVoiceNote(messages: readonly FirstLookMessage[]): boolean {
  const settled = dealtWithUpTo(messages);
  for (let i = settled + 1; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m.isOperator && !hasOwnReaction(m) && isVoiceNoteText(m.text)) return true;
  }
  return false;
}

export type SettledBy = 'operator' | 'reaction' | 'team' | null;

/**
 * Finds the last index settled by exact facts: the operator's own message or reaction (when no
 * earlier open question mark stands before that reaction), or (in a shared inbox) a teammate's
 * public reply to the outside (`external === true`).
 */
export function firstLookSettled(
  messages: readonly FirstLookMessage[],
  isTeam: (sender: string) => boolean,
  isSharedInbox: boolean,
  mentionsOperator: (text: string) => boolean = () => false,
  senderKey: (sender: string) => string = (s) => s.trim().toLowerCase()
): { index: number; by: SettledBy } {
  const hasExternal = messages.some((m) => m.external === true);
  let lastNonReactionSettled = -1;
  let settled = -1;
  let by: SettledBy = null;
  let hasUnsettledExternal = false;
  const unsettledExternalSenders = new Set<string>();
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    const isReact = hasOwnReaction(m);
    const key = senderKey(m.sender);
    const hasPriorOtherExternal = [...unsettledExternalSenders].some((prior) => prior !== key);
    const isTeamPublicReply =
      isSharedInbox &&
      hasUnsettledExternal &&
      hasPriorOtherExternal &&
      !m.isOperator &&
      m.external === true &&
      isTeam(m.sender) &&
      !hasQuestionMark(m.text) &&
      !mentionsOperator(m.text);
    if (!hasExternal || m.external !== false) {
      if (m.isOperator) {
        lastNonReactionSettled = i;
        settled = i;
        by = 'operator';
        hasUnsettledExternal = false;
        unsettledExternalSenders.clear();
      } else if (isTeamPublicReply) {
        lastNonReactionSettled = i;
        settled = i;
        by = 'team';
        hasUnsettledExternal = false;
        unsettledExternalSenders.clear();
      } else if (isReact) {
        if (!unsettledByOwnReaction(messages, i, lastNonReactionSettled)) {
          settled = i;
          by = 'reaction';
          hasUnsettledExternal = false;
          unsettledExternalSenders.clear();
        }
      } else if (hasExternal && m.external === true) {
        hasUnsettledExternal = true;
        unsettledExternalSenders.add(key);
      }
    } else if (!hasUnsettledExternal) {
      if (m.isOperator) {
        lastNonReactionSettled = i;
        settled = i;
        by = 'operator';
      } else if (isReact && !unsettledByOwnReaction(messages, i, lastNonReactionSettled)) {
        settled = i;
        by = 'reaction';
      }
    }
  }
  return { index: settled, by };
}

export interface FirstLookInput {
  channel: string;
  conversationKey?: string | null;
  sourceFile?: string | null;
  tailBlock?: string;
  archiveBackfill?: boolean;
  subjectOverride?: string;
  bodyLooksAutomated?: boolean;
  lastSender: string;
  lastSenderAddress?: string | null;
  lastLine: string;
  isOperatorLast: boolean;
  attentionText?: string;
  messages: readonly FirstLookMessage[];
  operatorNames?: readonly string[];
  teamMemberNames?: readonly string[];
}

export interface FirstLookHelpers {
  archiveBackfill: (file: string, text: string) => boolean;
  isAutomatedSender: (sender: string) => boolean;
  isAutomatedContent: (input: { subject?: string | null; text?: string | null; sender?: string | null }) => boolean;
  isBridgeStubText: (text: string) => boolean;
  isUnparsedSender: (sender: string) => boolean;
  isForOthers: (message: CommsMessage, operatorNames?: string[]) => boolean;
  mentionsOperatorDirectly: (text: string, operatorNames?: string[]) => boolean;
  isClosingAcknowledgment: (text: string, extraFillers?: string[], inAnyLanguage?: boolean) => boolean;
  withdrawalOf: (text: string) => { singular: boolean; topic: string | null } | null;
  isSameMessageSelfWithdrawal: (text: string) => boolean;
  matchesTopic: (askText: string, topic: string) => boolean;
  isDecisionAsk: (text: string) => boolean;
  isTeammate: (sender: string, team: string[]) => boolean;
  senderIdentity: (sender: string) => string;
  stripForwardedAndQuoted: (text: string) => string;
  stripLeadingEmailHeaders: (text: string) => string;
  stripEmailSignOff: (text: string) => string;
}

export interface FirstLookResult {
  direction: CommsItem['direction'];
  state: CommsItem['state'];
  waitReason: CommsWaitReason | null;
  settledBy: SettledBy;
  /** The non-operator messages after the settled point that remain open, oldest first. */
  open: FirstLookMessage[];
}

function cleanTextForRule(channel: string, text: string, helpers: FirstLookHelpers): string {
  if (channel === 'Email') {
    return helpers.stripEmailSignOff(helpers.stripForwardedAndQuoted(helpers.stripLeadingEmailHeaders(text)));
  }
  return helpers.stripForwardedAndQuoted(text);
}

/**
 * Exact first-look turn classification: rests on facts alone (own message, own reaction, or a
 * teammate's public reply in a shared inbox) with the existing non-word-likeness filters on what
 * came after.
 */
export function firstLookClassify(input: FirstLookInput, helpers: FirstLookHelpers): FirstLookResult {
  const { channel } = input;
  if (channel === 'Calls') {
    return { direction: 'inbound', state: 'waiting', waitReason: 'call', settledBy: null, open: [] };
  }
  if (input.archiveBackfill || helpers.archiveBackfill(input.sourceFile ?? '', input.tailBlock ?? '')) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'archive_backfill', settledBy: null, open: [] };
  }

  const operatorNames = [...(input.operatorNames ?? [])];
  const team = [...(input.teamMemberNames ?? [])];
  const isWhatsAppMac = isWhatsAppMacConversation(input.conversationKey);
  const isStub = (text: string) => helpers.isBridgeStubText(text) && !(isWhatsAppMac && isWhatsAppMediaLabel(text));

  if (input.messages.length === 0) {
    const newest = (input.attentionText || input.lastLine).trim();
    if (channel === 'WhatsApp' && isStub(newest)) {
      return { direction: 'inbound', state: 'waiting', waitReason: 'bridge_stub', settledBy: null, open: [] };
    }
    if (input.isOperatorLast || (ALREADY_REPLIED_RE.test(newest) && !/[?？]/.test(newest))) {
      return { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied', settledBy: 'operator', open: [] };
    }
    if (
      helpers.isAutomatedSender(input.lastSender) ||
      helpers.isAutomatedSender(input.lastSenderAddress ?? '') ||
      helpers.isAutomatedContent({
        subject: input.subjectOverride,
        text: channel === 'Email' ? helpers.stripLeadingEmailHeaders(newest) : undefined,
      }) ||
      input.bodyLooksAutomated === true
    ) {
      return { direction: 'inbound', state: 'waiting', waitReason: 'automated', settledBy: null, open: [] };
    }
    if (helpers.isUnparsedSender(input.lastSender)) {
      return { direction: 'inbound', state: 'waiting', waitReason: 'unparsed', settledBy: null, open: [] };
    }
    const cleaned = cleanTextForRule(channel, newest, helpers);
    const fillers = [...operatorNames, input.lastSender.replace(/<[^>]*>/g, ' ')];
    if (
      helpers.withdrawalOf(cleaned) !== null ||
      helpers.isSameMessageSelfWithdrawal(cleaned) ||
      helpers.isClosingAcknowledgment(cleaned, fillers, true)
    ) {
      return { direction: 'inbound', state: 'waiting', waitReason: 'acknowledged', settledBy: null, open: [] };
    }
    return { direction: 'inbound', state: 'needs_reply', waitReason: null, settledBy: null, open: [] };
  }

  const isSharedInbox = channel === 'Missive' || input.messages.some((m) => m.external === true);
  const isTeam = (sender: string) => team.length > 0 && helpers.isTeammate(sender, team);
  const mentionsOp = (text: string) => helpers.mentionsOperatorDirectly(text, operatorNames);
  const { index: settledAt, by: settledBy } = firstLookSettled(
    input.messages,
    isTeam,
    isSharedInbox,
    mentionsOp,
    helpers.senderIdentity
  );
  const indexedTail = input.messages
    .map((message, index) => ({ message, index }))
    .slice(settledAt + 1)
    .filter(({ message }) => !message.isOperator);

  if (indexedTail.length === 0) {
    if (settledBy === 'team') {
      return { direction: 'inbound', state: 'waiting', waitReason: 'handled_by_team', settledBy, open: [] };
    }
    if (settledBy === 'reaction') {
      return { direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted', settledBy, open: [] };
    }
    return { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied', settledBy: 'operator', open: [] };
  }

  const substantive = indexedTail.filter(({ message }) => !isStub(message.text));
  if (substantive.length === 0 && channel === 'WhatsApp') {
    return { direction: 'inbound', state: 'waiting', waitReason: 'bridge_stub', settledBy: null, open: [] };
  }

  const candidates = substantive.length > 0 ? substantive : indexedTail;
  const lastOriginalIndex = input.messages.length - 1;
  const isAutomatedMessage = (m: FirstLookMessage, index: number): boolean => {
    if (helpers.isAutomatedSender(m.sender) || m.automatedEvidence) return true;
    const isExternalScope = channel === 'Email' || (channel === 'Missive' && m.external === true);
    if (index === lastOriginalIndex && helpers.isAutomatedSender(input.lastSenderAddress ?? '')) return true;
    if (index === lastOriginalIndex && input.bodyLooksAutomated === true && (!isSharedInbox || m.external !== false)) return true;
    if (isExternalScope && helpers.isAutomatedContent({
      subject: input.subjectOverride,
      text: channel === 'Email' ? helpers.stripLeadingEmailHeaders(m.text) : undefined,
    })) {
      return true;
    }
    return false;
  };
  const nonAuto = candidates.filter(({ message, index }) => !isAutomatedMessage(message, index));
  if (nonAuto.length === 0) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'automated', settledBy: null, open: [] };
  }

  const parsedSenders = nonAuto.filter(({ message }) => !helpers.isUnparsedSender(message.sender));
  if (parsedSenders.length === 0) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'unparsed', settledBy: null, open: [] };
  }

  if (settledAt < 0 && parsedSenders.length === 1) {
    const only = parsedSenders[0];
    const onlyText = (only.index === lastOriginalIndex && input.attentionText ? input.attentionText : only.message.text).trim();
    if (ALREADY_REPLIED_RE.test(onlyText) && !/[?？]/.test(onlyText)) {
      return { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied', settledBy: 'operator', open: [] };
    }
  }

  const lastSaid = parsedSenders[parsedSenders.length - 1].message;
  const isPutToOperator = (m: FirstLookMessage) =>
    m.speaksTo === 'you' || helpers.mentionsOperatorDirectly(m.keyText ?? m.text, operatorNames);
  if (helpers.isForOthers(lastSaid, operatorNames) && !parsedSenders.some(({ message }) => isPutToOperator(message))) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'for_someone_else', settledBy: null, open: [] };
  }
  const forUs = parsedSenders.filter(({ message }) => !helpers.isForOthers(message, operatorNames));
  if (forUs.length === 0) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'for_someone_else', settledBy: null, open: [] };
  }

  // Apply self-withdrawals within the open tail: a sender can withdraw only their own earlier
  // messages, scoped to the named topic when the withdrawal names one.
  const active: { message: FirstLookMessage; index: number }[] = [];
  for (const entry of forUs) {
    const cleaned = cleanTextForRule(channel, entry.message.text, helpers);
    const withdrawal = helpers.withdrawalOf(cleaned);
    if (withdrawal) {
      const who = helpers.senderIdentity(entry.message.sender);
      const ownedIdx: number[] = [];
      for (let i = 0; i < active.length; i += 1) {
        if (helpers.senderIdentity(active[i].message.sender) === who) ownedIdx.push(i);
      }
      const matchingIdx = withdrawal.topic
        ? ownedIdx.filter((i) => helpers.matchesTopic(cleanTextForRule(channel, active[i].message.text, helpers), withdrawal.topic!))
        : ownedIdx;
      if (withdrawal.singular) {
        const target =
          withdrawal.topic || ownedIdx.length === 1
            ? matchingIdx.at(-1)
            : matchingIdx.findLast((i) => !helpers.isDecisionAsk(active[i].message.text));
        if (target !== undefined) active.splice(target, 1);
      } else {
        for (let k = matchingIdx.length - 1; k >= 0; k -= 1) {
          active.splice(matchingIdx[k], 1);
        }
      }
      continue;
    }
    if (helpers.isSameMessageSelfWithdrawal(cleaned)) {
      continue;
    }
    active.push(entry);
  }
  if (active.length === 0) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'acknowledged', settledBy: null, open: [] };
  }

  const isAck = (entry: { message: FirstLookMessage; index: number }): boolean => {
    const raw = entry.index === lastOriginalIndex && input.attentionText && active.length === 1
      ? input.attentionText
      : entry.message.text;
    const cleaned = cleanTextForRule(channel, raw, helpers);
    const fillers = [...operatorNames, entry.message.sender.replace(/<[^>]*>/g, ' ')];
    return helpers.isClosingAcknowledgment(cleaned, fillers, true);
  };
  const nonAck = active.filter((entry) => !isAck(entry));
  if (nonAck.length === 0) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'acknowledged', settledBy: null, open: [] };
  }

  // Apply own-emoji coverage on what remains open: an own emoji answers its own message and any
  // earlier open message without a question mark, without ever opening anything again.
  const isAnsweredByEmoji = answeredByOwnReaction(input.messages);
  const stillOpen = nonAck.filter(({ index }) => !isAnsweredByEmoji(index));
  if (stillOpen.length === 0) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted', settledBy: 'reaction', open: [] };
  }

  return { direction: 'inbound', state: 'needs_reply', waitReason: null, settledBy: null, open: stillOpen.map(({ message }) => message) };
}
