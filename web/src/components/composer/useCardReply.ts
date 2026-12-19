import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { previewReply, remainingAfter } from '@/components/decision/logic';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import { api, ApiError, type DecisionSelection } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import {
  getStagedCardAttachments,
  setStagedCardAttachments,
} from '@/lib/draft-store';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import {
  clearStaleOutboxForAsk,
  resolveUnconfirmedOutboxItems,
  type MessageQueueState,
  type QueueDispatchPayload,
} from './useMessageQueue';

/** What the uploads endpoint takes, in the form the composer's file picker and drop zone read. */
export const COMPOSER_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,application/pdf,.csv,.tsv,.txt,.md,.html';
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 8;
export const MAX_REPLY_CHARS = 8_000;
const ACCEPTED_EXTENSIONS = /\.(png|jpe?g|webp|gif|pdf|csv|tsv|txt|md|html)$/i;
/** A reply with files and no words still needs a line for the agent to read. */
export const FILES_ONLY_MESSAGE = 'See the attached files.';

const FOLLOWUP_QUESTION_RE =
  /\b(clarify|fresh link|new link|renew link|expired link|without approval|question|hold off|before approving|explain|can you|could you|please check|please send)\b/i;

const NEGATIVE_OR_UNRESOLVED_AUTH_RE =
  /\b(?:(?:not|never|nobody|no\s+one|don['’]?t|doesn['’]?t|isn['’]?t|wasn['’]?t|aren['’]?t|weren['’]?t|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t)\b[^.!?;]{0,35}\b(?:signed|logged|done|approved|granted|renewed|completed|finished|did|re-?auth(?:ed|enticated)?|added|updated|rotated|set|saved|working|ready|able)|(?:will|shall|['’]ll)\s+(?:be\s+)?(?:all\s+)?(?:signed|logged|done|approved|granted|renewed|completed|finished|re-?auth(?:ed|enticated)?|ready|set|add|update|rotate|save|sign|log|approve|grant|renew|do|tell|let|ping|reply|confirm|look|check|handle|try|continue\s+(?:after|once|when)\b)|not\s+(?:yet|now|done)|never\s+(?:signed|logged|done|approved|granted|renewed|completed|finished|did)|nobody\b|no\s+one\b|don['’]?t\b|doesn['’]?t\b|isn['’]?t\b|wasn['’]?t\b|aren['’]?t\b|weren['’]?t\b|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t|unable\s+to|still\s+(?:cannot|can['’]?t|not|broken|failing|blocked|stuck|unable|waiting|need|wants?|asks?|asking|prompt(?:s|ing)?|shows?|showing|says?|saying|redirects?|redirecting|loads?|loading)|(?:wants?|asks?\s+for|asking\s+for|prompt(?:s|ing)?\s+for)\s+(?:a\s+|my\s+)?(?:password|login|sign-?in|code|otp|mfa|2fa|token|passkey)|(?:logged|signed|kicked)\s+(?:me|us|you)\s+out\b|(?:got|been|was|am|were|are)\s+(?:logged|signed|kicked)\s+out\b|who\s+(?:approved|signed|logged|granted|renewed|did)\b|you\s+said\b|it\s+said\b|wrong\s+(?:account|tenant|workspace|profile|email|org|user|role|project|env(?:ironment)?|subscription|region)|instead\s+of\b|except\b|done\s+for\s+(?:today|the\s+day|now)\b|(?:tell|ping|notify|let|get\s+back\s+to|back\s+to)\s+(?:me|you)\s+(?:know\s+)?(?:when|once)\b|(?:after|until|till|once|when)\s+(?:(?:i|we|you|it|they)(?:['’]?(?:m|re|s|ve)|\s+(?:am|are|is|have|has))?\s+)?(?:been\s+)?(?:done|signed(?:\s+in)?|logged(?:\s+in)?|ready|renewed|granted|approved|re-?auth(?:ed|enticated)?)\b|wait\s+(?:until|till)\b|going\s+to\b|about\s+to\b|do\s+(?:this|it)\s+later|later\b|tomorrow\b|blank\b|white\s+screen|empty\s+page|spinning|hangs?|hanging|freez(?:e|ing)|froze|says?\s+['"“‘]|but\s+(?:the\s+)?(?:page|screen|site|app|login|it|nothing)\b|failed|error|broken|blocked|stuck|nope|no\s+(?:luck|access|good|longer)|wait(?:ing)?\s+for|hold(?:\s+on)?\s+(?:this|that|it|off)\b|before\s+(?:approving|signing|logging|granting|renewing))\b/i;

const CONCRETE_DECISION_ACTION_RE =
  /\b(?:go\s+with|use\s+\w+|pick\s+\w+|choose\s+\w+|(?:merge|deploy|approve|ship)\b|keep\s+the\b|option\s+[a-z0-9])\b|\b(?:decision|item|question)\s*[a-z0-9]+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*|(?:^|[.!?\n]\s*)\d+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*/i;

const DEFERRED_CLAUSE_RE =
  /\b(?:hold\s+off(?:\s+on)?|defer(?:\s+(?:the|this|that|it))?|park(?:\s+(?:the|this|that|it))?|not\s+(?:yet|sure|ready(?:\s+to)?)|wait\s+(?:until|till)|before\s+(?:you|we|i|approving|merging|deploying|shipping|picking|choosing|using)|(?:if|when|whether)\s+(?:(?:we|you|i)\s+(?:should|can)|to)|do(?:n['’]?t|\s+not))\b(?:(?!\b(?:but|then)\b)[^,.;!])*/gi;

const DECISION_DEFERRAL_RE =
  /^(?:not\s+(?:yet|now|right\s+now|sure(?:\s+yet)?|decided(?:\s+yet)?)|hold\s+(?:off|on)|wait(?:\s+(?:a\s+(?:bit|sec|moment)|for\s+now))?|later(?:\s+today)?|tomorrow|tbd|undecided|decide\s+(?:later|tomorrow))[.!,\s]*$|\b(?:not\s+(?:yet|sure\s+yet|decided\s+yet|ready\b)|hold\s+off|wait\s+(?:until|till)\b|(?:i|we)(?:['’]?ll|\s+(?:will|need\s+to|want\s+to|should))\s+(?:decide(?=[.!,\s]*$|\s+(?:later|tomorrow|tonight|soon|next\s+week|after\b|once\b|when\b|on\s+(?:mon|tue|wed|thu|fri|sat|sun)))|think\s+about\s+(?:it|this)\b|(?:think(?:\s+about\s+(?:it|this))?|review|check|look|revisit|get\s+back\s+to\s+you)\s+(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|after\b)|get\s+back\s+to\s+you\b)|let\s+me\s+(?:think(?:\s+about\s+(?:it|this))?|sleep\s+on\s+(?:it|this)|decide\s+(?:later|tomorrow)|check\s+first|get\s+back\s+to\s+you)|give\s+me\s+(?:a\s+(?:day|moment|minute|sec(?:ond)?|hour|bit)|some\s+time)|(?:ask|ping|remind|check\s+with)\s+me\s+(?:again\s+)?(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|in\s+\d)|(?:check|circle)\s+back\s+(?:later|tomorrow|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun))|revisit\s+(?:this\s+)?(?:later|tomorrow|next\s+week)|decide\s+(?:later|tomorrow)|park\s+(?:this|that|it)\s+for\s+now|need\s+more\s+time(?:\s+to\s+decide)?|still\s+(?:thinking|deciding)|defer\s+(?:this|that|it|the\s+\w+))\b/i;

const DEFERRAL_PHRASE_CLAUSE_RE =
  /\b(?:not\s+(?:yet|sure\s+yet|decided\s+yet|ready\b)|hold\s+off|wait\s+(?:until|till)\b|(?:i|we)(?:['’]?ll|\s+(?:will|need\s+to|want\s+to|should))\s+(?:decide(?=[.!,\s]*$|\s+(?:later|tomorrow|tonight|soon|next\s+week|after\b|once\b|when\b|on\s+(?:mon|tue|wed|thu|fri|sat|sun)))|think\s+about\s+(?:it|this)\b|(?:think(?:\s+about\s+(?:it|this))?|review|check|look|revisit|get\s+back\s+to\s+you)\s+(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|after\b)|get\s+back\s+to\s+you\b)|let\s+me\s+(?:think(?:\s+about\s+(?:it|this))?|sleep\s+on\s+(?:it|this)|decide\s+(?:later|tomorrow)|check\s+first|get\s+back\s+to\s+you)|give\s+me\s+(?:a\s+(?:day|moment|minute|sec(?:ond)?|hour|bit)|some\s+time)|(?:ask|ping|remind|check\s+with)\s+me\s+(?:again\s+)?(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|in\s+\d)|(?:check|circle)\s+back\s+(?:later|tomorrow|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun))|revisit\s+(?:this\s+)?(?:later|tomorrow|next\s+week)|decide\s+(?:later|tomorrow)|park\s+(?:this|that|it)\s+for\s+now|need\s+more\s+time(?:\s+to\s+decide)?|still\s+(?:thinking|deciding)|defer\s+(?:this|that|it|the\s+\w+))\b(?:(?!\b(?:but|then)\b)[^,.;!])*/gi;

function isDecisionDeferral(text: string): boolean {
  return (
    DECISION_DEFERRAL_RE.test(text) &&
    !CONCRETE_DECISION_ACTION_RE.test(
      text.replace(DEFERRED_CLAUSE_RE, ' ').replace(DEFERRAL_PHRASE_CLAUSE_RE, ' ')
    )
  );
}

const EXPLICIT_COMPLETION_RE =
  /^(?:(?:ok(?:ay)?|yes|yep|yeah|alright|sure)[.,!\s]+)?(?:all\s+done(?:\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth))|\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on)))?|done(?:\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth)))?|(?:done|granted|approved|renewed)\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on))|approved(?:\s+it)?|granted(?:\s+it)?|completed(?:\s+it)?|renewed(?:\s+it)?|all\s+set|signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|continue|proceed|go\s+ahead|resolved|fixed|try\s+(?:now|again))[.!\s]*$|^(?:all\s+done|done|granted|approved|renewed)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on|thanks|thank\s+you)\b|^(?:ok(?:ay)?)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|(?:all\s+)?done)\b|\b(?:signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|(?:i\s+)?(?:approved|granted|completed|finished|renewed|did)\s+(?:it|that|this|(?:the\s+|that\s+|this\s+|my\s+)?(?:aws|sso|oauth|grant|login|sign[ -]?in|auth(?:entication)?|access))|(?:added|updated|set|rotated|saved)\s+(?:the\s+)?(?:api\s+)?(?:key|token|secret|credentials?)|(?:aws|sso|oauth|grant|login|sign[ -]?in|account|session|auth(?:entication)?|access)\s+(?:is\s+)?(?:done|completed?|approved|granted|renewed|active|working|ready|fixed|resolved)|(?:it(?:['’]?s|s|\s+is)|that(?:['’]?s|s|\s+is)|i(?:['’]?m|\s+am))\s+(?:all\s+)?(?:done|signed\s+in|logged\s+in|all\s+set|re-?authenticated))\b/i;

/**
 * Keeps unresolved sign-ins (unless explicitly and affirmatively completed), outbound drafts,
 * multi-decision cards, and clarification questions open when the operator sends a plain chat message.
 */
export function shouldKeepCardOpenOnReply(
  card: Pick<InboxCard, 'kind' | 'items'>,
  pendingDecisionCount: number,
  text: string
): boolean {
  if (card.kind === 'outbound_draft') return true;
  if (pendingDecisionCount >= 2) return true;
  const trimmed = text.trim();
  if (card.kind === 'auth_grant') {
    // File-only sends (empty text), questions, negations, wrong-account reports, and prospective
    // statements must keep a pending sign-in open until an explicit affirmative completion.
    if (!trimmed || /^see the attached files\.?$/i.test(trimmed)) return true;
    if (trimmed.includes('?') || FOLLOWUP_QUESTION_RE.test(trimmed) || NEGATIVE_OR_UNRESOLVED_AUTH_RE.test(trimmed)) {
      return true;
    }
    return !EXPLICIT_COMPLETION_RE.test(trimmed);
  }
  if (!trimmed) return false;
  if (trimmed.includes('?') || FOLLOWUP_QUESTION_RE.test(trimmed) || isDecisionDeferral(trimmed)) return true;
  return false;
}

/**
 * True when a card has no linked T3 thread and cannot dispatch replies to an agent.
 */
export function hasUnavailableReplyDestination(
  card: Pick<InboxCard, 'kind' | 'threadId'>,
  _text?: string
): boolean {
  return !card.threadId;
}

export type UploadState =
  | { status: 'uploading' }
  | { status: 'ready'; path: string }
  | { status: 'error'; message: string };

export const fileKey = (file: File): string => `${file.name}-${file.size}-${file.lastModified}`;

export function isAcceptedFile(file: File): boolean {
  return ACCEPTED_EXTENSIONS.test(file.name);
}

interface PendingSend {
  selections: DecisionSelection[];
  note: string;
  lane: 'min' | 'max' | null;
  attachments: string[];
  /** Ask version bound when the operator originally submitted this payload. */
  expectedAskMessageId: string | null;
  /** Stable idempotency token reused across retries of the same send. */
  clientRequestId?: string;
}

/** A send T3 did not confirm in time. It may or may not have reached the thread. */
export interface UnconfirmedSend extends PendingSend {
  startedAt: number;
  /** Exact outgoing message built for the original send. */
  outgoing: string;
  /** A distinctive line of the message, used to look for it in the thread. */
  needle: string;
  /** Thread message IDs already present BEFORE this send was dispatched, so older identical replies never false-match Verify. */
  preSendMessageIds: string[];
  /** True only when the thread timeline was loaded before send; without a baseline, Verify rejects pre-send timestamps strictly. */
  hasPreSendBaseline?: boolean;
  /** `missing` once a check of the thread did not find it. */
  checked: 'not_yet' | 'missing';
}

const sentHistoryByScope = new Map<string, string[]>();

export function sentHistoryScopeKey(card: Pick<InboxCard, 'workspace' | 'threadId' | 'id'>): string {
  return `${card.workspace}::${card.threadId ?? card.id}`;
}

export function getScopedSentHistory(scopeKey: string): string[] {
  return (sentHistoryByScope.get(scopeKey) ?? []).slice();
}

export function rememberSentForScope(scopeKey: string, text: string): void {
  const value = text.trim();
  if (!value) return;
  const list = sentHistoryByScope.get(scopeKey) ?? [];
  const at = list.indexOf(value);
  if (at !== -1) list.splice(at, 1);
  list.push(value);
  if (list.length > 30) list.shift();
  sentHistoryByScope.set(scopeKey, list);
}

const UNCONFIRMED_KEY = (cardId: string) => `ci.unconfirmed.${cardId}`;
const unconfirmedMemory = new Map<string, UnconfirmedSend>();
const inFlightCardSends = new Set<string>();
const unconfirmedListeners = new Set<(cardId: string, value: UnconfirmedSend | null) => void>();

function notifyUnconfirmed(cardId: string, value: UnconfirmedSend | null): void {
  for (const fn of unconfirmedListeners) {
    try {
      fn(cardId, value);
    } catch {
      // ignore listener errors
    }
  }
}

export function clearAllSentHistory(): void {
  sentHistoryByScope.clear();
  for (const cardId of Array.from(unconfirmedMemory.keys())) {
    unconfirmedMemory.delete(cardId);
    notifyUnconfirmed(cardId, null);
  }
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith('ci.unconfirmed.')) window.sessionStorage.removeItem(k);
    }
  } catch {
    // ignore storage restrictions
  }
}

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** The line of an outgoing message that is easiest to recognise again in the thread. */
export function replyNeedle(message: string): string {
  const lines = message
    .split('\n')
    .map(squash)
    .filter((line) => line && !/^(min|max) lane$/.test(line) && line !== 'Attached files:');
  const longest = lines.reduce((best, line) => (line.length > best.length ? line : best), '');
  return longest.slice(0, 120);
}

function readUnconfirmed(cardId: string, askMessageId: string | null): UnconfirmedSend | null {
  const mem = unconfirmedMemory.get(cardId);
  if (mem) {
    if ((mem.expectedAskMessageId ?? null) === (askMessageId ?? null)) return mem;
    unconfirmedMemory.delete(cardId);
  }
  try {
    const raw = window.sessionStorage.getItem(UNCONFIRMED_KEY(cardId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UnconfirmedSend;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.outgoing !== 'string') return null;
    if ((parsed.expectedAskMessageId ?? null) !== (askMessageId ?? null)) {
      window.sessionStorage.removeItem(UNCONFIRMED_KEY(cardId));
      return null;
    }
    unconfirmedMemory.set(cardId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function writeUnconfirmed(cardId: string, value: UnconfirmedSend | null): void {
  if (value === null) {
    unconfirmedMemory.delete(cardId);
    try {
      window.sessionStorage.removeItem(UNCONFIRMED_KEY(cardId));
    } catch {
      // ignore storage restrictions
    }
    notifyUnconfirmed(cardId, null);
    return;
  }
  unconfirmedMemory.set(cardId, value);
  try {
    window.sessionStorage.setItem(UNCONFIRMED_KEY(cardId), JSON.stringify(value));
  } catch {
    // ignore storage restrictions
  }
  notifyUnconfirmed(cardId, value);
}

function basenameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function stripEnvelopeForMatch(message: string): string {
  const lines = message
    .split('\n')
    .map(squash)
    .filter(Boolean);
  const kept: string[] = [];
  let inAttachments = false;
  for (const line of lines) {
    if (/^(?:min|max)\s+lane$/i.test(line)) continue;
    if (/^Attached files:$/i.test(line)) {
      inAttachments = true;
      continue;
    }
    if (inAttachments && line.startsWith('- ')) continue;
    inAttachments = false;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

/**
 * Verifies whether a user turn in the thread matches a timed-out outgoing send.
 * - When attachments are present, every uploaded attachment basename must appear in the thread
 *   message (works even when the server resolves a symlinked uploads path, and prevents files-only
 *   replies from matching unrelated attachments).
 * - Short replies (< 24 chars, e.g. "yes") require an exact full-message or whole-line match so
 *   they never match unrelated words like "yesterday was fine".
 */
export function matchesOutgoingMessage(
  threadMessageText: string,
  outgoingText: string,
  _needle: string,
  attachments: string[] = []
): boolean {
  const msgSq = squash(threadMessageText);
  const outSq = squash(outgoingText);
  if (!msgSq || !outSq) return false;

  if (attachments.length > 0) {
    for (const att of attachments) {
      const base = basenameOf(att);
      if (!base || !threadMessageText.includes(base)) return false;
    }
  }

  if (msgSq === outSq) return true;

  const coreMsgSq = squash(stripEnvelopeForMatch(threadMessageText));
  const coreOutSq = squash(stripEnvelopeForMatch(outgoingText));
  if (!coreOutSq) {
    return attachments.length > 0 && coreMsgSq === '';
  }
  return coreMsgSq === coreOutSq;
}

interface UseCardReplyArgs {
  card: InboxCard;
  decision: DecisionDraftState;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** Called after a reply went out, so the thread view can load it. */
  onSent?: () => void;
  /** Known thread message IDs loaded before dispatch, used as a pre-send cursor for 504 Verify. */
  knownMessageIds?: string[];
  /** True when the thread timeline successfully loaded before send. */
  timelineReady?: boolean;
  /** Optional optimistic chat queue. When supplied, `submit` enqueues immediately and dispatches FIFO. */
  queue?: MessageQueueState;
  /** Optional explicit keep-open override for ongoing live conversation. */
  keepOpen?: boolean;
}

/**
 * Everything that leaves the detail pane goes through here: one `submit` shared by the decision
 * panel's Send button, Enter in the composer and Cmd+Enter from anywhere. Answers go to the
 * decide endpoint, a reply with no answers to the reply endpoint, and both carry the ask the
 * operator was looking at, so the server refuses a reply to an ask that has since changed.
 */
export function useCardReply({
  card,
  decision,
  onSnapshot,
  onSent,
  knownMessageIds = [],
  timelineReady = false,
  queue,
  keepOpen = false,
}: UseCardReplyArgs) {
  const initialStaged = getStagedCardAttachments<UploadState>(card.id, card.askMessageId ?? null);
  const [files, setFilesState] = useState<File[]>(() => initialStaged?.files ?? []);
  const [uploads, setUploads] = useState<Record<string, UploadState>>(() => initialStaged?.uploads ?? {});
  const [lane, setLaneState] = useState<'min' | 'max' | null>(() => initialStaged?.lane ?? null);
  const [sending, setSending] = useState(false);
  const [unconfirmed, setUnconfirmedState] = useState<UnconfirmedSend | null>(() =>
    readUnconfirmed(card.id, card.askMessageId ?? null)
  );
  const historyScopeKey = sentHistoryScopeKey(card);
  const [checking, setChecking] = useState(false);
  const [history, setHistory] = useState<string[]>(() => getScopedSentHistory(historyScopeKey));
  const toastLink = useMemo(() => cardToastRef(card), [card]);

  const setUnconfirmed = useCallback(
    (next: UnconfirmedSend | null | ((prev: UnconfirmedSend | null) => UnconfirmedSend | null)) => {
      setUnconfirmedState((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        writeUnconfirmed(card.id, resolved);
        return resolved;
      });
    },
    [card.id]
  );

  const inFlight = useRef(false);
  const filesRef = useRef<File[]>(files);
  filesRef.current = files;
  const uploadsRef = useRef<Record<string, UploadState>>(uploads);
  uploadsRef.current = uploads;
  const laneRef = useRef<'min' | 'max' | null>(lane);
  laneRef.current = lane;
  const noteRef = useRef<string>(decision.draft.note);
  noteRef.current = decision.draft.note;
  const knownMessageIdsRef = useRef<string[]>(knownMessageIds);
  knownMessageIdsRef.current = knownMessageIds;
  const timelineReadyRef = useRef<boolean>(timelineReady);
  timelineReadyRef.current = timelineReady;
  const controllers = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);

  const syncStagedStore = useCallback(
    (
      nextFiles: File[],
      nextUploads: Record<string, UploadState>,
      nextLane: 'min' | 'max' | null,
      targetCardId = card.id,
      targetAskId: string | null = card.askMessageId ?? null
    ) => {
      setStagedCardAttachments<UploadState>(targetCardId, {
        askMessageId: targetAskId,
        files: nextFiles,
        uploads: nextUploads,
        lane: nextLane,
      });
    },
    [card.id, card.askMessageId]
  );

  const setLane = useCallback(
    (next: 'min' | 'max' | null) => {
      laneRef.current = next;
      setLaneState(next);
      syncStagedStore(filesRef.current, uploadsRef.current, next);
    },
    [syncStagedStore]
  );

  useEffect(() => {
    mounted.current = true;
    const onUnconfirmed = (changedCardId: string, value: UnconfirmedSend | null) => {
      if (changedCardId !== boundAskRef.current.cardId) return;
      if (value && (value.expectedAskMessageId ?? null) !== (boundAskRef.current.askMessageId ?? null)) {
        return;
      }
      setUnconfirmedState(value);
    };
    unconfirmedListeners.add(onUnconfirmed);
    return () => {
      mounted.current = false;
      unconfirmedListeners.delete(onUnconfirmed);
      // Do NOT abort in-flight uploads on card switch; let them resolve into the staged store so returning preserves them.
    };
  }, []);

  const upload = useCallback(
    (file: File) => {
      const key = fileKey(file);
      const snapCardId = boundAskRef.current.cardId;
      const snapAskId = boundAskRef.current.askMessageId;
      const controller = new AbortController();
      controllers.current.get(key)?.abort();
      controllers.current.set(key, controller);
      setUploads((current) => {
        const next: Record<string, UploadState> = { ...current, [key]: { status: 'uploading' } };
        uploadsRef.current = next;
        syncStagedStore(filesRef.current, next, laneRef.current, snapCardId, snapAskId);
        return next;
      });
      api
        .uploadFile(file, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          const existing = getStagedCardAttachments<UploadState>(snapCardId, snapAskId);
          if (existing) {
            const nextUploads: Record<string, UploadState> = {
              ...existing.uploads,
              [key]: { status: 'ready', path: res.path },
            };
            setStagedCardAttachments(snapCardId, { ...existing, uploads: nextUploads });
          }
          if (!mounted.current || boundAskRef.current.cardId !== snapCardId) return;
          setUploads((current) => {
            const next: Record<string, UploadState> = { ...current, [key]: { status: 'ready', path: res.path } };
            uploadsRef.current = next;
            return next;
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          const message = err instanceof Error && err.message ? err.message : 'Upload failed';
          const existing = getStagedCardAttachments<UploadState>(snapCardId, snapAskId);
          if (existing) {
            const nextUploads: Record<string, UploadState> = {
              ...existing.uploads,
              [key]: { status: 'error', message },
            };
            setStagedCardAttachments(snapCardId, { ...existing, uploads: nextUploads });
          }
          if (!mounted.current || boundAskRef.current.cardId !== snapCardId) return;
          setUploads((current) => {
            const next: Record<string, UploadState> = { ...current, [key]: { status: 'error', message } };
            uploadsRef.current = next;
            return next;
          });
        })
        .finally(() => {
          if (controllers.current.get(key) === controller) controllers.current.delete(key);
        });
    },
    [syncStagedStore]
  );

  /** The composer's file list changed: start what is new, drop what was removed, notify on any omission. */
  const setFiles = useCallback(
    (next: File[]) => {
      const accepted: File[] = [];
      const unsupported: string[] = [];
      const tooLarge: string[] = [];
      let overflowCount = 0;

      for (const file of next) {
        if (!isAcceptedFile(file)) {
          unsupported.push(file.name);
        } else if (file.size > MAX_UPLOAD_BYTES) {
          tooLarge.push(file.name);
        } else if (accepted.length >= MAX_UPLOAD_FILES) {
          overflowCount += 1;
        } else {
          accepted.push(file);
        }
      }

      const warnings: string[] = [];
      if (unsupported.length > 0) {
        warnings.push(
          unsupported.length === 1
            ? `${unsupported[0]} is not a supported file type.`
            : `${unsupported.length} unsupported files skipped (${unsupported.slice(0, 2).join(', ')}).`
        );
      }
      if (tooLarge.length > 0) {
        warnings.push(
          tooLarge.length === 1
            ? `${tooLarge[0]} is over 15 MB.`
            : `${tooLarge.length} files are over 15 MB.`
        );
      }
      if (overflowCount > 0) {
        warnings.push(
          `Up to ${MAX_UPLOAD_FILES} files can be attached at once (${overflowCount} omitted).`
        );
      }
      if (warnings.length > 0) {
        cardToast.warning('Some files were not attached', {
          ...toastLink,
          description: warnings.join(' '),
        });
      }

      const current = filesRef.current;
      const before = new Set(current.map(fileKey));
      const after = new Set(accepted.map(fileKey));
      for (const file of current) {
        const key = fileKey(file);
        if (after.has(key)) continue;
        controllers.current.get(key)?.abort();
        controllers.current.delete(key);
      }
      filesRef.current = accepted;
      setFilesState(accepted);
      const keptUploads: Record<string, UploadState> = {};
      for (const key of after) {
        if (uploadsRef.current[key]) keptUploads[key] = uploadsRef.current[key];
      }
      uploadsRef.current = keptUploads;
      setUploads(keptUploads);
      syncStagedStore(accepted, keptUploads, laneRef.current);
      for (const file of accepted) {
        if (!before.has(fileKey(file)) || !keptUploads[fileKey(file)]) {
          upload(file);
        }
      }
    },
    [upload, syncStagedStore, toastLink]
  );

  const clearFiles = useCallback(() => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    filesRef.current = [];
    uploadsRef.current = {};
    setFilesState([]);
    setUploads({});
    syncStagedStore([], {}, laneRef.current);
  }, [syncStagedStore]);

  const clearDraftAfterEnqueue = useCallback(() => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    filesRef.current = [];
    uploadsRef.current = {};
    laneRef.current = null;
    setFilesState([]);
    setUploads({});
    setLaneState(null);
    setStagedCardAttachments(card.id, null);
  }, [card.id]);

  // Bind pending timeouts, staged attachments, and lane switches strictly to the ask they were
  // created against. When a newer ask arrives on the same card, clear stale state so a retry can
  // never answer ask B with ask A's reply. Switching to another card restores that card's staged files.
  const boundAskRef = useRef<{ cardId: string; askMessageId: string | null }>({
    cardId: card.id,
    askMessageId: card.askMessageId ?? null,
  });
  useEffect(() => {
    const nextAsk = card.askMessageId ?? null;
    // Always prune stale ask-A timed-out/failed bubbles on mount, card switch, or ask change so
    // ask B is never blocked by an un-verifiable persisted bubble from an earlier ask.
    clearStaleOutboxForAsk(card.id, nextAsk);
    if (boundAskRef.current.cardId === card.id && boundAskRef.current.askMessageId !== nextAsk) {
      boundAskRef.current = { cardId: card.id, askMessageId: nextAsk };
      clearDraftAfterEnqueue();
      setUnconfirmed((prev) => {
        if (prev) {
          cardToast.warning('This card updated with a newer ask', {
            ...toastLink,
            description: 'Cleared the previous unconfirmed reply. Review the new ask before responding.',
          });
        }
        return null;
      });
    } else if (boundAskRef.current.cardId !== card.id) {
      boundAskRef.current = { cardId: card.id, askMessageId: nextAsk };
      const restored = getStagedCardAttachments<UploadState>(card.id, nextAsk);
      const nextFiles = restored?.files ?? [];
      const nextUploads = restored?.uploads ?? {};
      const nextLane = restored?.lane ?? null;
      filesRef.current = nextFiles;
      uploadsRef.current = nextUploads;
      laneRef.current = nextLane;
      setFilesState(nextFiles);
      setUploads(nextUploads);
      setLaneState(nextLane);
      setUnconfirmedState(readUnconfirmed(card.id, nextAsk));
      setHistory(getScopedSentHistory(historyScopeKey));
    }
  }, [card.id, card.askMessageId, clearDraftAfterEnqueue, setUnconfirmed, historyScopeKey, toastLink]);

  const addFiles = useCallback(
    (incoming: File[]) => {
      if (incoming.length === 0) return;
      const have = new Set(filesRef.current.map(fileKey));
      const fresh = incoming.filter((file) => !have.has(fileKey(file)));
      if (fresh.length > 0) setFiles([...filesRef.current, ...fresh]);
    },
    [setFiles]
  );

  const retryUpload = useCallback(
    (file: File) => {
      upload(file);
    },
    [upload]
  );

  const uploadingCount = files.filter((file) => uploads[fileKey(file)]?.status !== 'ready' && uploads[fileKey(file)]?.status !== 'error').length;
  const failedFiles = files.filter((file) => uploads[fileKey(file)]?.status === 'error');
  const readyPaths = useMemo(
    () =>
      files
        .map((file) => uploads[fileKey(file)])
        .filter((state): state is { status: 'ready'; path: string } => state?.status === 'ready')
        .map((state) => state.path),
    [files, uploads]
  );

  const note = decision.draft.note;
  const hasNote = note.trim().length > 0;
  const open = card.status === 'open';

  /** The message the agent receives if the operator sends now, for the live preview. */
  const previewText = useMemo(
    () =>
      previewReply(decision.rows, decision.selections, {
        note,
        lane,
        attachments: files.map((file) => {
          const state = uploads[fileKey(file)];
          return state?.status === 'ready' ? state.path : file.name;
        }),
      }),
    [decision.rows, decision.selections, note, lane, files, uploads]
  );

  const refresh = useCallback(async () => {
    try {
      onSnapshot(await api.getSnapshot());
    } catch {
      // The regular poll will catch up.
    }
  }, [onSnapshot]);

  const recordDeliveredFromQueue = useCallback(
    (payload: QueueDispatchPayload) => {
      if (payload.text.trim()) {
        rememberSentForScope(historyScopeKey, payload.text);
        if (mounted.current) setHistory(getScopedSentHistory(historyScopeKey));
      }
      writeUnconfirmed(card.id, null);
      if (mounted.current) setUnconfirmedState(null);
    },
    [card.id, historyScopeKey]
  );

  const recordUnconfirmedFromQueue = useCallback(
    (payload: QueueDispatchPayload, startedAt: number) => {
      // Preserve an existing stored record (with its original preSendMessageIds) on reload hydration.
      const existing = readUnconfirmed(card.id, payload.expectedAskMessageId);
      if (existing && existing.outgoing === payload.outgoingText) {
        if (mounted.current) setUnconfirmedState(existing);
        return;
      }
      const record: UnconfirmedSend = {
        selections: payload.decisions ?? [],
        note: payload.text,
        lane: payload.lane,
        attachments: payload.attachments.map((a) => a.path),
        expectedAskMessageId: payload.expectedAskMessageId,
        clientRequestId: payload.clientRequestId,
        startedAt,
        outgoing: payload.outgoingText,
        needle: replyNeedle(payload.outgoingText),
        preSendMessageIds: payload.preSendMessageIds ?? knownMessageIdsRef.current.slice(-60),
        hasPreSendBaseline: payload.hasPreSendBaseline ?? timelineReadyRef.current,
        checked: 'not_yet',
      };
      writeUnconfirmed(card.id, record);
      if (
        mounted.current &&
        boundAskRef.current.cardId === card.id &&
        boundAskRef.current.askMessageId === payload.expectedAskMessageId
      ) {
        setUnconfirmedState(record);
      }
    },
    [card.id]
  );

  const dispatch = useCallback(
    async (payload: PendingSend): Promise<boolean> => {
      if (inFlight.current || inFlightCardSends.has(card.id)) return false;
      inFlight.current = true;
      inFlightCardSends.add(card.id);
      setSending(true);
      const startedAt = Date.now();
      const preSendMessageIds = knownMessageIdsRef.current.slice(-60);
      const hasPreSendBaseline = timelineReadyRef.current;
      const expectedAskMessageId = payload.expectedAskMessageId;
      const attachments = payload.attachments.map((path) => ({ path }));
      const clientRequestId =
        payload.clientRequestId ??
        `req-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const markDoneOnReply =
        !keepOpen && !shouldKeepCardOpenOnReply(card, decision.pending.length, payload.note);
      const outgoing =
        payload.selections.length > 0
          ? previewReply(decision.rows, payload.selections, payload)
          : [
              payload.lane ? `${payload.lane} lane` : '',
              payload.note || FILES_ONLY_MESSAGE,
              payload.attachments.length > 0
                ? `Attached files:\n${payload.attachments.map((p) => `- ${p}`).join('\n')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n');
      try {
        if (payload.selections.length > 0) {
          const result = await api.decideCard(card.id, {
            decisions: payload.selections,
            expectedAskMessageId,
            note: payload.note || undefined,
            lane: payload.lane,
            attachments,
            clientRequestId,
          });
          onSnapshot(result.snapshot);
          const count = payload.selections.length;
          if (result.allResolved) {
            cardToast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, {
              ...toastLink,
              description: 'Card closed.',
            });
          } else {
            const left = remainingAfter(decision.rows, payload.selections);
            cardToast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, {
              ...toastLink,
              description: left > 0 ? `${left} ${left === 1 ? 'item is' : 'items are'} still open on this card.` : undefined,
            });
          }
          if (result.askSuperseded) {
            cardToast.warning('The agent asked again while you answered', {
              ...toastLink,
              description: 'Your reply went through. The card stays open with the newer ask.',
            });
          }
        } else {
          const result = await api.replyCard(card.id, payload.note || FILES_ONLY_MESSAGE, {
            expectedAskMessageId,
            markDone: markDoneOnReply,
            lane: payload.lane,
            attachments,
            clientRequestId,
          });
          onSnapshot(result.snapshot);
          cardToast.success(
            card.threadId
              ? result.keptOpen
                ? 'Message sent to thread'
                : 'Reply sent to T3 thread'
              : 'Reply recorded',
            toastLink
          );
          if (result.askSuperseded) {
            cardToast.warning('The agent asked again while you replied', {
              ...toastLink,
              description: 'Your reply went through. The card stays open with the newer ask.',
            });
          }
        }
        rememberSentForScope(historyScopeKey, payload.note);
        writeUnconfirmed(card.id, null);
        if (mounted.current) {
          setHistory(getScopedSentHistory(historyScopeKey));
          // Preserve any NEW text typed by the operator while the request was in flight!
          const liveNote = noteRef.current;
          const typedWhileInFlight = liveNote.trim() && liveNote.trim() !== payload.note.trim() ? liveNote : '';
          decision.clear();
          if (typedWhileInFlight) decision.setNote(typedWhileInFlight);
          clearDraftAfterEnqueue();
          setUnconfirmedState(null);
        }
        onSent?.();
        return true;
      } catch (err) {
        const isApiErr = err instanceof ApiError;
        const status = isApiErr ? err.status : 0;
        const message = err instanceof Error && err.message ? err.message : 'Request failed';
        const isUncertainDelivery =
          status === 504 ||
          status === 0 ||
          !isApiErr ||
          !err.isServerJsonError ||
          (status >= 500 && !err.dispatchFailedBeforeDelivery);
        if (isUncertainDelivery && card.threadId) {
          const record: UnconfirmedSend = {
            ...payload,
            clientRequestId,
            startedAt,
            outgoing,
            needle: replyNeedle(outgoing),
            preSendMessageIds,
            hasPreSendBaseline,
            checked: 'not_yet',
          };
          writeUnconfirmed(card.id, record);
          if (mounted.current && boundAskRef.current.cardId === card.id && boundAskRef.current.askMessageId === expectedAskMessageId) {
            setUnconfirmedState(record);
          } else {
            cardToast.warning('Delivery could not be confirmed on another card', {
              ...toastLink,
              description: 'Return to that card to verify before sending again.',
            });
          }
        } else if (status === 409) {
          writeUnconfirmed(card.id, null);
          if (mounted.current) setUnconfirmedState(null);
          cardToast.error('This card changed', { ...toastLink, description: message });
          void refresh();
        } else {
          cardToast.error('Reply not sent', { ...toastLink, description: message });
        }
        return false;
      } finally {
        inFlight.current = false;
        inFlightCardSends.delete(card.id);
        if (mounted.current) setSending(false);
      }
    },
    [card, decision, keepOpen, onSnapshot, onSent, refresh, clearDraftAfterEnqueue, historyScopeKey, toastLink]
  );

  const noThreadLinked = !card.threadId && (card.kind === 'auth_grant' || card.kind === 'connector_alert');

  /**
   * Send what the operator has prepared. With `only`, send exactly those answers (the "Take all
   * defaults" button) together with the note and files. Returns whether it went out.
   */
  const submit = useCallback(
    async (only?: DecisionSelection[]): Promise<boolean> => {
      if (inFlight.current || inFlightCardSends.has(card.id) || !open) return false;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        cardToast.warning('You are offline', {
          ...toastLink,
          description: 'Your draft is preserved in the composer. Reconnect before sending.',
        });
        return false;
      }
      const selections = only ?? decision.selections;
      const text = note.trim();
      if (selections.length === 0 && hasUnavailableReplyDestination(card, text)) {
        cardToast.error('No T3 thread is linked to this card', {
          ...toastLink,
          description: 'This card cannot dispatch follow-ups to an agent. Complete the sign-in directly, then mark done or confirm completion.',
        });
        return false;
      }
      const liveUnconfirmed = unconfirmed ?? readUnconfirmed(card.id, card.askMessageId ?? null);
      if (liveUnconfirmed !== null) {
        if (!unconfirmed) setUnconfirmedState(liveUnconfirmed);
        cardToast.warning('Previous reply was not confirmed in time', {
          ...toastLink,
          description: 'Click Verify, Retry, or Dismiss in the banner before sending again.',
        });
        return false;
      }
      if (!only && decision.problems.length > 0) {
        cardToast.warning(decision.problems[0].message, toastLink);
        return false;
      }
      if (uploadingCount > 0) {
        cardToast.warning('Files are still uploading', { ...toastLink, description: 'Send again in a moment.' });
        return false;
      }
      if (failedFiles.length > 0) {
        cardToast.warning('A file did not upload', {
          ...toastLink,
          description: 'Remove it or attach it again before sending.',
        });
        return false;
      }
      if (text.length > MAX_REPLY_CHARS) {
        cardToast.warning('Message is too long', {
          ...toastLink,
          description: `Shorten your message to ${MAX_REPLY_CHARS.toLocaleString()} characters or fewer (currently ${text.length.toLocaleString()}).`,
        });
        return false;
      }
      if (selections.length === 0 && !text && readyPaths.length === 0) return false;

      if (queue) {
        const attachments = readyPaths.map((path) => ({ path }));
        const outgoingText =
          selections.length > 0
            ? previewReply(decision.rows, selections, { note: text, lane, attachments: readyPaths })
            : [
                lane ? `${lane} lane` : '',
                text || FILES_ONLY_MESSAGE,
                readyPaths.length > 0
                  ? `Attached files:\n${readyPaths.map((p) => `- ${p}`).join('\n')}`
                  : '',
              ]
                .filter(Boolean)
                .join('\n\n');
        const markDoneOnReply =
          selections.length === 0 &&
          !keepOpen &&
          !shouldKeepCardOpenOnReply(card, decision.pending.length, text);
        queue.enqueue({
          kind: selections.length > 0 ? 'decide' : 'reply',
          text,
          outgoingText,
          expectedAskMessageId: card.askMessageId ?? null,
          markDone: selections.length > 0 ? !keepOpen : markDoneOnReply,
          lane,
          attachments,
          decisions: selections.length > 0 ? selections : undefined,
          remainingAfterDecide:
            selections.length > 0 ? remainingAfter(decision.rows, selections) : undefined,
          preSendMessageIds: knownMessageIdsRef.current.slice(-60),
          hasPreSendBaseline: timelineReadyRef.current,
          files: filesRef.current.slice(),
        });
        return true;
      }

      return dispatch({
        selections,
        note: text,
        lane,
        attachments: readyPaths,
        expectedAskMessageId: card.askMessageId ?? null,
      });
    },
    [
      card,
      open,
      unconfirmed,
      decision.problems,
      decision.selections,
      decision.rows,
      decision.pending.length,
      uploadingCount,
      failedFiles.length,
      note,
      readyPaths,
      lane,
      queue,
      keepOpen,
      dispatch,
      toastLink,
    ]
  );

  /** After a timeout: look in the thread before offering to send again. */
  const checkUnconfirmed = useCallback(async () => {
    const pending = unconfirmed;
    if (!pending || !card.threadId || checking) return;
    const snapCardId = card.id;
    const snapAsk = card.askMessageId ?? null;
    setChecking(true);
    try {
      const res = await api.getThreadMessages(card.threadId, 30);
      if (
        !mounted.current ||
        boundAskRef.current.cardId !== snapCardId ||
        boundAskRef.current.askMessageId !== snapAsk
      ) {
        return;
      }
      const preSendSet = new Set(pending.preSendMessageIds ?? []);
      const minCreatedAt = pending.hasPreSendBaseline ? pending.startedAt - 10_000 : pending.startedAt;
      const landed = res.messages.some(
        (message) =>
          message.role === 'user' &&
          !preSendSet.has(message.id) &&
          Date.parse(message.createdAt) >= minCreatedAt &&
          matchesOutgoingMessage(message.text, pending.outgoing, pending.needle, pending.attachments)
      );
      if (landed) {
        rememberSentForScope(historyScopeKey, pending.note);
        setHistory(getScopedSentHistory(historyScopeKey));
        // Preserve any newer draft text the operator typed into the composer after the timed-out send.
        const liveNote = noteRef.current;
        const typedAfterTimeout =
          liveNote.trim() && liveNote.trim() !== pending.note.trim() ? liveNote : '';
        decision.clear();
        if (typedAfterTimeout) decision.setNote(typedAfterTimeout);
        if (!queue) clearDraftAfterEnqueue();
        resolveUnconfirmedOutboxItems(card.id);
        setUnconfirmed(null);
        cardToast.success('The reply reached the thread', {
          ...toastLink,
          description: 'Nothing was sent twice.',
        });
        try {
          onSnapshot(await api.syncNow());
        } catch {
          void refresh();
        }
        onSent?.();
      } else {
        setUnconfirmed({ ...pending, checked: 'missing' });
      }
    } catch (err) {
      cardToast.error('Could not read the thread', {
        ...toastLink,
        description: err instanceof Error ? err.message : 'Try again in a moment.',
      });
    } finally {
      if (mounted.current) setChecking(false);
    }
  }, [
    unconfirmed,
    card.id,
    card.threadId,
    card.askMessageId,
    checking,
    decision,
    onSnapshot,
    onSent,
    refresh,
    clearDraftAfterEnqueue,
    setUnconfirmed,
    historyScopeKey,
    toastLink,
  ]);

  const retryUnconfirmed = useCallback(async () => {
    const pending = unconfirmed;
    if (!pending) return;
    if ((card.askMessageId ?? null) !== pending.expectedAskMessageId) {
      resolveUnconfirmedOutboxItems(card.id);
      setUnconfirmed(null);
      cardToast.error('This card changed', {
        ...toastLink,
        description: 'A newer ask arrived before retrying. Review the card before sending.',
      });
      void refresh();
      return;
    }
    const ok = await dispatch(pending);
    if (ok) resolveUnconfirmedOutboxItems(card.id);
  }, [unconfirmed, card.id, card.askMessageId, dispatch, refresh, setUnconfirmed, toastLink]);

  const dismissUnconfirmed = useCallback(() => {
    resolveUnconfirmedOutboxItems(card.id);
    setUnconfirmed(null);
  }, [card.id, setUnconfirmed]);

  const effectiveSending = sending || Boolean(queue?.sending);
  const canSendText =
    open &&
    !effectiveSending &&
    unconfirmed === null &&
    note.length <= MAX_REPLY_CHARS &&
    (hasNote || files.length > 0 || decision.selections.length > 0);

  return {
    note,
    setNote: decision.setNote,
    hasNote,
    files,
    setFiles,
    addFiles,
    clearDraftAfterEnqueue,
    recordDeliveredFromQueue,
    recordUnconfirmedFromQueue,
    uploads,
    retryUpload,
    uploadingCount,
    failedFiles,
    lane,
    setLane,
    sending: effectiveSending,
    open,
    destinationUnavailable: noThreadLinked,
    canSendText,
    previewText,
    history,
    submit,
    unconfirmed,
    checking,
    checkUnconfirmed,
    retryUnconfirmed,
    dismissUnconfirmed,
    /** Typed text, files or a staged lane that would be lost by leaving. */
    dirty: hasNote || files.length > 0 || lane !== null,
  };
}

export type CardReplyState = ReturnType<typeof useCardReply>;
