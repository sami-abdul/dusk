import type { DraftLaterActivity } from '@dusk/shared';
import { isWhatsAppMacConversation } from '@dusk/shared/whatsapp';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  ExternalLink,
  Mail,
  MessageCircle,
  MessageSquare,
  Phone,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import { ChatThread } from '@/components/chat/ChatThread';
import { DraftEditor } from '@/components/chat/DraftEditor';
import type { ChatMessage } from '@/components/chat/grouping';
import { JumpToLatest } from '@/components/chat/JumpToLatest';
import { LinkedReply } from '@/components/composer/LinkedReply';
import { DraftConfirmBar } from '@/components/composer/DraftConfirmBar';
import { LaterActivityNotice } from '@/components/composer/LaterActivityNotice';
import { WhatsAppReplyBox } from '@/components/whatsapp/WhatsAppReplyBox';
import { safeT3Link } from '@/components/inbox/SecretRequestBanner';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { FluidLabel } from '@/components/FluidLabel';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { InputMessage } from '@/components/ui/input-message';
import { MessageScroller, MessageScrollerContent } from '@/components/ui/message-scroller';
import { Tabs, TabsItem } from '@/components/ui/tabs';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { ApiError, api, formatLocalTime, formatRelativeTime } from '@/lib/api';
import {
  commsPreviewLine,
  commsSubjectLine,
  countWaitingOnOperator,
  describeCommsAttention,
  isPendingDraft,
  isWaitingOnOperator,
  normalizeChannelGroup,
  type CommsChannelGroup,
} from '@/lib/comms';
import {
  clearScopedDraft,
  readScopedDraft,
  scopedDraftKey,
  sha256Hex,
  simpleTextHash,
  writeScopedDraft,
} from '@/lib/draft-store';
import {
  ensureShortcutGuardInstalled,
  notifyEditableContainerUnmounting,
} from '@/lib/shortcut-guard';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

function normalizeDraftContact(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function draftLinkKey(threadId: string, contact: string | null | undefined): string {
  return `${threadId}::${normalizeDraftContact(contact)}`;
}

export interface UncertainCommsRevision {
  commsId: string;
  workspace: string;
  bodyHash: string;
  note: string;
  text: string;
  storageKey: string;
  clientRequestId: string;
  detail: string;
  duplicateConflict: boolean;
}

const UNCERTAIN_REVISION_PREFIX = 'ci.commsUncertainRev.';
const commsRequestIdMemory = new Map<string, string>();
const uncertainRevisionMemory = new Map<string, UncertainCommsRevision>();

export function commsUncertainRevisionStorageKey(workspaceId: string, commsId: string): string {
  return `${UNCERTAIN_REVISION_PREFIX}${workspaceId}::${commsId}`;
}

export function writeUncertainCommsRevision(record: UncertainCommsRevision): void {
  const key = commsUncertainRevisionStorageKey(record.workspace, record.commsId);
  const normalized: UncertainCommsRevision = {
    ...record,
    note: record.note,
    text: record.text || record.note,
  };
  uncertainRevisionMemory.set(key, normalized);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(key, JSON.stringify(normalized));
    }
  } catch {
    // Keep in-memory fallback when sessionStorage is unavailable.
  }
}

export function clearUncertainCommsRevision(workspaceId: string, commsId: string): void {
  const key = commsUncertainRevisionStorageKey(workspaceId, commsId);
  uncertainRevisionMemory.delete(key);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage restrictions
  }
}

export function readUncertainCommsRevision(
  workspaceId: string,
  commsId: string,
  currentBodyHash: string,
  isPending = true
): UncertainCommsRevision | null {
  if (!workspaceId || !commsId) return null;
  if (!isPending) {
    clearUncertainCommsRevision(workspaceId, commsId);
    return null;
  }
  const key = commsUncertainRevisionStorageKey(workspaceId, commsId);
  let parsed: UncertainCommsRevision | null = null;
  let readFromStorage = false;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      readFromStorage = true;
      const raw = window.sessionStorage.getItem(key);
      if (raw) {
        const candidate = JSON.parse(raw) as Partial<UncertainCommsRevision> | null;
        const note =
          typeof candidate?.note === 'string'
            ? candidate.note
            : typeof candidate?.text === 'string'
              ? candidate.text
              : null;
        if (
          candidate &&
          typeof candidate === 'object' &&
          typeof candidate.clientRequestId === 'string' &&
          typeof candidate.detail === 'string' &&
          typeof candidate.bodyHash === 'string' &&
          note !== null &&
          note.trim().length > 0
        ) {
          parsed = {
            commsId: typeof candidate.commsId === 'string' ? candidate.commsId : commsId,
            workspace: typeof candidate.workspace === 'string' ? candidate.workspace : workspaceId,
            bodyHash: candidate.bodyHash,
            note,
            text: typeof candidate.text === 'string' ? candidate.text : note,
            storageKey:
              typeof candidate.storageKey === 'string'
                ? candidate.storageKey
                : commsRevisionRequestStorageKey(commsId, candidate.bodyHash, note.trim()),
            clientRequestId: candidate.clientRequestId,
            detail: candidate.detail,
            duplicateConflict: Boolean(candidate.duplicateConflict),
          };
          uncertainRevisionMemory.set(key, parsed);
        } else {
          window.sessionStorage.removeItem(key);
          uncertainRevisionMemory.delete(key);
        }
      } else {
        uncertainRevisionMemory.delete(key);
      }
    }
  } catch {
    readFromStorage = false;
  }
  if (!readFromStorage) {
    parsed = uncertainRevisionMemory.get(key) ?? null;
  }
  if (!parsed) return null;
  if (parsed.bodyHash !== currentBodyHash) {
    clearUncertainCommsRevision(workspaceId, commsId);
    return null;
  }
  return parsed;
}

export function pruneStaleUncertainCommsRevisions(items: CommsItem[]): void {
  for (const item of items) {
    const key = commsUncertainRevisionStorageKey(item.workspace, item.id);
    let hasStored = uncertainRevisionMemory.has(key);
    if (!hasStored) {
      try {
        hasStored =
          typeof window !== 'undefined' &&
          Boolean(window.sessionStorage) &&
          window.sessionStorage.getItem(key) !== null;
      } catch {
        hasStored = false;
      }
    }
    if (!hasStored) continue;
    readUncertainCommsRevision(item.workspace, item.id, sha256Hex(item.fullText), isPendingDraft(item));
  }
}

export function commsRevisionRequestStorageKey(
  commsId: string,
  bodyHash: string,
  trimmedNote: string
): string {
  return `ci.commsRev.${commsId}.${bodyHash}.${sha256Hex(trimmedNote).slice(0, 12)}`;
}

export function readOrCreateCommsRequestId(storageKey: string, prefix: string): string {
  const mem = commsRequestIdMemory.get(storageKey);
  if (mem) return mem;
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing) {
      commsRequestIdMemory.set(storageKey, existing);
      return existing;
    }
    const next = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    commsRequestIdMemory.set(storageKey, next);
    window.sessionStorage.setItem(storageKey, next);
    return next;
  } catch {
    const next = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    commsRequestIdMemory.set(storageKey, next);
    return next;
  }
}

export function clearCommsRequestId(storageKey: string): void {
  commsRequestIdMemory.delete(storageKey);
  try {
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // ignore
  }
}

export function clearAllCommsRequestIds(): void {
  commsRequestIdMemory.clear();
  uncertainRevisionMemory.clear();
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = window.sessionStorage.key(i);
      if (
        key &&
        (key.startsWith('ci.commsRev.') ||
          key.startsWith('ci.commsConfirm.') ||
          key.startsWith(UNCERTAIN_REVISION_PREFIX))
      ) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Classifies a `/api/comms/:id/confirm` (`request_revision`) error into a definitive pre-dispatch
 * rejection (`dispatchFailedBeforeDelivery === true` or 4xx other than 409) vs an uncertain
 * outcome (network drop / `Failed to fetch`, 502, 504, 5xx without pre-delivery guarantee, 409,
 * or malformed response) where the revision may already have reached T3.
 */
export function classifyCommsRevisionError(err: unknown): {
  uncertain: boolean;
  duplicateConflict: boolean;
  definitePreDispatchFailure: boolean;
  message: string;
} {
  const isApiErr = err instanceof ApiError;
  const status = isApiErr ? err.status : 0;
  const rawMessage =
    err instanceof Error && err.message.trim() ? err.message.trim() : 'Request failed';
  if (status === 409) {
    return {
      uncertain: true,
      duplicateConflict: true,
      definitePreDispatchFailure: false,
      message: rawMessage,
    };
  }
  const definitePreDispatchFailure =
    isApiErr &&
    (err.dispatchFailedBeforeDelivery ||
      (status >= 400 && status < 500) ||
      (status === 200 && err.isServerJsonError));
  return {
    uncertain: !definitePreDispatchFailure,
    duplicateConflict: false,
    definitePreDispatchFailure,
    message: rawMessage,
  };
}

export interface CommsRevisionAttemptResult {
  outcome: 'sent' | 'uncertain' | 'failed' | 'blocked_uncertain' | 'skipped' | 'asked';
  /** For `asked`: what came after the draft. Nothing was sent. */
  laterActivity?: DraftLaterActivity;
  clientRequestId?: string;
  uncertainRevision?: UncertainCommsRevision;
  snapshot?: DashboardSnapshot;
}

/**
 * Executes a single Comms revision attempt with strict uncertain-outcome protection:
 * - Blocks blind Enter re-dispatch while an uncertain attempt for the same note is pending.
 * - Preserves the exact `clientRequestId` across retries for uncertain errors (Failed to fetch, 502, 504, 409).
 * - Emits a warning (never definite-failure copy) for uncertain outcomes.
 * - Clears `clientRequestId` only on success or definite pre-dispatch failure (`dispatchFailedBeforeDelivery`).
 */
/** How a revision was asked when the server answered with a question: a retry keeps its flags and ID. */
export interface CommsRevisionRetry {
  allowRetry: true;
  confirmNotDelivered?: boolean;
  overrideClientRequestId?: string;
}

/**
 * What "Ask for the change anyway" sends: the text in the box now. Only a question that came from
 * Retry revision, where the box was never the source, falls back to the asked text; otherwise an
 * empty box sends nothing and the button is off. A retry keeps its retry flags and request ID while
 * the text is the same, so it is not blocked as uncertain again; edited text is a new request.
 */
export function laterRevisionRequest(
  ask: { note?: string; retry?: CommsRevisionRetry; activity: { messageId: string } },
  boxNote: string
): { note: string; opts: { sendAnyway: string; allowRetry?: boolean; confirmNotDelivered?: boolean; overrideClientRequestId?: string } } {
  const asked = (ask.note ?? '').trim();
  const note = boxNote.trim() || (ask.retry ? asked : '');
  const sameRequest = note === asked && ask.retry;
  return {
    note,
    opts: { sendAnyway: ask.activity.messageId, ...(sameRequest ? ask.retry : {}) },
  };
}

export async function executeCommsRevisionRequest(args: {
  item: CommsItem;
  note: string;
  currentUncertain: UncertainCommsRevision | null;
  allowRetry?: boolean;
  confirmNotDelivered?: boolean;
  overrideClientRequestId?: string;
  /** After the person answered a question about later activity: the newest later message they saw. */
  sendAnyway?: string;
  confirmComms?: typeof api.confirmComms;
}): Promise<CommsRevisionAttemptResult> {
  const text = args.note.trim();
  if (!text) return { outcome: 'skipped' };
  const bodyHash = sha256Hex(args.item.fullText);
  const storageKey = commsRevisionRequestStorageKey(args.item.id, bodyHash, text);
  const revKey = scopedDraftKey(args.item.workspace, 'comms-revision', args.item.id);
  const existingUncertain =
    args.currentUncertain ??
    readUncertainCommsRevision(args.item.workspace, args.item.id, bodyHash, isPendingDraft(args.item));
  const hasPendingUncertain =
    existingUncertain !== null &&
    existingUncertain.commsId === args.item.id &&
    existingUncertain.workspace === args.item.workspace &&
    existingUncertain.bodyHash === bodyHash &&
    existingUncertain.note === text;

  if (hasPendingUncertain && !args.allowRetry) {
    toast.warning('Revision request outcome is uncertain', {
      description:
        'This revision may already have reached T3. Check the thread before using Retry revision.',
    });
    return {
      outcome: 'blocked_uncertain',
      clientRequestId: existingUncertain?.clientRequestId,
      uncertainRevision: existingUncertain ?? undefined,
    };
  }

  const clientRequestId =
    args.overrideClientRequestId ?? readOrCreateCommsRequestId(storageKey, 'rev');
  const sendComms = args.confirmComms ?? api.confirmComms;
  const sendConfirmNotDelivered = Boolean(args.allowRetry && args.confirmNotDelivered);
  try {
    const res = await sendComms(args.item.id, 'request_revision', text, {
      expectedBodyHash: bodyHash,
      clientRequestId,
      ...(sendConfirmNotDelivered ? { confirmNotDelivered: true } : {}),
      ...(args.sendAnyway ? { sendAnyway: args.sendAnyway } : {}),
    });
    clearCommsRequestId(storageKey);
    clearUncertainCommsRevision(args.item.workspace, args.item.id);
    clearScopedDraft(revKey);
    toast.success('Revision request sent to thread');
    return { outcome: 'sent', clientRequestId, snapshot: res.snapshot };
  } catch (err) {
    // A question, not a failure: nothing was sent, and the person decides.
    if (err instanceof ApiError && err.laterActivity) {
      clearCommsRequestId(storageKey);
      return { outcome: 'asked', clientRequestId, laterActivity: err.laterActivity };
    }
    const classified = classifyCommsRevisionError(err);
    if (classified.definitePreDispatchFailure) {
      clearCommsRequestId(storageKey);
      clearUncertainCommsRevision(args.item.workspace, args.item.id);
      toast.error('Revision request failed', { description: classified.message });
      return { outcome: 'failed', clientRequestId };
    }
    const uncertainRevision: UncertainCommsRevision = {
      commsId: args.item.id,
      workspace: args.item.workspace,
      bodyHash,
      note: text,
      text,
      storageKey,
      clientRequestId,
      detail: classified.message,
      duplicateConflict: classified.duplicateConflict,
    };
    writeScopedDraft(revKey, text, bodyHash, '');
    writeUncertainCommsRevision(uncertainRevision);
    toast.warning('Revision request outcome is uncertain', {
      description: classified.duplicateConflict
        ? `${classified.message} Check the thread before retrying.`
        : 'The revision may already have reached T3. Check the thread before retrying.',
    });
    return { outcome: 'uncertain', clientRequestId, uncertainRevision };
  }
}

interface CommsViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  selectedId?: string | null;
  initialTab?: CommsTab;
  jumpRequest?: { commsId: string; nonce: number } | null;
  onJumpHandled?: () => void;
  onSelectId?: (id: string | null) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onBusyChange?: (busy: boolean) => void;
}

type CommsTab = 'waiting_on_you' | 'drafts' | 'all';
const TAB_ORDER: CommsTab[] = ['waiting_on_you', 'drafts', 'all'];
const TAB_LABELS: Record<CommsTab, string> = { waiting_on_you: 'Waiting on you', drafts: 'Drafts', all: 'All' };
type ChannelFilter = 'all' | Exclude<CommsChannelGroup, 'Other'>;
const CHANNEL_FILTERS: ChannelFilter[] = ['all', 'WhatsApp', 'Missive', 'Email', 'Slack', 'Calls'];

const EMPTY_COPY: Record<CommsTab, { title: string; line: string }> = {
  waiting_on_you: {
    title: 'Nobody is waiting on you',
    line: 'When a client or a teammate writes and you have not replied, the conversation shows up here.',
  },
  drafts: {
    title: 'No drafts to confirm',
    line: 'Drafts the agents write for you wait here until you send them yourself and confirm.',
  },
  all: { title: 'No conversations', line: 'Nothing matches this filter.' },
};

function channelIcon(channel: string): LucideIcon {
  const group = normalizeChannelGroup(channel);
  if (group === 'Email') return Mail;
  if (group === 'Calls') return Phone;
  if (group === 'WhatsApp') return MessageCircle;
  return MessageSquare;
}

/**
 * A conversation as chat messages. The collector keeps the recent messages of a conversation;
 * a row that has none (an email digest, a call record, a draft) reads as one message.
 */
export function buildCommsChat(item: CommsItem, draftText: string | null): ChatMessage[] {
  const pendingDraft = isPendingDraft(item);
  const out: ChatMessage[] = (item.messages ?? []).map((m) => {
    const isInternal = m.external === false;
    return {
      id: m.id,
      side: m.isOperator ? 'out' : 'in',
      sender: m.isOperator ? 'You' : m.sender,
      sentAt: m.sentAt,
      text: m.text,
      variant: isInternal ? 'note' : undefined,
      delivery: m.isOperator && !isInternal ? 'read' : undefined,
    };
  });

  if (pendingDraft) {
    out.push({ id: `draft:${item.id}`, side: 'out', sender: 'You', sentAt: null, text: draftText ?? item.fullText, variant: 'draft' });
    return out;
  }
  if (out.length === 0 && item.fullText.trim()) {
    const outbound = item.direction === 'outbound_draft' || item.direction === 'waiting_external';
    out.push({
      id: `body:${item.id}`,
      side: outbound ? 'out' : 'in',
      sender: outbound ? 'You' : item.contact,
      sentAt: item.updatedAt,
      text: item.fullText,
      delivery: outbound ? 'sent' : undefined,
    });
  }
  return out;
}

function CommsRow({
  item,
  index,
  selected,
  handledInInbox,
  registerItem,
  onSelect,
}: {
  item: CommsItem;
  index: number;
  selected: boolean;
  handledInInbox: boolean;
  registerItem: (index: number, el: HTMLElement | null) => void;
  onSelect: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const attention = describeCommsAttention(item);

  return (
    <button
      ref={ref}
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      data-comms-row
      data-comms-id={item.id}
      data-attention={attention.kind}
      className={cn(
        'relative flex w-full flex-col gap-1 rounded-xl px-3 py-2.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)]',
        selected && 'z-10 bg-[var(--selected)] shadow-[inset_0_0_0_1px_var(--hairline-strong)]'
      )}
    >
      <span className="relative z-10 flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] leading-[19px] text-[var(--ink)]">
          <FluidLabel active={selected || attention.kind === 'waiting_on_you'}>{item.contact}</FluidLabel>
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
          {formatRelativeTime(item.updatedAt)}
        </span>
      </span>
      <span className="relative z-10 line-clamp-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{commsPreviewLine(item)}</span>
      <span className="relative z-10 mt-0.5 flex flex-wrap items-center gap-1">
        <ToneBadge tone="neutral">{item.channel}</ToneBadge>
        {attention.kind === 'waiting_on_you' ? (
          <ToneBadge tone="brand">{attention.label}</ToneBadge>
        ) : attention.kind === 'draft' ? (
          <ToneBadge tone={handledInInbox ? 'neutral' : 'high'}>{handledInInbox ? 'In Needs you' : attention.label}</ToneBadge>
        ) : (
          <span className="text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">{attention.label}</span>
        )}
      </span>
    </button>
  );
}

/**
 * Conversations with people. The default tab lists exactly the conversations the rail badge
 * counts: a client or a teammate wrote last and no reply has gone out. Outbound text is only
 * ever a draft here: the operator copies it, sends it in the channel, then confirms.
 */
export function CommsView({
  snapshot,
  workspaceFilter,
  selectedId: controlledSelectedId,
  initialTab = 'waiting_on_you',
  jumpRequest,
  onJumpHandled,
  onSelectId,
  onSnapshot,
  onBusyChange,
}: CommsViewProps) {
  const [tab, setTab] = useState<CommsTab>(initialTab);
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>('all');
  const [query, setQuery] = useState('');
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const selectedId = controlledSelectedId ?? localSelectedId;
  const setSelectedId = useCallback(
    (id: string | null) => {
      setLocalSelectedId(id);
      onSelectId?.(id);
    },
    [onSelectId]
  );
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [missingJumpId, setMissingJumpId] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const revisingRef = useRef(false);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [uncertainConfirmId, setUncertainConfirmId] = useState<string | null>(null);
  /** A question the server asked before sending a draft: something came after it in its thread. */
  const [laterAsk, setLaterAsk] = useState<{
    id: string;
    mode: 'send' | 'revise';
    activity: DraftLaterActivity;
    note?: string;
    retry?: CommsRevisionRetry;
    target?: { id: string; contact: string; channel: string; workspace: string; bodyHash: string; eventId: string | null; notDelivered?: boolean };
  } | null>(null);
  const handledJumpNonceRef = useRef<number | null>(null);

  // An explicit jump from outside (the command palette) widens the view once, so the target
  // conversation is listed whatever tab was open. Missing or archived targets show an explicit notice.
  useEffect(() => {
    if (!jumpRequest || handledJumpNonceRef.current === jumpRequest.nonce) return;
    const match = snapshot.comms.find((c) => c.id === jumpRequest.commsId);
    handledJumpNonceRef.current = jumpRequest.nonce;
    if (!match || match.state === 'archived') {
      setMissingJumpId(jumpRequest.commsId);
      setMobileDetailOpen(true);
      toast.warning('Conversation unavailable', {
        description: match?.state === 'archived'
          ? 'That conversation was archived.'
          : 'That conversation is no longer available.',
      });
      onJumpHandled?.();
      return;
    }
    setMissingJumpId(null);
    setTab('all');
    setChannelFilter('all');
    setQuery('');
    setLocalSelectedId(match.id);
    setMobileDetailOpen(true);
    onJumpHandled?.();
  }, [jumpRequest, snapshot.comms, onJumpHandled]);

  // Match open outbound-draft cards by exact draftId when present, otherwise by
  // (threadId, normalized contact, channel, body) so distinct asks/channels stay independent.
  const openDraftCards = useMemo(
    () =>
      snapshot.cards.filter(
        (c) => c.status === 'open' && c.kind === 'outbound_draft' && Boolean(c.threadId)
      ),
    [snapshot.cards]
  );

  const isHandledInInbox = useCallback(
    (c: CommsItem): boolean => {
      if (!isPendingDraft(c) || !c.threadId) return false;
      const itemBodyNorm = c.fullText.trim().replace(/\s+/g, ' ');
      const itemChannelNorm = c.channel.trim().toLowerCase();
      return openDraftCards.some((card) => {
        if (!card.threadId || card.threadId !== c.threadId) return false;
        const linkedId =
          typeof card.metadata?.commsId === 'string'
            ? card.metadata.commsId
            : typeof card.metadata?.draftId === 'string'
              ? card.metadata.draftId
              : null;
        if (linkedId) return linkedId === c.id;
        const contact =
          typeof card.metadata?.draftContact === 'string' ? card.metadata.draftContact : card.sender;
        if (draftLinkKey(card.threadId, contact) !== draftLinkKey(c.threadId, c.contact)) {
          return false;
        }
        const cardChannel =
          typeof card.metadata?.draftChannel === 'string'
            ? card.metadata.draftChannel.trim().toLowerCase()
            : null;
        if (cardChannel && cardChannel !== itemChannelNorm) return false;
        const cardBody =
          typeof card.metadata?.draftBody === 'string'
            ? card.metadata.draftBody
            : typeof card.metadata?.draftText === 'string'
              ? card.metadata.draftText
              : null;
        if (cardBody && cardBody.trim().replace(/\s+/g, ' ') !== itemBodyNorm) return false;
        if (c.sourceMessageId && card.askMessageId && c.sourceMessageId !== card.askMessageId) {
          return false;
        }
        return true;
      });
    },
    [openDraftCards]
  );

  const scoped = useMemo(
    () =>
      snapshot.comms.filter(
        (c) => c.state !== 'archived' && (workspaceFilter === 'all' || c.workspace === workspaceFilter)
      ),
    [snapshot.comms, workspaceFilter]
  );

  // The same predicate as the rail badge and the server count: keep the three in step.
  const waitingCount = useMemo(() => countWaitingOnOperator(snapshot.comms, workspaceFilter), [snapshot.comms, workspaceFilter]);

  const tabScopedItems = useMemo(() => {
    if (tab === 'waiting_on_you') return scoped.filter(isWaitingOnOperator);
    if (tab === 'drafts') {
      return scoped.filter((c) => isPendingDraft(c) && !isHandledInInbox(c));
    }
    return scoped;
  }, [scoped, tab, isHandledInInbox]);

  const channelCounts = useMemo(() => {
    const counts: Record<ChannelFilter, number> = { all: tabScopedItems.length, WhatsApp: 0, Missive: 0, Email: 0, Slack: 0, Calls: 0 };
    for (const c of tabScopedItems) {
      const group = normalizeChannelGroup(c.channel);
      if (group !== 'Other') counts[group]++;
    }
    return counts;
  }, [tabScopedItems]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tabScopedItems.filter((c) => {
      if (channelFilter !== 'all' && normalizeChannelGroup(c.channel) !== channelFilter) return false;
      if (!q) return true;
      return `${c.contact} ${c.subject} ${c.preview} ${c.channel}`.toLowerCase().includes(q);
    });
  }, [tabScopedItems, channelFilter, query]);

  const active = missingJumpId ? null : (items.find((i) => i.id === selectedId) ?? items[0] ?? null);
  const activeId = active?.id ?? null;
  const pinActiveSelection = useCallback(() => {
    if (activeId && selectedId !== activeId) {
      setSelectedId(activeId);
    }
  }, [activeId, selectedId, setSelectedId]);
  const commsDetailRef = useRef<HTMLDivElement | null>(null);
  const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
  useEffect(() => {
    ensureShortcutGuardInstalled();
  }, []);
  useIsoLayoutEffect(() => {
    const node = commsDetailRef.current;
    return () => {
      notifyEditableContainerUnmounting(node);
    };
  }, [activeId]);
  const activeWorkspace = active?.workspace ?? '';
  const activeFullText = active?.fullText ?? '';
  const activeBodyHash = useMemo(() => sha256Hex(activeFullText), [activeFullText]);
  const activeDraftConfirmKey = active
    ? `${active.id}:${active.contact}:${active.channel}:${active.sourceMessageId ?? ''}:${simpleTextHash(active.fullText ?? active.preview ?? '')}`
    : '';
  const activeDraftIdentityRef = useRef({
    id: activeId,
    contact: active?.contact ?? '',
    channel: active?.channel ?? '',
    sourceMessageId: active?.sourceMessageId ?? null,
    bodyHash: activeBodyHash,
    confirmKey: activeDraftConfirmKey,
  });
  activeDraftIdentityRef.current = {
    id: activeId,
    contact: active?.contact ?? '',
    channel: active?.channel ?? '',
    sourceMessageId: active?.sourceMessageId ?? null,
    bodyHash: activeBodyHash,
    confirmKey: activeDraftConfirmKey,
  };
  const activePendingDraft = active ? isPendingDraft(active) : false;

  const draftStorageKey = activeId ? scopedDraftKey(activeWorkspace, 'comms-draft', activeId) : null;
  const revisionStorageKey = activeId ? scopedDraftKey(activeWorkspace, 'comms-revision', activeId) : null;

  const [uncertainRevision, setUncertainRevision] = useState<UncertainCommsRevision | null>(() =>
    activeId
      ? readUncertainCommsRevision(activeWorkspace, activeId, activeBodyHash, activePendingDraft)
      : null
  );
  const [draftState, setDraftState] = useState<{ text: string; sourceChanged: boolean }>(() => {
    if (!draftStorageKey) return { text: '', sourceChanged: false };
    const savedDraft = readScopedDraft(draftStorageKey, activeBodyHash);
    return savedDraft
      ? { text: savedDraft.value, sourceChanged: savedDraft.sourceChanged }
      : { text: activeFullText, sourceChanged: false };
  });
  const [revisionNote, setRevisionNoteState] = useState<string>(() => {
    if (!revisionStorageKey) return '';
    const savedRev = readScopedDraft(revisionStorageKey, activeBodyHash);
    if (savedRev && !savedRev.sourceChanged) return savedRev.value;
    if (savedRev?.sourceChanged) clearScopedDraft(revisionStorageKey);
    const savedUncertain = activeId
      ? readUncertainCommsRevision(activeWorkspace, activeId, activeBodyHash, activePendingDraft)
      : null;
    return savedUncertain ? savedUncertain.note : '';
  });
  const editableDraft = draftState.text;
  const draftSourceChanged = draftState.sourceChanged;

  // Prune persisted uncertain revision markers when an underlying draft updates or closes.
  useEffect(() => {
    pruneStaleUncertainCommsRevisions(snapshot.comms);
  }, [snapshot.comms]);

  useEffect(() => {
    if (!draftStorageKey || !revisionStorageKey || !activeId) {
      setDraftState({ text: '', sourceChanged: false });
      setRevisionNoteState('');
      setUncertainRevision(null);
      return;
    }
    const savedDraft = readScopedDraft(draftStorageKey, activeBodyHash);
    if (savedDraft) {
      setDraftState({ text: savedDraft.value, sourceChanged: savedDraft.sourceChanged });
    } else {
      setDraftState({ text: activeFullText, sourceChanged: false });
    }
    const savedUncertain = readUncertainCommsRevision(
      activeWorkspace,
      activeId,
      activeBodyHash,
      activePendingDraft
    );
    const savedRev = readScopedDraft(revisionStorageKey, activeBodyHash);
    if (savedRev?.sourceChanged) {
      clearScopedDraft(revisionStorageKey);
    }
    const nextNote =
      savedRev && !savedRev.sourceChanged ? savedRev.value : savedUncertain ? savedUncertain.note : '';
    setRevisionNoteState(nextNote);
    setUncertainRevision(
      savedUncertain && nextNote.trim() === savedUncertain.note ? savedUncertain : null
    );
  }, [
    draftStorageKey,
    revisionStorageKey,
    activeId,
    activeWorkspace,
    activeBodyHash,
    activeFullText,
    activePendingDraft,
  ]);

  const setEditableDraft = useCallback(
    (next: string) => {
      pinActiveSelection();
      setDraftState({ text: next, sourceChanged: false });
      if (draftStorageKey) {
        writeScopedDraft(draftStorageKey, next, activeBodyHash, activeFullText);
      }
    },
    [pinActiveSelection, draftStorageKey, activeBodyHash, activeFullText]
  );

  const setRevisionNote = useCallback(
    (next: string) => {
      pinActiveSelection();
      setRevisionNoteState(next);
      setUncertainRevision((prev) => {
        const current =
          prev ??
          (activeId
            ? readUncertainCommsRevision(activeWorkspace, activeId, activeBodyHash, activePendingDraft)
            : null);
        if (!current) return null;
        if (next.trim() === current.note) return current;
        clearUncertainCommsRevision(activeWorkspace || current.workspace, activeId ?? current.commsId);
        return null;
      });
      if (revisionStorageKey) {
        writeScopedDraft(revisionStorageKey, next, activeBodyHash, '');
      }
    },
    [pinActiveSelection, revisionStorageKey, activeBodyHash, activeWorkspace, activeId, activePendingDraft]
  );

  const hasUnsavedEdits =
    (activePendingDraft && editableDraft !== activeFullText) ||
    revisionNote.trim().length > 0 ||
    uncertainRevision !== null;
  useEffect(() => {
    onBusyChange?.(hasUnsavedEdits);
  }, [hasUnsavedEdits, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });

  const chat = useMemo(() => (active ? buildCommsChat(active, activePendingDraft ? editableDraft : null) : []), [active, activePendingDraft, editableDraft]);
  const attention = active ? describeCommsAttention(active) : null;
  const sourceUrl = active ? safeT3Link(active.threadLink) : null;
  const ActiveIcon = active ? channelIcon(active.channel) : MessageSquare;

  const archive = async (item: CommsItem) => {
    if (archivingId === item.id) return;
    setArchivingId(item.id);
    try {
      const res = await api.confirmComms(item.id, 'archive', undefined, {
        expectedBodyHash: sha256Hex(item.fullText),
        expectedEventId: item.sourceMessageId ?? null,
        expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
      });
      onSnapshot(res.snapshot);
      clearUncertainCommsRevision(item.workspace, item.id);
      setUncertainRevision((prev) => (prev?.commsId === item.id ? null : prev));
      toast('Conversation archived from feed');
    } catch (err) {
      toast.error('Archive failed', { description: (err as Error).message });
    } finally {
      setArchivingId((cur) => (cur === item.id ? null : cur));
    }
  };

  const activeUncertainRevision =
    active &&
    activePendingDraft &&
    uncertainRevision &&
    uncertainRevision.commsId === active.id &&
    uncertainRevision.workspace === active.workspace &&
    uncertainRevision.bodyHash === activeBodyHash &&
    uncertainRevision.note === revisionNote.trim()
      ? uncertainRevision
      : null;

  const requestRevision = async (
    item: CommsItem,
    note: string,
    opts?: { allowRetry?: boolean; confirmNotDelivered?: boolean; overrideClientRequestId?: string; sendAnyway?: string }
  ) => {
    const text = note.trim();
    if (!text || revising || revisingRef.current) return;
    revisingRef.current = true;
    setRevising(true);
    try {
      const result = await executeCommsRevisionRequest({
        item,
        note: text,
        currentUncertain: uncertainRevision,
        allowRetry: opts?.allowRetry,
        confirmNotDelivered: opts?.confirmNotDelivered,
        overrideClientRequestId: opts?.overrideClientRequestId,
        sendAnyway: opts?.sendAnyway,
      });
      if (result.outcome === 'asked' && result.laterActivity) {
        setLaterAsk({
          id: item.id,
          mode: 'revise',
          activity: result.laterActivity,
          note: text,
          ...(opts?.allowRetry
            ? {
                retry: {
                  allowRetry: true as const,
                  confirmNotDelivered: opts.confirmNotDelivered,
                  overrideClientRequestId: opts.overrideClientRequestId ?? result.clientRequestId,
                },
              }
            : {}),
        });
      } else if (result.outcome === 'sent') {
        setLaterAsk((prev) => (prev?.id === item.id ? null : prev));
        setUncertainRevision((prev) => (prev?.commsId === item.id ? null : prev));
        if (result.snapshot) onSnapshot(result.snapshot);
        setRevisionNoteState('');
      } else if (result.outcome === 'failed') {
        setUncertainRevision((prev) => (prev?.commsId === item.id ? null : prev));
      } else if (
        (result.outcome === 'uncertain' || result.outcome === 'blocked_uncertain') &&
        result.uncertainRevision
      ) {
        setUncertainRevision(result.uncertainRevision);
      }
    } finally {
      revisingRef.current = false;
      setRevising(false);
    }
  };

  /**
   * Tells T3 the operator sent a draft. When something came after the draft in its thread, the server
   * asks first and nothing is sent: the question shows above the slider, and I sent this one repeats the
   * request naming the newest later message the operator saw.
   */
  const confirmDraftSent = async (
    target: { id: string; contact: string; channel: string; workspace: string; bodyHash: string; eventId: string | null; notDelivered?: boolean },
    sendAnyway?: string
  ) => {
    setConfirmingId(target.id);
    const storageKey = `ci.commsConfirm.${target.id}.${target.bodyHash}`;
    const clientRequestId = readOrCreateCommsRequestId(storageKey, 'comms-confirm');
    try {
      const res = await api.confirmComms(target.id, 'approved_sent', undefined, {
        expectedBodyHash: target.bodyHash,
        expectedEventId: target.eventId,
        expectedContact: target.contact,
        expectedChannel: target.channel,
        clientRequestId,
        ...(target.notDelivered ? { confirmNotDelivered: true } : {}),
        ...(sendAnyway ? { sendAnyway } : {}),
      });
      clearCommsRequestId(storageKey);
      clearUncertainCommsRevision(target.workspace, target.id);
      setUncertainRevision((prev) => (prev?.commsId === target.id ? null : prev));
      setUncertainConfirmId(null);
      setLaterAsk((prev) => (prev?.id === target.id ? null : prev));
      if (draftStorageKey) clearScopedDraft(draftStorageKey);
      if (revisionStorageKey) clearScopedDraft(revisionStorageKey);
      onSnapshot(res.snapshot);
      toast.success(`Marked sent for ${target.contact}`);
    } catch (err) {
      if (err instanceof ApiError && err.laterActivity) {
        setLaterAsk({ id: target.id, mode: 'send', activity: err.laterActivity, target });
      }
      if (err instanceof ApiError && err.uncertainConfirmation) {
        setUncertainConfirmId(target.id);
      }
      if (
        err instanceof ApiError &&
        (err.dispatchFailedBeforeDelivery ||
          (err.status >= 400 && err.status < 500 && err.status !== 409))
      ) {
        clearCommsRequestId(storageKey);
      }
      throw err;
    } finally {
      setConfirmingId((cur) => (cur === target.id ? null : cur));
    }
  };

  const activeLaterAsk = active && laterAsk?.id === active.id ? laterAsk : null;

  const empty = query.trim() || channelFilter !== 'all' ? EMPTY_COPY.all : EMPTY_COPY[tab];

  return (
    <div data-comms-view data-comms-tab={tab} className="flex h-full min-h-0 flex-col lg:flex-row">
      <aside
        aria-label="Conversations"
        className={cn(
          mobileDetailOpen ? 'hidden lg:flex' : 'flex',
          'min-h-0 w-full flex-1 flex-col border-[var(--hairline)] lg:w-[360px] lg:flex-none lg:border-r'
        )}
      >
        <div className="px-3.5 pt-3.5 pb-2.5">
          <div className="flex h-7 items-center justify-between gap-2">
            <h1 className="text-[17px] leading-none text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              Comms
            </h1>
            <ToneBadge tone={waitingCount > 0 ? 'brand' : 'ok'} numeric data-waiting-count={waitingCount}>
              {waitingCount > 0 ? `${waitingCount} waiting on you` : 'Nobody waiting'}
            </ToneBadge>
          </div>

          <Tabs
            size="compact"
            className="mt-2.5"
            aria-label="Conversations to show"
            idPrefix="comms-tab"
            selectedIndex={TAB_ORDER.indexOf(tab)}
            onSelect={(index) => {
              setMissingJumpId(null);
              setTab(TAB_ORDER[index] ?? 'waiting_on_you');
            }}
          >
            {TAB_ORDER.map((key, index) => (
              <TabsItem key={key} index={index} label={TAB_LABELS[key]} />
            ))}
          </Tabs>

          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" aria-hidden />
            <input
              type="text"
              aria-label="Filter comms"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter by contact, subject or channel"
              className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-raised)] pr-7 pl-8 text-[12.5px] text-[var(--ink)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:shadow-[0_0_0_3px_var(--brand-soft)]"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear comms filter"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-[var(--ink-tertiary)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Channel">
            {CHANNEL_FILTERS.map((channel) => {
              const count = channelCounts[channel];
              if (channel !== 'all' && count === 0 && channelFilter !== channel) return null;
              const on = channelFilter === channel;
              return (
                <Button
                  key={channel}
                  type="button"
                  size="compact"
                  variant={on ? 'secondary' : 'ghost'}
                  aria-pressed={on}
                  data-channel-filter={channel}
                  className="px-2"
                  onClick={() => setChannelFilter(channel)}
                >
                  {`${channel === 'all' ? 'All channels' : channel} ${count}`}
                </Button>
              );
            })}
          </div>
        </div>

        <div
          id={`comms-tab-panel-${TAB_ORDER.indexOf(tab)}`}
          role="tabpanel"
          aria-labelledby={`comms-tab-tab-${TAB_ORDER.indexOf(tab)}`}
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
        >
          {items.length === 0 ? (
            <p data-comms-empty className="px-4 py-10 text-center text-[13px] leading-[19px] text-[var(--ink-tertiary)]">
              {empty.title}
            </p>
          ) : (
            <div ref={listRef} {...hover.handlers} className="relative flex flex-col gap-0.5">
              <FluidHoverHighlight hover={hover} className="rounded-xl" />
              {items.map((item, i) => (
                <CommsRow
                  key={item.id}
                  item={item}
                  index={i}
                  selected={item.id === active?.id}
                  handledInInbox={isHandledInInbox(item)}
                  registerItem={hover.registerItem}
                  onSelect={() => {
                    setMissingJumpId(null);
                    setSelectedId(item.id);
                    setMobileDetailOpen(true);
                  }}
                />
              ))}
            </div>
          )}
        </div>
        {TAB_ORDER.map((key, idx) =>
          key === tab ? null : (
            <div
              key={`comms-panel-placeholder-${key}`}
              id={`comms-tab-panel-${idx}`}
              role="tabpanel"
              aria-labelledby={`comms-tab-tab-${idx}`}
              hidden
            />
          )
        )}
      </aside>

      <section
        aria-label="Conversation"
        className={cn(mobileDetailOpen ? 'flex' : 'hidden lg:flex', 'relative min-h-0 min-w-0 flex-1 flex-col overflow-hidden')}
      >
        {missingJumpId ? (
          <div data-comms-missing className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl bg-[var(--u-high-soft)] text-[var(--u-high-ink)]">
              <AlertCircle className="size-5" aria-hidden />
            </div>
            <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              Conversation unavailable
            </h2>
            <p className="mt-1 max-w-sm text-[13px] leading-[19px] text-[var(--ink-secondary)]">
              That conversation was archived or is no longer present. No other thread was selected automatically.
            </p>
            <div className="mt-4">
              <Button
                type="button"
                size="compact"
                variant="secondary"
                onClick={() => {
                  setMissingJumpId(null);
                  setMobileDetailOpen(false);
                }}
              >
                Show conversations
              </Button>
            </div>
          </div>
        ) : !active ? (
          <div data-comms-detail-empty className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            {mobileDetailOpen && (
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="mb-6 text-[12.5px] text-[var(--brand-ink)] underline-offset-2 hover:underline lg:hidden"
              >
                Back to Comms
              </button>
            )}
            <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              {empty.title}
            </h2>
            <p className="mt-1 max-w-sm text-[13px] leading-[19px] text-[var(--ink-secondary)]">{empty.line}</p>
          </div>
        ) : (
          <div
            key={active.id}
            ref={commsDetailRef}
            data-comms-detail
            data-comms-id={active.id}
            onPointerDownCapture={pinActiveSelection}
            onTouchStartCapture={pinActiveSelection}
            onFocusCapture={pinActiveSelection}
            className="flex min-h-0 flex-1 flex-col"
          >
            <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-[var(--hairline)] px-3 sm:px-4">
              <Button
                type="button"
                size="icon-compact"
                variant="ghost"
                aria-label="Back to Comms"
                className="lg:hidden"
                onClick={() => setMobileDetailOpen(false)}
              >
                <ArrowLeft />
              </Button>
              <ActiveIcon className="size-4 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[13.5px] leading-[18px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
                  {active.contact}
                </h2>
                <p className="truncate text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
                  {[active.channel, commsSubjectLine(active), attention?.label, formatLocalTime(active.updatedAt)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {sourceUrl && (
                <Button asChild size="icon-compact" variant="ghost" aria-label="Open source thread">
                  <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink />
                  </a>
                </Button>
              )}
              <Button
                type="button"
                size="compact"
                variant="ghost"
                leadingIcon={Archive}
                loading={archivingId === active.id}
                disabled={archivingId === active.id}
                data-archive
                onClick={() => void archive(active)}
              >
                Archive
              </Button>
            </header>

            <MessageScroller key={active.id} label="Conversation" className="min-h-0 flex-1" viewportClassName="px-3 pt-3 pb-4 sm:px-5">
              <MessageScrollerContent className="mx-auto w-full max-w-[820px]">
                <ChatThread
                  messages={chat}
                  channelIcon={ActiveIcon}
                  renderBody={(message) =>
                    message.variant === 'draft' ? (
                      <div className="space-y-1.5">
                        {draftSourceChanged && (
                          <div
                            data-draft-source-changed
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--u-high)]/35 bg-[var(--u-high-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--u-high-ink)]"
                          >
                            <span>This draft was updated upstream. Your unsaved edits are kept.</span>
                            <button
                              type="button"
                              onClick={() => {
                                if (draftStorageKey) clearScopedDraft(draftStorageKey);
                                setDraftState({ text: active.fullText, sourceChanged: false });
                              }}
                              className="font-medium underline underline-offset-2"
                            >
                              Load latest
                            </button>
                          </div>
                        )}
                        <DraftEditor
                          key={active.id}
                          value={editableDraft}
                          original={active.fullText}
                          onChange={setEditableDraft}
                          label="Editable draft message"
                        />
                      </div>
                    ) : undefined
                  }
                />
              </MessageScrollerContent>
              <JumpToLatest />
            </MessageScroller>

            <div data-comms-dock className="shrink-0 border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2.5 pb-3 sm:px-5">
              <div className="mx-auto flex w-full max-w-[820px] flex-col gap-2.5">
                {activePendingDraft ? (
                  <>
                    {uncertainConfirmId === active.id && (
                      <div
                        role="alert"
                        data-uncertain-confirm
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-3 py-2 text-[12px] text-[var(--u-high-ink)]"
                      >
                        <span>
                          A previous T3 confirmation for this draft had an uncertain outcome. Check the thread first, then retry to notify the agent without sending a client message.
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {sourceUrl && (
                            <Button asChild size="compact" variant="ghost" trailingIcon={ExternalLink}>
                              <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
                                Open thread
                              </a>
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            loading={confirmingId === active.id}
                            disabled={confirmingId === active.id}
                            onClick={() => {
                              if (confirmingId === active.id) return;
                              confirmDraftSent({
                                id: active.id,
                                contact: active.contact,
                                channel: active.channel,
                                workspace: active.workspace,
                                bodyHash: activeBodyHash,
                                eventId: active.sourceMessageId ?? null,
                                notDelivered: true,
                              }).catch((err: unknown) => {
                                if (err instanceof ApiError && err.laterActivity) return;
                                toast.error('Not confirmed', { description: (err as Error).message });
                              });
                            }}
                          >
                            Retry T3 confirmation
                          </Button>
                        </div>
                      </div>
                    )}
                    {activeLaterAsk && (
                      <LaterActivityNotice
                        activity={activeLaterAsk.activity}
                        mode={activeLaterAsk.mode}
                        busy={activeLaterAsk.mode === 'send' ? confirmingId === active.id : revising}
                        sendDisabled={
                          activeLaterAsk.mode === 'revise' && !laterRevisionRequest(activeLaterAsk, revisionNote).note
                        }
                        onDontSend={() => setLaterAsk(null)}
                        onSendAnyway={() => {
                          const ask = activeLaterAsk;
                          if (ask.mode === 'revise') {
                            const next = laterRevisionRequest(ask, revisionNote);
                            void requestRevision(active, next.note, next.opts);
                          } else if (ask.target) {
                            confirmDraftSent(ask.target, ask.activity.messageId).catch((err: unknown) => {
                              if (err instanceof ApiError && err.laterActivity) return;
                              toast.error('Not confirmed', { description: (err as Error).message });
                            });
                          }
                        }}
                      />
                    )}
                    <DraftConfirmBar
                      key={activeDraftConfirmKey}
                      isQuietError={(error) => error instanceof ApiError && Boolean(error.laterActivity)}
                      confirmKey={activeDraftConfirmKey}
                      onInteractionStart={pinActiveSelection}
                      channel={active.channel}
                      contact={active.contact}
                      draftText={editableDraft}
                      disabled={confirmingId === active.id}
                      onConfirm={async () => {
                        const targetId = active.id;
                        const targetContact = active.contact;
                        const targetChannel = active.channel;
                        const targetWorkspace = active.workspace;
                        const targetBodyHash = activeBodyHash;
                        const targetEventId = active.sourceMessageId ?? null;
                        const targetConfirmKey = activeDraftConfirmKey;
                        const liveIdentity = activeDraftIdentityRef.current;
                        if (
                          liveIdentity.id !== targetId ||
                          liveIdentity.contact !== targetContact ||
                          liveIdentity.channel !== targetChannel ||
                          liveIdentity.bodyHash !== targetBodyHash ||
                          liveIdentity.sourceMessageId !== targetEventId ||
                          liveIdentity.confirmKey !== targetConfirmKey
                        ) {
                          throw new Error(
                            'This draft changed before confirmation. Review the latest draft and slide again.'
                          );
                        }
                        if (confirmingId === targetId) return;
                        await confirmDraftSent({
                          id: targetId,
                          contact: targetContact,
                          channel: targetChannel,
                          workspace: targetWorkspace,
                          bodyHash: targetBodyHash,
                          eventId: targetEventId,
                        });
                      }}
                    />
                    {activeUncertainRevision && (
                      <div
                        role="alert"
                        data-uncertain-revision
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-3 py-2 text-[12px] text-[var(--u-high-ink)]"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="font-medium">
                            Revision request outcome is uncertain. This revision may already have reached T3 — check the thread before retrying.
                          </p>
                          <p className="opacity-85">{activeUncertainRevision.detail}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {sourceUrl && (
                            <Button asChild size="compact" variant="ghost" trailingIcon={ExternalLink}>
                              <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
                                Open thread
                              </a>
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            data-retry-revision
                            loading={revising}
                            disabled={revising}
                            onClick={() =>
                              void requestRevision(active, activeUncertainRevision.note, {
                                allowRetry: true,
                                confirmNotDelivered: true,
                                overrideClientRequestId: activeUncertainRevision.clientRequestId,
                              })
                            }
                          >
                            Retry revision
                          </Button>
                          <Button
                            type="button"
                            size="compact"
                            variant="ghost"
                            disabled={revising}
                            onClick={() => {
                              clearUncertainCommsRevision(active.workspace, active.id);
                              setUncertainRevision(null);
                            }}
                          >
                            Dismiss
                          </Button>
                        </div>
                      </div>
                    )}
                    {active.threadId && (
                      <InputMessage
                        // Its own key: sharing the confirm bar's key left a copy of the bar behind on each update.
                        key={`revision:${activeDraftConfirmKey}`}
                        data-revision-composer
                        value={revisionNote}
                        onValueChange={setRevisionNote}
                        onSend={(value) => void requestRevision(active, value)}
                        disabled={revising}
                        minRows={1}
                        maxRows={6}
                        sendLabel="Ask for a revision"
                        placeholder="Ask the agent to shorten it, change the tone or add a detail"
                        textareaProps={{
                          'aria-label': 'Revision request',
                          onFocus: pinActiveSelection,
                        }}
                      />
                    )}
                  </>
                ) : active.linkedReply && isWaitingOnOperator(active) ? (
                  <LinkedReply key={active.id} item={active} onSnapshot={onSnapshot} />
                ) : (
                  <>
                    <p data-comms-next className="px-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                      {attention?.kind === 'waiting_on_you'
                        ? `${active.contact} is waiting on you. Reply in ${active.channel}: this clears once your reply shows up there.`
                        : `${attention?.label ?? 'No reply needed'}. Nothing is waiting on you here.`}
                    </p>
                    {isWhatsAppMacConversation(active.conversationKey) && (
                      <WhatsAppReplyBox key={active.id} item={active} onInteractionStart={pinActiveSelection} />
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
