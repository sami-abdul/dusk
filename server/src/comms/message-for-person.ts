import crypto from 'node:crypto';
import {
  commsDisplayName,
  commsFullName,
  emailAddressIn,
  normalizeChannelGroup,
  spokenName,
  type Brought,
  type CommsItem,
  type CommsPerson,
  type CommsPersonConversation,
  type InboxCard,
} from '@dusk/shared';
import { READ_DRAFT_PREFIX } from '@dusk/shared/drafts';
import { sameStart, sameWords } from '../collectors/masked-words.js';
import type { Store } from '../db.js';
import { extractDecisionProgress } from '../services/decisions.js';

export { READ_DRAFT_PREFIX };

function normalizeChannel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Unknown';
  const low = trimmed.toLowerCase();
  if (low === 'email' || low === 'mail' || low.includes('zoho') || low.includes('gmail')) return 'Email';
  if (low === 'whatsapp' || low.includes('whatsapp')) return 'WhatsApp';
  if (low === 'missive' || low.includes('missive')) return 'Missive';
  if (low === 'call' || low === 'calls' || low.includes('fathom')) return 'Calls';
  if (low === 'slack') return 'Slack';
  return trimmed;
}

const fold = (value: string): string =>
  value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

const normText = (value: string): string => value.replace(/\r\n/g, '\n').trim().replace(/\s+/g, ' ');

const firstWord = (value: string): string | null => {
  const words = fold(value).split(' ').filter(Boolean);
  return words.length === 1 ? words[0] : null;
};

const givenNameOf = (personName: string): string | null => {
  const spoken = spokenName(personName);
  if (!spoken) return null;
  const words = fold(spoken).split(' ').filter(Boolean);
  return words[0] ?? null;
};

/** Deterministic Comms draft ID for a plan-read message to a person on a specific ask. */
export function readDraftId(
  threadId: string,
  askMessageId: string | null | undefined,
  message: Pick<Brought, 'to' | 'via' | 'text' | 'messageId'>
): string {
  const key = [
    threadId,
    askMessageId ?? '',
    message.messageId,
    fold(message.to ?? ''),
    normalizeChannel(message.via?.trim() || 'Other').toLowerCase(),
    normText(message.text),
  ].join('\n');
  return READ_DRAFT_PREFIX + crypto.createHash('sha1').update(key).digest('hex').slice(0, 20);
}

/** Whether `conv` is a live (non-archived) chat matching `via`, when `via` names a channel. */
function chatMatchesChannel(conv: CommsPersonConversation, via: string | null): boolean {
  if (conv.kind !== 'chat' || conv.archived) return false;
  if (!via?.trim()) return true;
  const wantedLow = via.trim().toLowerCase();
  if (conv.channel.trim().toLowerCase() === wantedLow) return true;
  const wantedGroup = normalizeChannelGroup(via);
  return wantedGroup !== 'Other' && conv.channelGroup === wantedGroup;
}

function newestChat(
  person: CommsPerson,
  via: string | null,
  groupId: string | null
): CommsPersonConversation | null {
  const inScope = groupId
    ? person.conversations.filter((conv) => (conv.groupId ?? null) === groupId)
    : person.conversations;
  const chats = inScope.filter((conv) => chatMatchesChannel(conv, via));
  if (chats.length === 0) return null;
  return chats.slice().sort((a, b) => (Date.parse(b.lastActivityAt ?? '') || 0) - (Date.parse(a.lastActivityAt ?? '') || 0))[0]!;
}

export interface MatchedCommsChat {
  commsId: string;
  person: CommsPerson;
  conversation: CommsPersonConversation;
}

export interface CommsMatchScope {
  workspace: string;
  groupId: string | null;
  /** Optional lookup returning the contact email address of a stored Comms conversation item. */
  contactEmailOf?: (itemId: string) => string | null;
}

/**
 * Finds the unambiguous non-archived Comms chat conversation for a message to `to` (optionally on `via`).
 * Prefers matches inside the card's group, then its workspace. Never guesses when a name matches several people,
 * and returns null when Comms knows the recipient only on another channel or only as an archived chat.
 */
export function findCommsForMessage(
  to: string | null,
  via: string | null,
  people: readonly CommsPerson[],
  scope: CommsMatchScope
): MatchedCommsChat | null {
  const rawTo = to?.trim() ?? '';
  if (!rawTo) return null;

  const hasLiveChat = (person: CommsPerson, groupId: string | null) =>
    person.conversations.some((conv) => conv.kind === 'chat' && !conv.archived && (!groupId || (conv.groupId ?? null) === groupId));

  const wantedEmail = emailAddressIn(rawTo);
  const wantedFull = commsFullName(rawTo);
  const wantedDisplay = fold(commsDisplayName(rawTo));
  const wantedSingle = firstWord(spokenName(rawTo) ?? '');
  const isChannelName = rawTo.startsWith('#');

  const personHasEmail = (person: CommsPerson, email: string): boolean => {
    if (emailAddressIn(person.name) === email) return true;
    if (!scope.contactEmailOf) return false;
    return person.conversations.some((conv) => conv.kind === 'chat' && !conv.archived && scope.contactEmailOf!(conv.itemId) === email);
  };

  const search = (
    candidates: readonly CommsPerson[],
    groupId: string | null
  ): MatchedCommsChat | 'ambiguous' | 'no_channel' | null => {
    if (candidates.length === 0) return null;
    const tiers: Array<(person: CommsPerson) => boolean> = [];
    if (wantedEmail) {
      tiers.push((person) => person.kind === 'person' && personHasEmail(person, wantedEmail));
    }
    if (wantedFull) {
      tiers.push((person) => person.kind === 'person' && commsFullName(person.name) === wantedFull);
    }
    if (wantedDisplay) {
      tiers.push((person) => fold(commsDisplayName(person.name)) === wantedDisplay);
    }
    if (wantedSingle && !isChannelName) {
      tiers.push((person) => person.kind === 'person' && givenNameOf(person.name) === wantedSingle);
    }

    for (const matches of tiers) {
      const found = candidates.filter(matches);
      if (found.length === 0) continue;
      if (found.length === 1) {
        const conversation = newestChat(found[0], via, groupId) ?? (groupId ? newestChat(found[0], via, null) : null);
        return conversation ? { commsId: conversation.itemId, person: found[0], conversation } : 'no_channel';
      }
      // Multiple people share this name: only resolve if `via` narrows them to a single person with a live chat on that channel.
      if (via?.trim()) {
        const narrowed = found
          .map((person) => ({ person, conversation: newestChat(person, via, groupId) }))
          .filter((entry): entry is { person: CommsPerson; conversation: CommsPersonConversation } => entry.conversation !== null);
        if (narrowed.length === 1) {
          return { commsId: narrowed[0].conversation.itemId, person: narrowed[0].person, conversation: narrowed[0].conversation };
        }
      }
      return 'ambiguous';
    }
    return null;
  };

  if (scope.groupId) {
    const inGroup = people.filter((person) => hasLiveChat(person, scope.groupId));
    const hit = search(inGroup, scope.groupId);
    if (hit === 'ambiguous' || hit === 'no_channel') return null;
    if (hit) return hit;
  }

  const inWorkspace = people.filter(
    (person) => (!scope.workspace || person.workspace === scope.workspace) && hasLiveChat(person, null)
  );
  const hit = search(inWorkspace, null);
  return hit === 'ambiguous' || hit === 'no_channel' ? null : hit;
}

/** Whether a draft's contact is compatible with a brought message's `to` recipient. */
export function contactCompatible(draftContact: string, to: string | null): boolean {
  if (!to?.trim()) return true;
  const draftEmail = emailAddressIn(draftContact);
  const toEmail = emailAddressIn(to);
  if (draftEmail && toEmail) return draftEmail === toEmail;
  const draftDisplay = fold(commsDisplayName(draftContact));
  const toDisplay = fold(commsDisplayName(to));
  if (draftDisplay === toDisplay) return true;
  const draftFull = commsFullName(draftContact);
  const toFull = commsFullName(to);
  if (draftFull && toFull) return draftFull === toFull;
  const draftGiven = givenNameOf(draftContact);
  const toSingle = firstWord(spokenName(to) ?? '');
  if (draftGiven && toSingle && draftGiven === toSingle) return true;
  const toGiven = givenNameOf(to);
  const draftSingle = firstWord(spokenName(draftContact) ?? '');
  return Boolean(toGiven && draftSingle && toGiven === draftSingle);
}

const withoutHidden = (value: string): string => value.replace(/[\u00ad\u200b\u202a-\u202e\u2060-\u2069\ufeff]/g, '');

/** Whether a Comms draft holds the same text as a brought message. */
const textMatches = (draftText: string, messageText: string): boolean => {
  const a = withoutHidden(draftText);
  const b = withoutHidden(messageText);
  return sameWords(a, b) || sameStart(a, b);
};

/**
 * Whether an already-approved draft belongs to an earlier ask rather than this newer card asking again.
 * A draft confirmed before `card.askCreatedAt` on a different ask message must not block or satisfy a later ask.
 */
function isApprovedForEarlierAsk(
  draft: Pick<CommsItem, 'state' | 'sourceMessageId' | 'updatedAt'>,
  card: Partial<Pick<InboxCard, 'askMessageId' | 'askCreatedAt'>>
): boolean {
  if (draft.state !== 'approved') return false;
  if (card.askMessageId && draft.sourceMessageId === card.askMessageId) return false;
  const approvedMs = Date.parse(draft.updatedAt);
  const askedMs = Date.parse(card.askCreatedAt ?? '');
  return Number.isFinite(approvedMs) && Number.isFinite(askedMs) && approvedMs < askedMs;
}

/**
 * Finds the existing Comms `outbound_draft` row for a plan-read message to a person, if one already exists
 * (either from a `**Draft for ...**` block or an earlier `draft_read_` row for the same ask).
 */
export function findDraftForMessage(
  card: Pick<InboxCard, 'threadId'> & Partial<Pick<InboxCard, 'askMessageId' | 'askCreatedAt'>>,
  message: Pick<Brought, 'to' | 'via' | 'text' | 'messageId'>,
  drafts: readonly CommsItem[]
): CommsItem | null {
  if (!card.threadId || !message.text.trim()) return null;
  const threadDrafts = drafts.filter((d) => d.direction === 'outbound_draft' && d.threadId === card.threadId);
  if (threadDrafts.length === 0) return null;

  // Prefer a real DRAFT_BLOCK draft from the same message first so it always wins over a generated draft_read_ row,
  // unless it was already confirmed for an earlier ask before this card was asked.
  const sameMessage = threadDrafts.filter((d) => d.sourceMessageId === message.messageId);
  const byBlock = sameMessage.find(
    (d) =>
      !d.id.startsWith(READ_DRAFT_PREFIX) &&
      !isApprovedForEarlierAsk(d, card) &&
      textMatches(d.fullText, message.text) &&
      contactCompatible(d.contact, message.to)
  );
  if (byBlock) return byBlock;

  const exactId = readDraftId(card.threadId, card.askMessageId ?? null, message);
  const byId = threadDrafts.find((d) => d.id === exactId);
  if (byId) return byId;

  const legacy = threadDrafts.filter((d) => !d.id.startsWith(READ_DRAFT_PREFIX) && !d.sourceMessageId);
  return (
    legacy.find(
      (d) =>
        !isApprovedForEarlierAsk(d, card) &&
        sameWords(withoutHidden(d.fullText), withoutHidden(message.text)) &&
        contactCompatible(d.contact, message.to)
    ) ?? null
  );
}

/**
 * Collects every brought-message draft ID referenced by an open card's unanswered items.
 * Resolves existing drafts from `draftsForThread` when `brought.draftId` is not yet attached.
 */
export function broughtDraftIdsForCard(
  card: Pick<InboxCard, 'threadId' | 'askMessageId' | 'items' | 'metadata'> & Partial<Pick<InboxCard, 'askCreatedAt'>>,
  draftsForThread?: (threadId: string) => readonly CommsItem[]
): string[] {
  if (!card.threadId || !card.items?.length) return [];
  const progress = extractDecisionProgress(card);
  const ids = new Set<string>();
  let drafts: readonly CommsItem[] | null = null;
  for (let i = 0; i < card.items.length; i += 1) {
    if (progress.items[i]) continue;
    const brings = card.items[i]?.reading?.brings;
    if (!brings?.length) continue;
    for (const brought of brings) {
      if (brought.what !== 'message') continue;
      if (brought.draftId) {
        ids.add(brought.draftId);
        continue;
      }
      if (draftsForThread) {
        drafts ??= draftsForThread(card.threadId);
        const matched = findDraftForMessage(card, brought, drafts);
        if (matched) ids.add(matched.id);
      }
    }
  }
  return [...ids];
}

/**
 * Ensures every unanswered plan-read message to a person on open/snoozed cards has one shared `outbound_draft`
 * row in Comms (reusing an existing `DRAFT_BLOCK` draft when present, otherwise filing one `draft_read_` row),
 * and archives any `draft_read_` row no longer referenced by an open/snoozed card item.
 */
export function syncBroughtDrafts(
  store: Store,
  cards: readonly InboxCard[],
  peopleOrGetter: readonly CommsPerson[] | (() => readonly CommsPerson[]),
  contactEmailOf?: (itemId: string) => string | null
): void {
  const activeReadDraftIds = new Set<string>();
  const draftsByThread = new Map<string, CommsItem[]>();
  let cachedPeople: readonly CommsPerson[] | null = typeof peopleOrGetter === 'function' ? null : peopleOrGetter;
  const getPeople = (): readonly CommsPerson[] => {
    if (!cachedPeople) cachedPeople = (peopleOrGetter as () => readonly CommsPerson[])();
    return cachedPeople;
  };
  const threadDraftsOf = (threadId: string): CommsItem[] => {
    let list = draftsByThread.get(threadId);
    if (!list) {
      list = store.threadDrafts(threadId);
      draftsByThread.set(threadId, list);
    }
    return list;
  };

  for (const card of cards) {
    if ((card.status !== 'open' && card.status !== 'snoozed') || !card.threadId) continue;
    if (!card.items?.some((item) => item.reading?.brings.some((b) => b.what === 'message'))) continue;
    const progress = extractDecisionProgress(card);
    for (let i = 0; i < card.items.length; i += 1) {
      if (progress.items[i]) continue;
      const brings = card.items[i]?.reading?.brings;
      if (!brings?.length) continue;
      for (const brought of brings) {
        if (brought.what !== 'message' || !brought.text.trim()) continue;
        const existing = findDraftForMessage(card, brought, threadDraftsOf(card.threadId));
        if (existing) {
          if (existing.id.startsWith(READ_DRAFT_PREFIX)) {
            if (!store.isDraftAway(existing.id)) {
              if (existing.state === 'archived' && !store.isReadDraftArchivedByOperator(existing.id)) {
                store.updateCommsState(existing.id, 'pending_review');
                existing.state = 'pending_review';
              }
              activeReadDraftIds.add(existing.id);
            }
          }
          continue;
        }
        const id = readDraftId(card.threadId, card.askMessageId ?? null, brought);
        if (store.isDraftAway(id)) continue;
        const chat = findCommsForMessage(brought.to, brought.via, getPeople(), {
          workspace: card.workspace,
          groupId: card.groupId ?? null,
          contactEmailOf,
        });
        const chatEmail = chat ? contactEmailOf?.(chat.commsId) ?? null : null;
        const contact = chat
          ? !commsFullName(chat.person.name) && chatEmail && !emailAddressIn(chat.person.name)
            ? `${chat.person.name} <${chatEmail}>`
            : chat.person.name
          : brought.to?.trim() || 'Recipient';
        const channel = normalizeChannel(brought.via?.trim() || chat?.conversation.channel || 'Other');
        const createdAt = brought.writtenAt ?? card.askCreatedAt;
        const draft: CommsItem = {
          id,
          workspace: card.workspace,
          groupId: card.groupId ?? null,
          channel,
          direction: 'outbound_draft',
          state: 'pending_review',
          sourceMessageId: brought.messageId,
          contact,
          subject: `Draft reply for ${contact}`,
          preview: brought.text.trim().slice(0, 220),
          fullText: brought.text,
          sourceFile: null,
          threadId: card.threadId,
          threadLink: card.threadLink,
          createdAt,
          updatedAt: createdAt,
        };
        store.upsertCommsItem(draft);
        threadDraftsOf(card.threadId).push(draft);
        activeReadDraftIds.add(id);
      }
    }
  }

  store.retireUnreferencedReadDrafts(activeReadDraftIds);
}

/**
 * Pure, read-only enrichment for snapshots: populates `commsId` ("Open the chat") and `draftId`
 * (the shared Comms draft) on every brought message item of a card without mutating SQLite.
 */
export function attachMessageLinks(
  cards: readonly InboxCard[],
  peopleOrGetter: readonly CommsPerson[] | (() => readonly CommsPerson[]),
  draftsForThread: (threadId: string) => readonly CommsItem[],
  contactEmailOf?: (itemId: string) => string | null
): readonly InboxCard[] {
  const draftsByThread = new Map<string, readonly CommsItem[]>();
  let cachedPeople: readonly CommsPerson[] | null = typeof peopleOrGetter === 'function' ? null : peopleOrGetter;
  const getPeople = (): readonly CommsPerson[] => {
    if (!cachedPeople) cachedPeople = (peopleOrGetter as () => readonly CommsPerson[])();
    return cachedPeople;
  };
  const getDrafts = (threadId: string): readonly CommsItem[] => {
    let list = draftsByThread.get(threadId);
    if (!list) {
      list = draftsForThread(threadId);
      draftsByThread.set(threadId, list);
    }
    return list;
  };

  let anyChanged = false;
  const next = cards.map((card) => {
    const hasMessage = Boolean(card.items?.some((item) => item.reading?.brings.some((b) => b.what === 'message')));
    if (!hasMessage) return card;
    const scope: CommsMatchScope = { workspace: card.workspace, groupId: card.groupId ?? null, contactEmailOf };
    let cardChanged = false;
    const items = card.items.map((item) => {
      const reading = item.reading;
      if (!reading?.brings.some((b) => b.what === 'message')) return item;
      let itemChanged = false;
      const brings = reading.brings.map((brought) => {
        if (brought.what !== 'message') return brought;
        const commsId = brought.commsId !== undefined
          ? brought.commsId
          : findCommsForMessage(brought.to, brought.via, getPeople(), scope)?.commsId ?? null;
        const draftId = brought.draftId !== undefined
          ? brought.draftId
          : card.threadId
            ? findDraftForMessage(card, brought, getDrafts(card.threadId))?.id ?? null
            : null;
        if (commsId === brought.commsId && draftId === brought.draftId) return brought;
        itemChanged = true;
        return { ...brought, commsId, draftId };
      });
      if (!itemChanged) return item;
      cardChanged = true;
      return { ...item, reading: { ...reading, brings } };
    });
    if (cardChanged) {
      anyChanged = true;
      return { ...card, items };
    }
    return card;
  });
  return anyChanged ? next : cards;
}

/** Extracts the contact email address from a CommsItem (its contact field or linked recipient). */
export function contactEmailOfItem(item: Pick<CommsItem, 'contact' | 'linkedReply'> | undefined): string | null {
  if (!item) return null;
  return emailAddressIn(item.contact) ?? emailAddressIn(item.linkedReply?.recipient ?? '');
}
