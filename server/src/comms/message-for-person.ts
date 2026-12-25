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
import { allItems } from '../asks/laid.js';
import { sameStart, sameWords } from '../collectors/masked-words.js';
import { normalizeCommsChannel, type Store } from '../db.js';
import { extractDecisionProgress } from '../services/decisions.js';

export { READ_DRAFT_PREFIX };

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
    normalizeCommsChannel(message.via?.trim() || 'Other').toLowerCase(),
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
    if (wantedSingle && !isChannelName) {
      // Count exact display-name and given-name matches together for a single word ("Mira" vs "Mira Vale").
      tiers.push(
        (person) =>
          fold(commsDisplayName(person.name)) === wantedDisplay ||
          (person.kind === 'person' && givenNameOf(person.name) === wantedSingle)
      );
    } else if (wantedDisplay) {
      tiers.push((person) => fold(commsDisplayName(person.name)) === wantedDisplay);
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

/** Whether a draft's channel matches a brought message's `via` channel, when `via` is given. */
export function channelCompatible(draftChannel: string, via: string | null): boolean {
  const wanted = via?.trim() ?? '';
  if (!wanted) return true;
  const draft = draftChannel.trim();
  if (!draft) return false;
  if (draft.toLowerCase() === wanted.toLowerCase()) return true;
  if (normalizeCommsChannel(draft).toLowerCase() === normalizeCommsChannel(wanted).toLowerCase()) return true;
  const wantedGroup = normalizeChannelGroup(wanted);
  return wantedGroup !== 'Other' && normalizeChannelGroup(draft) === wantedGroup;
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
      contactCompatible(d.contact, message.to) &&
      channelCompatible(d.channel, message.via)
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
        contactCompatible(d.contact, message.to) &&
        channelCompatible(d.channel, message.via)
    ) ?? null
  );
}

/**
 * Resolves the `(contact, subject, channel)` stored in SQLite for a `draft_read_*` row.
 * Copies contact details from a Comms chat ONLY when that chat belongs to the card's exact same group
 * (and reads directly from the stored same-group row when present, so cross-group merged person names
 * or another group's email/channel are never persisted under this card's group).
 */
function resolveReadDraftContact(
  store: Store,
  card: Pick<InboxCard, 'workspace' | 'groupId'>,
  brought: Pick<Brought, 'to' | 'via'>,
  people: readonly CommsPerson[],
  contactEmailOf?: (itemId: string) => string | null
): { contact: string; subject: string; channel: string } {
  const cardGroup = card.groupId ?? null;
  const chat = findCommsForMessage(brought.to, brought.via, people, {
    workspace: card.workspace,
    groupId: cardGroup,
    contactEmailOf,
  });
  const sameGroupChat = chat && (chat.conversation.groupId ?? null) === cardGroup ? chat : null;
  let contact: string;
  let channel: string;
  if (sameGroupChat) {
    const matchedRow = store.getCommsById(sameGroupChat.commsId);
    if (matchedRow) {
      if ((matchedRow.groupId ?? null) === cardGroup) {
        const display = commsDisplayName(matchedRow.contact);
        const email = contactEmailOfItem(matchedRow);
        contact = !commsFullName(display) && email && !emailAddressIn(display) ? `${display} <${email}>` : display;
        channel = normalizeCommsChannel(brought.via?.trim() || matchedRow.channel || 'Other');
      } else {
        contact = brought.to?.trim() || 'Recipient';
        channel = normalizeCommsChannel(brought.via?.trim() || 'Other');
      }
    } else {
      const chatEmail = contactEmailOf?.(sameGroupChat.commsId) ?? null;
      contact =
        !commsFullName(sameGroupChat.person.name) && chatEmail && !emailAddressIn(sameGroupChat.person.name)
          ? `${sameGroupChat.person.name} <${chatEmail}>`
          : sameGroupChat.person.name;
      channel = normalizeCommsChannel(brought.via?.trim() || sameGroupChat.conversation.channel || 'Other');
    }
  } else {
    contact = brought.to?.trim() || 'Recipient';
    channel = normalizeCommsChannel(brought.via?.trim() || 'Other');
  }
  return { contact, subject: `Draft reply for ${contact}`, channel };
}

/**
 * Ensures every unanswered plan-read message to a person on open/snoozed cards has one shared `outbound_draft`
 * row in Comms (reusing an existing `DRAFT_BLOCK` draft when present, otherwise filing one `draft_read_` row),
 * refreshes stored `(contact, subject, channel)` on `draft_read_` rows when group membership or visibility changes,
 * and archives any `draft_read_` row no longer referenced by an open/snoozed card item.
 */
export function syncBroughtDrafts(
  store: Store,
  cards: readonly InboxCard[],
  peopleOrGetter: readonly CommsPerson[] | ((card: InboxCard) => readonly CommsPerson[]),
  contactEmailOf?: (itemId: string) => string | null,
  options?: { canCreate?: (card: InboxCard) => boolean }
): boolean {
  const activeReadDraftIds = new Set<string>();
  const draftsByThread = new Map<string, CommsItem[]>();
  const getPeople = (card: InboxCard): readonly CommsPerson[] =>
    typeof peopleOrGetter === 'function' ? peopleOrGetter(card) : peopleOrGetter;
  const threadDraftsOf = (threadId: string): CommsItem[] => {
    let list = draftsByThread.get(threadId);
    if (!list) {
      list = store.threadDrafts(threadId);
      draftsByThread.set(threadId, list);
    }
    return list;
  };

  let created = 0;
  let updated = 0;
  for (const card of cards) {
    if ((card.status !== 'open' && card.status !== 'snoozed') || !card.threadId) continue;
    const items = allItems(card);
    if (!items.some((item) => item.reading?.brings.some((b) => b.what === 'message'))) continue;
    const progress = extractDecisionProgress(card);
    const mayCreate = options?.canCreate ? options.canCreate(card) : true;
    for (let i = 0; i < items.length; i += 1) {
      if (progress.items[i]) continue;
      const brings = items[i]?.reading?.brings;
      if (!brings?.length) continue;
      for (const brought of brings) {
        if (brought.what !== 'message' || !brought.text.trim()) continue;
        const existing = findDraftForMessage(card, brought, threadDraftsOf(card.threadId));
        if (existing) {
          if (existing.id.startsWith(READ_DRAFT_PREFIX) && existing.state === 'pending_review' && !store.isDraftAway(existing.id)) {
            activeReadDraftIds.add(existing.id);
            const resolved = resolveReadDraftContact(store, card, brought, getPeople(card), contactEmailOf);
            if (
              existing.contact !== resolved.contact ||
              existing.subject !== resolved.subject ||
              existing.channel !== resolved.channel
            ) {
              store.updateReadDraftContact(existing.id, resolved.contact, resolved.subject, resolved.channel);
              existing.contact = resolved.contact;
              existing.subject = resolved.subject;
              existing.channel = resolved.channel;
              updated += 1;
            }
          }
          continue;
        }
        if (!mayCreate) continue;
        const id = readDraftId(card.threadId, card.askMessageId ?? null, brought);
        if (store.isDraftAway(id)) continue;
        const { contact, subject, channel } = resolveReadDraftContact(store, card, brought, getPeople(card), contactEmailOf);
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
          subject,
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
        created += 1;
      }
    }
  }

  const archived = store.retireUnreferencedReadDrafts(activeReadDraftIds);

  // Refresh settled (approved/archived) draft_read_ rows as well so a thread moved out of a hidden group
  // never leaves another group's contact name, email, or channel visible in Comms or People.
  const settledReadDrafts = store.listSettledReadDrafts();
  if (settledReadDrafts.length > 0) {
    const cardsByThread = new Map<string, InboxCard[]>();
    for (const draft of settledReadDrafts) {
      if (!draft.threadId) continue;
      let threadCards = cardsByThread.get(draft.threadId);
      if (!threadCards) {
        threadCards = store.listCardsByThread(draft.threadId);
        cardsByThread.set(draft.threadId, threadCards);
      }
      let matched: { card: InboxCard; brought: Brought } | null = null;
      for (const card of threadCards) {
        for (const item of allItems(card)) {
          for (const brought of item.reading?.brings ?? []) {
            if (brought.what !== 'message' || !brought.text.trim()) continue;
            if (readDraftId(draft.threadId, card.askMessageId ?? null, brought) === draft.id) {
              matched = { card, brought };
              break;
            }
          }
          if (matched) break;
        }
        if (matched) break;
      }
      if (!matched) continue;
      const scopedCard: InboxCard = { ...matched.card, groupId: draft.groupId ?? null };
      const resolved = resolveReadDraftContact(store, scopedCard, matched.brought, getPeople(scopedCard), contactEmailOf);
      if (
        draft.contact !== resolved.contact ||
        draft.subject !== resolved.subject ||
        draft.channel !== resolved.channel
      ) {
        store.updateReadDraftContact(draft.id, resolved.contact, resolved.subject, resolved.channel);
        updated += 1;
      }
    }
  }

  return created > 0 || updated > 0 || archived > 0;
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

  const enrichCard = (card: InboxCard): InboxCard => {
    const sourceItems = allItems(card);
    let nextCard = card;
    if (sourceItems.some((item) => item.reading?.brings.some((b) => b.what === 'message'))) {
      const scope: CommsMatchScope = { workspace: card.workspace, groupId: card.groupId ?? null, contactEmailOf };
      let cardChanged = false;
      const items = sourceItems.map((item) => {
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
      if (cardChanged) nextCard = { ...nextCard, items };
    }
    if (nextCard.request?.ask || nextCard.request?.closedAsk) {
      const ask = nextCard.request.ask ? enrichCard(nextCard.request.ask) : undefined;
      const closedAsk = nextCard.request.closedAsk ? enrichCard(nextCard.request.closedAsk) : undefined;
      if (ask !== nextCard.request.ask || closedAsk !== nextCard.request.closedAsk) {
        nextCard = {
          ...nextCard,
          request: {
            ...nextCard.request,
            ...(ask !== undefined ? { ask } : {}),
            ...(closedAsk !== undefined ? { closedAsk } : {}),
          },
        };
      }
    }
    return nextCard;
  };

  let anyChanged = false;
  const next = cards.map((card) => {
    const enriched = enrichCard(card);
    if (enriched !== card) anyChanged = true;
    return enriched;
  });
  return anyChanged ? next : cards;
}

/** Extracts the contact email address from a CommsItem (its contact field or linked recipient). */
export function contactEmailOfItem(item: Pick<CommsItem, 'contact' | 'linkedReply'> | undefined): string | null {
  if (!item) return null;
  return emailAddressIn(item.contact) ?? emailAddressIn(item.linkedReply?.recipient ?? '');
}
