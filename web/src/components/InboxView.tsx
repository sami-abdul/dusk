import { EnvironmentCard } from '@/components/environments/EnvironmentCard';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCheck } from 'lucide-react';
import { isHostAlert, onlyClosesByItself } from '@dusk/shared';
import type { ConnectorNudges } from '@/components/connectors/useConnectorNudges';
import { AlertCard } from '@/components/inbox/AlertCard';
import { CardDetail } from '@/components/inbox/CardDetail';
import { InboxQueue, type QueueStatusTab } from '@/components/inbox/InboxQueue';
import {
  lastShown,
  listPlaces,
  openCardFor,
  recallList,
  rememberList,
  revealQueueRow,
} from '@/components/inbox/queue-place';
import { toast } from '@/components/liquid-glass/glass-toast';
import { T3CoverageBanner } from '@/components/T3CoverageBanner';
import { Button } from '@/components/ui/button';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFinger } from '@/hooks/useMediaQuery';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { ApiError, api, type CardStateSnapshot, type ExpectedCardState, formatLocalTime } from '@/lib/api';
import {
  peekChunkReloadCardId,
  persistChunkReloadCardId,
  setActiveChunkRecoveryCardId,
} from '@/lib/chunk-recovery';
import type { Source } from '@/lib/environments-api';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import {
  ensureShortcutGuardInstalled,
  isShortcutSuppressedAfterInvoluntaryBlur,
  notifyEditableContainerUnmounting,
} from '@/lib/shortcut-guard';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import type { CardStatus, DashboardSnapshot, InboxCard } from '@/lib/types';
import { groupOpenCards, sortOpenCards } from '@/lib/urgency';
import { cn } from '@/lib/utils';

interface InboxViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  selectedCardId: string | null;
  jumpRequest: { cardId: string; nonce: number } | null;
  onJumpHandled?: () => void;
  paletteOpen: boolean;
  onSelectCard: (id: string | null) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onOpenHealth: () => void;
  /** Opens Settings on the tidying plan picker. */
  onOpenTidyingPlan?: () => void;
  onBusyChange?: (busy: boolean) => void;
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  /** In-card suggestions to connect a tool a card mentions. */
  connectorNudges?: ConnectorNudges | null;
  onOpenComms?: (id: string) => void;
  /** Opens Settings on Connectors, at the row of this tool or at the top. */
  onOpenConnectors?: (toolId: string | null) => void;
  /** On a phone an open card lies over the whole screen, so the bars behind it take no focus. */
  onCover?: (covered: boolean) => void;
  /** Whether a card is on the screen, beside the list or in its place. */
  onCardShown?: (shown: boolean) => void;
}

const BATCH_CHUNK = 200;

/** The tab a card is listed in. */
function tabOf(card: InboxCard): QueueStatusTab {
  return card.status === 'open' ? 'open' : card.status === 'snoozed' ? 'later' : 'closed';
}

const EMPTY_COPY: Record<QueueStatusTab, { title: string; line: string }> = {
  open: { title: "You're caught up", line: 'Nothing waits on your decision right now.' },
  later: { title: 'Nothing snoozed', line: 'Snoozed items return here until their reminder arrives.' },
  closed: { title: 'Nothing closed', line: 'Completed and hidden cards appear here.' },
};

export interface BatchRestoreRunResult {
  restoredTotal: number;
  skippedTotal: number;
  remainingEntries: CardStateSnapshot[];
  lastSnapshot: DashboardSnapshot | null;
  error: Error | null;
}

export function buildExpectedCardStates(
  ids: readonly string[],
  cards: readonly Pick<InboxCard, 'id' | 'status' | 'updatedAt' | 'askMessageId'>[]
): Record<string, ExpectedCardState> {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const expected: Record<string, ExpectedCardState> = {};
  for (const id of ids) {
    const card = byId.get(id);
    if (!card) continue;
    expected[id] = {
      status: card.status,
      updatedAt: card.updatedAt,
      askMessageId: card.askMessageId ?? null,
    };
  }
  return expected;
}

/**
 * Restores cards in <= `chunkSize` slices, immediately applying every successful chunk's
 * snapshot to UI state (even when SSE is down) and returning only the unfinished remaining
 * entries if a later chunk fails.
 */
export async function runChunkedBatchRestore(args: {
  entries: CardStateSnapshot[];
  chunkSize?: number;
  onSnapshot: (snap: DashboardSnapshot) => void;
  restoreChunk?: (chunk: CardStateSnapshot[]) => Promise<{
    ok: boolean;
    restoredCount: number;
    skippedCount: number;
    snapshot: DashboardSnapshot;
  }>;
}): Promise<BatchRestoreRunResult> {
  const chunkSize = args.chunkSize ?? BATCH_CHUNK;
  const restore = args.restoreChunk ?? api.batchRestoreCardStates;
  let restoredTotal = 0;
  let skippedTotal = 0;
  let lastSnapshot: DashboardSnapshot | null = null;
  let remainingEntries: CardStateSnapshot[] = [];
  let failure: Error | null = null;

  for (let i = 0; i < args.entries.length; i += chunkSize) {
    const chunk = args.entries.slice(i, i + chunkSize);
    try {
      const restored = await restore(chunk);
      restoredTotal += restored.restoredCount;
      skippedTotal += restored.skippedCount;
      lastSnapshot = restored.snapshot;
      args.onSnapshot(restored.snapshot);
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err));
      remainingEntries = args.entries.slice(i);
      break;
    }
  }

  return {
    restoredTotal,
    skippedTotal,
    remainingEntries,
    lastSnapshot,
    error: failure,
  };
}

/**
 * Runs a chunked batch-undo with immediate per-chunk snapshot updates and a partial-failure
 * toast reporting restored, skipped, and remaining counts plus a Retry action for ONLY the
 * unfinished remaining entries.
 */
export async function executeBatchUndoWithToast(args: {
  entries: CardStateSnapshot[];
  chunkSize?: number;
  onSnapshot: (snap: DashboardSnapshot) => void;
  restoreChunk?: (chunk: CardStateSnapshot[]) => Promise<{
    ok: boolean;
    restoredCount: number;
    skippedCount: number;
    snapshot: DashboardSnapshot;
  }>;
  priorRestored?: number;
  priorSkipped?: number;
}): Promise<BatchRestoreRunResult> {
  const result = await runChunkedBatchRestore({
    entries: args.entries,
    chunkSize: args.chunkSize,
    onSnapshot: args.onSnapshot,
    restoreChunk: args.restoreChunk,
  });
  const restoredTotal = (args.priorRestored ?? 0) + result.restoredTotal;
  const skippedTotal = (args.priorSkipped ?? 0) + result.skippedTotal;
  const remainingCount = result.remainingEntries.length;

  if (result.error) {
    const retryAction =
      remainingCount > 0
        ? {
            label: 'Retry',
            onAction: async () => {
              await executeBatchUndoWithToast({
                entries: result.remainingEntries,
                chunkSize: args.chunkSize,
                onSnapshot: args.onSnapshot,
                restoreChunk: args.restoreChunk,
                priorRestored: restoredTotal,
                priorSkipped: skippedTotal,
              });
            },
          }
        : undefined;
    const summary = `${restoredTotal} restored, ${skippedTotal} skipped, ${remainingCount} remaining`;
    if (restoredTotal > 0 || skippedTotal > 0) {
      toast.warning(`Batch undo partially completed (${summary})`, {
        description: result.error.message,
        action: retryAction,
      });
    } else {
      toast.error(`Batch undo failed (${summary})`, {
        description: result.error.message,
        action: retryAction,
      });
    }
    return result;
  }

  if (restoredTotal > 0) {
    toast.success(`Restored ${restoredTotal} card${restoredTotal === 1 ? '' : 's'}`, {
      description:
        skippedTotal > 0
          ? `${skippedTotal} skipped because they changed after the batch`
          : undefined,
    });
  } else {
    toast('Nothing to undo', {
      description: 'Selected cards already changed after the batch action.',
    });
  }
  return result;
}

/**
 * Handles `j`/`k`/`ArrowDown`/`ArrowUp` queue stepping while preserving normal text entry
 * inside inputs, textareas, selects, and contentEditable elements.
 */
export function handleInboxQueueNavigationKey(args: {
  event: Pick<
    KeyboardEvent,
    'key' | 'defaultPrevented' | 'target' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'preventDefault'
  >;
  cards: ReadonlyArray<{ id: string }>;
  activeCardId: string | null;
  selectMode: boolean;
  container: ParentNode | null;
  onSelectCard: (id: string) => void;
}): { selectedId: string | null; synced: boolean } {
  const { event, cards, activeCardId, selectMode, container, onSelectCard } = args;
  if (event.defaultPrevented) return { selectedId: null, synced: false };
  const targetEl =
    event.target && typeof (event.target as Element).closest === 'function'
      ? (event.target as Element)
      : null;
  const targetIsTyping =
    (typeof Element !== 'undefined' && isTypingTarget(event.target)) ||
    Boolean((event.target as HTMLElement | null)?.isContentEditable) ||
    Boolean(targetEl?.closest('input, textarea, select, [contenteditable]'));
  const targetIsOverlay =
    (typeof Element !== 'undefined' && isOverlayTarget(event.target)) ||
    Boolean(targetEl?.closest('[role="dialog"], [role="menu"], [role="listbox"], [data-lightbox]'));
  if (targetIsTyping || targetIsOverlay) {
    return { selectedId: null, synced: false };
  }
  if (!isPlainKey(event as KeyboardEvent) || event.shiftKey || selectMode || cards.length === 0) {
    return { selectedId: null, synced: false };
  }
  const down = event.key === 'ArrowDown';
  const up = event.key === 'ArrowUp';
  if (down || up) {
    if (targetEl?.closest('[role="region"], [role="toolbar"], [role="tablist"], [role="slider"]')) {
      return { selectedId: null, synced: false };
    }
  }
  const key = event.key.toLowerCase();
  const step = key === 'j' || down ? 1 : key === 'k' || up ? -1 : 0;
  if (step === 0) return { selectedId: null, synced: false };
  event.preventDefault();
  const index = cards.findIndex((c) => c.id === activeCardId);
  const nextIndex =
    index === -1
      ? step > 0
        ? 0
        : cards.length - 1
      : (index + step + cards.length) % cards.length;
  const next = cards[nextIndex];
  onSelectCard(next.id);
  const synced = revealQueueRow(next.id, container);
  return { selectedId: next.id, synced };
}

/**
 * The Inbox: the queue on the left, the open card on the right. This container owns which
 * cards are listed and which one is open; the queue and the card each own their own surface.
 */
const REPLACEMENT_STOP_WORDS = new Set([
  'to', 'in', 'on', 'at', 'of', 'by', 'or', 'is', 'as', 'be', 'we', 'it', 'no', 'so', 'do', 'if',
  'up', 'my', 'an', 'he', 'us', 'sign', 'signin', 'login', 'log', 'aws', 'the', 'for', 'profile',
  'via', 'grant', 'file', 'complete', 'approve', 'account', 'use', 'with', 'this', 'that', 'from',
  'into', 'today', 'tomorrow', 'hour', 'hours', 'minute', 'minutes', 'mins', 'min', 'and', 'you',
  'your', 'please', 'again', 'still', 'now', 'fresh', 'refreshed', 'updated', 'replacement', 'new',
  'latest', 'link', 'url', 'page', 'device', 'code', 'only', 'start', 'time', 'window', 'slot',
  'pkt', 'utc', 'gmt', 'need', 'needs', 'operator', 'wait', 'until',
]);

const URL_IDENTITY_PARAM_RE =
  /^(?:account(?:_?id)?|tenant(?:_?id)?|org|service|provider|login_hint|email|scope|client_id|profile|role|access|permission|permissions|env|environment|region)$/i;

const STABLE_LOGIN_SEGMENTS = new Set([
  'prod', 'production', 'live', 'staging', 'stage', 'dev', 'development', 'qa', 'uat',
  'sandbox', 'test', 'testing', 'preview', 'local', 'admin', 'administrator', 'readonly',
  'read-only', 'reader', 'writer', 'editor', 'viewer', 'owner', 'member', 'billing',
  'ops', 'infra', 'root', 'north', 'south', 'east', 'west', 'central', 'eu', 'us', 'uk',
  'ap', 'apac', 'emea', 'latam', 'default', 'primary', 'secondary', 'personal', 'work',
  'team', 'org', 'enterprise', 'sso', 'oauth', 'oidc', 'saml', 'callback', 'device',
]);

function isStableLoginSegment(seg: string): boolean {
  const lower = seg.toLowerCase();
  if (STABLE_LOGIN_SEGMENTS.has(lower)) return true;
  const parts = lower.split(/[-_]+/).filter(Boolean);
  return parts.length > 1 && parts.every((p) => STABLE_LOGIN_SEGMENTS.has(p));
}

/** Matches server `canonicalLoginUrlIdentity`: preserves host, stable path, and identity params while stripping one-time tokens. */
function canonicalReplacementUrlIdentity(raw: string): string {
  const cleaned = raw.replace(/[.,!?;:)'"`*\]>]+$/g, '');
  try {
    const url = new URL(cleaned);
    const idParams = [...url.searchParams]
      .filter(([k]) => URL_IDENTITY_PARAM_RE.test(k))
      .map(([k, v]) => `${k.toLowerCase()}=${v.toLowerCase()}`)
      .sort()
      .join('&');
    let basePath = url.pathname.replace(/\/+$/, '');
    const hostLower = url.host.toLowerCase();
    // Strip Tailscale one-time `/a/<token>` auth codes ONLY on tailscale.com hosts so generic
    // tenant/account paths like `/a/amber` and `/a/birch` stay distinct.
    if (/(?:^|\.)tailscale\.com$/i.test(hostLower) && /^\/a\/[^/]+$/i.test(basePath)) {
      basePath = '/a';
    } else {
      const m = basePath.match(/^(.*\/(?:device|activate|login|verify|authorize|auth|link))\/([^/]+)$/i);
      if (m && !isStableLoginSegment(m[2])) {
        basePath = m[1];
      }
    }
    return `${hostLower}${basePath.toLowerCase()}|${idParams}`;
  } catch {
    return cleaned.toLowerCase();
  }
}

function extractReplacementUrlScopes(text: string): string[] {
  const urls = [...text.matchAll(/https?:\/\/[^\s)]+/gi)].map((m) => m[0]);
  return [...new Set(urls.map(canonicalReplacementUrlIdentity))].sort();
}

function normalizeReplacementSummary(text: string): string {
  return text
    .toLowerCase()
    .replace(/https?:\/\/[^\s)]+/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}(?:\s*(?:am|pm|pkt|utc|gmt))?\b/gi, ' ')
    .replace(/\b(?:fresh|refreshed|updated|replacement|new|latest|link|url|page|please|again)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function replacementTargetTokens(text: string): Set<string> {
  const norm = normalizeReplacementSummary(text);
  const tokens = new Set<string>();
  for (const word of norm.split(/\s+/)) {
    if (word.length >= 2 && !REPLACEMENT_STOP_WORDS.has(word)) {
      tokens.add(word);
    }
  }
  return tokens;
}

/**
 * When the currently selected card disappears because the agent superseded/refreshed it
 * (e.g. a refreshed AWS sign-in device link for the Amber profile while Birch is also open),
 * find the unique unambiguous newly arrived replacement card for the exact same target
 * (including host + URL identity parameters, account numbers, and 2-letter profile codes)
 * on the same thread so the reader never silently jumps to an unrelated sibling account.
 */
export function findReplacementCard(
  prevCard: InboxCard,
  nextCards: readonly InboxCard[],
  prevIds: ReadonlySet<string>
): InboxCard | null {
  if (!prevCard.threadId) return null;
  const prevText = prevCard.summary || prevCard.title;
  const prevNorm = normalizeReplacementSummary(prevText);
  const prevTokens = replacementTargetTokens(prevText);
  const prevUrlScopes = extractReplacementUrlScopes(`${prevCard.summary}\n${prevCard.body}`);

  const candidates = nextCards.filter((c) => {
    if (c.id === prevCard.id) return false;
    if (c.threadId !== prevCard.threadId || c.kind !== prevCard.kind) return false;
    // Never mistake an already-open sibling card for a newly arrived replacement.
    if (prevIds.size > 0 && prevIds.has(c.id)) return false;
    return true;
  });
  if (candidates.length === 0) return null;

  const matches = candidates.filter((c) => {
    const candUrlScopes = extractReplacementUrlScopes(`${c.summary}\n${c.body}`);
    if (prevUrlScopes.length > 0 || candUrlScopes.length > 0) {
      if (
        prevUrlScopes.length === 0 ||
        prevUrlScopes.length !== candUrlScopes.length ||
        !prevUrlScopes.every((scope, idx) => scope === candUrlScopes[idx])
      ) {
        return false;
      }
    }
    const candText = c.summary || c.title;
    const candNorm = normalizeReplacementSummary(candText);
    if (prevNorm.length >= 8 && candNorm === prevNorm) return true;
    if (prevTokens.size === 0) return false;
    const candTokens = replacementTargetTokens(candText);
    if (candTokens.size !== prevTokens.size) return false;
    for (const tok of prevTokens) {
      if (!candTokens.has(tok)) return false;
    }
    return true;
  });

  return matches.length === 1 ? matches[0] : null;
}

/**
 * The card a link names. A failed run alerts once, maybe before the agent's own report on it arrives.
 * That report then has a card of its own in place of the one the alert names, so the link opens it.
 */
function linkedCard(cards: readonly InboxCard[], id: string): InboxCard | undefined {
  return cards.find((c) => c.id === id) ?? cards.find((c) => {
    const run = (c.metadata?.environment as Source | undefined)?.runId;
    return run !== undefined && id === `${c.threadId}/failed:${run}`;
  });
}

export function InboxView({
  snapshot,
  workspaceFilter,
  selectedCardId,
  jumpRequest,
  onJumpHandled,
  paletteOpen,
  onSelectCard,
  onSnapshot,
  onOpenHealth,
  onOpenTidyingPlan,
  onBusyChange,
  providerCatalog = [],
  onRefreshCatalog,
  connectorNudges = null,
  onOpenComms,
  onOpenConnectors,
  onCover,
  onCardShown,
}: InboxViewProps) {
  // After a reload the card that was on the screen opens again, in its tab. Not when the workspace was
  // changed in another view since: a phone would then show a card nobody opened.
  const [reloadedCardId, setReloadedCardId] = useState(() => {
    const id = selectedCardId || jumpRequest ? null : peekChunkReloadCardId();
    const card = id ? linkedCard(snapshot.cards, id) : undefined;
    return card && (workspaceFilter === 'all' || card.workspace === workspaceFilter) ? card.id : null;
  });
  const [statusTab, setStatusTab] = useState<QueueStatusTab>(() => {
    // Back from another view, or after a reload, the tab stays as it was, also when the open card was
    // closed meanwhile. One that came back to Open takes the tab with it, as it does on the screen.
    const card = jumpRequest
      ? linkedCard(snapshot.cards, jumpRequest.cardId)
      : snapshot.cards.find((c) => c.id === reloadedCardId);
    const { tab } = recallList();
    const left = tab === 'open' || tab === 'later' || tab === 'closed' ? tab : null;
    if (card && (jumpRequest || !left || card.status === 'open')) return tabOf(card);
    return left ?? 'open';
  });
  const [queueQuery, setQueueQuery] = useState('');
  const [threadFilter, setThreadFilter] = useState<{ threadId: string; title: string } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(() =>
    snapshot.cards.some((c) => c.id === reloadedCardId && tabOf(c) === statusTab)
  );
  const [missingJumpCardId, setMissingJumpCardId] = useState<string | null>(null);
  const [isLargeViewport, setIsLargeViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : true
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const phone = usePhoneLayout();
  const touch = useFinger();
  const covering = phone && mobileDetailOpen;
  const area = useVisualViewport(covering);
  useBackLayer(BACK.detail, mobileDetailOpen && !isLargeViewport, () => {
    setMissingJumpCardId(null);
    setMobileDetailOpen(false);
  });
  useBackLayer(BACK.detail, selectMode, () => {
    // The ticks stay until the cards are saved: what could not be saved is tried again from them.
    if (batchBusy) return false;
    setSelectMode(false);
    setSelectedIds(new Set());
    return true;
  });
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => onCover?.(covering), [covering, onCover]);
  useEffect(() => () => onCover?.(false), [onCover]);
  useEffect(() => {
    if (!covering) return;
    // Turning the device can make the card cover the screen, or stop covering it, in the middle of a
    // sentence. A field that has the focus keeps it as long as the card stays on the screen.
    const inOpenCard = () => {
      const card = cardRef.current;
      return Boolean(card?.contains(document.activeElement) && card.getClientRects().length > 0);
    };
    if (inOpenCard()) return;
    const row = document.activeElement;
    cardRef.current?.focus({ preventScroll: true });
    return () => {
      if (!inOpenCard() && row instanceof HTMLElement && row.isConnected) row.focus({ preventScroll: true });
    };
  }, [covering]);
  const [detailBusy, setDetailBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsLargeViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Due chips and urgency are read against the clock, so the clock has to move.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const wsLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of snapshot.workspaces) m.set(w.id, w.label);
    return m;
  }, [snapshot.workspaces]);

  const statusScopedCards = useMemo(() => {
    const matches = snapshot.cards.filter((c) => {
      if (workspaceFilter !== 'all' && c.workspace !== workspaceFilter) return false;
      if (statusTab === 'open') return c.status === 'open';
      if (statusTab === 'later') return c.status === 'snoozed';
      return c.status === 'done' || c.status === 'hidden';
    });
    return statusTab === 'open' ? sortOpenCards(matches, nowMs) : matches;
  }, [snapshot.cards, statusTab, workspaceFilter, nowMs]);

  const threadCardCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of statusScopedCards) {
      if (!c.threadId) continue;
      counts.set(c.threadId, (counts.get(c.threadId) ?? 0) + 1);
    }
    return counts;
  }, [statusScopedCards]);

  const trackerById = useMemo(
    () => new Map(snapshot.trackers.map((t) => [t.id, t])),
    [snapshot.trackers]
  );

  const filteredCards = useMemo(() => {
    const q = queueQuery.trim().toLowerCase();
    return statusScopedCards.filter((c) => {
      // An alert closes once its cause is gone, and not by a tick. Only its row leaves the list
      // while a person ticks others, so the card itself stays open.
      if (selectMode && onlyClosesByItself(c)) return false;
      if (threadFilter && c.threadId !== threadFilter.threadId) return false;
      if (q) {
        const trackerIds = Array.isArray(c.metadata?.trackerItemIds)
          ? (c.metadata.trackerItemIds as unknown[]).map(String)
          : [];
        const linkedTrackers = trackerIds
          .map((tid) => {
            const item = trackerById.get(tid);
            return item ? `${item.issueKey} ${item.title}` : '';
          })
          .join(' ');
        const itemAsks = c.items.map((it) => it.ask).join(' ');
        const hay = `${c.title} ${c.summary} ${c.body ?? ''} ${itemAsks} ${linkedTrackers} ${c.sender ?? ''} ${c.threadTitle ?? ''} ${(c.metadata?.environment as Source | undefined)?.environmentName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [statusScopedCards, threadFilter, queueQuery, trackerById, selectMode]);

  const openSections = useMemo(
    () => (statusTab === 'open' ? groupOpenCards(filteredCards, nowMs) : null),
    [statusTab, filteredCards, nowMs]
  );

  // A batch selection and a thread filter belong to one workspace and one status tab.
  useEffect(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setThreadFilter(null);
  }, [statusTab, workspaceFilter]);

  const selectedVisibleIds = useMemo(
    () => filteredCards.filter((c) => selectedIds.has(c.id)).map((c) => c.id),
    [filteredCards, selectedIds]
  );

  const toggleSelectId = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleBatchStatus = useCallback(
    async (targetStatus: CardStatus, opts?: { snoozedUntil?: string | null; label?: string }) => {
      if (batchBusy || selectedVisibleIds.length === 0) return;
      setBatchBusy(true);
      const allPreviousStates: CardStateSnapshot[] = [];
      let totalUpdated = 0;
      let chunkError: unknown = null;

      try {
        for (let i = 0; i < selectedVisibleIds.length; i += BATCH_CHUNK) {
          const chunk = selectedVisibleIds.slice(i, i + BATCH_CHUNK);
          try {
            const res = await api.batchSetCardStatus(chunk, targetStatus, {
              snoozedUntil: opts?.snoozedUntil ?? null,
              note: `batch_${targetStatus}_in_inbox`,
              expectedCardStates: buildExpectedCardStates(chunk, filteredCards),
            });
            totalUpdated += res.updatedCount;
            allPreviousStates.push(...res.previousStates);
            onSnapshot(res.snapshot);
          } catch (err) {
            chunkError = err;
            break;
          }
        }

        const isConflict = chunkError instanceof ApiError && chunkError.status === 409;
        if (isConflict) {
          void api.getSnapshot().then(onSnapshot).catch(() => undefined);
        }

        const undoAction =
          allPreviousStates.length > 0
            ? {
                label: 'Undo',
                onAction: async () => {
                  await executeBatchUndoWithToast({
                    entries: allPreviousStates,
                    onSnapshot,
                  });
                },
              }
            : undefined;

        const errorMessage =
          chunkError instanceof Error && chunkError.message
            ? chunkError.message
            : 'Request failed';

        if (totalUpdated > 0) {
          setSelectMode(false);
          setSelectedIds(new Set());
          const actionLabel =
            opts?.label ??
            (targetStatus === 'done'
              ? 'Marked done'
              : targetStatus === 'snoozed'
                ? 'Snoozed'
                : targetStatus === 'hidden'
                  ? 'Hidden'
                  : 'Reopened');
          if (chunkError) {
            toast.warning(
              isConflict
                ? `${actionLabel} ${totalUpdated} of ${selectedVisibleIds.length} cards — remaining changed in another tab or sync`
                : `${actionLabel} ${totalUpdated} of ${selectedVisibleIds.length} cards`,
              {
                description: errorMessage,
                action: undoAction,
              }
            );
          } else {
            toast.success(`${actionLabel} ${totalUpdated} card${totalUpdated === 1 ? '' : 's'}`, {
              description:
                targetStatus === 'snoozed' && opts?.snoozedUntil ? `Returns ${formatLocalTime(opts.snoozedUntil)}` : undefined,
              action: undoAction,
            });
          }
        } else if (chunkError) {
          if (isConflict) {
            toast.warning('Cards changed in another tab or sync', {
              description: errorMessage || 'Refreshed the latest queue state.',
            });
          } else {
            toast.error('Batch action failed', { description: errorMessage });
          }
        }
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, selectedVisibleIds, filteredCards, onSnapshot]
  );

  // A phone shows either the list or the card.
  const cardShown = isLargeViewport || mobileDetailOpen;
  useEffect(() => onCardShown?.(cardShown), [cardShown, onCardShown]);

  // The tab follows the open card when something outside the queue leads to it, such as a link, a
  // notification, the command palette or Workstreams, and when the card comes back to Open in front
  // of the person: they reopened it, or its time has come. Not while they tick cards, which another
  // tab would clear.
  const chosenCard = jumpRequest
    ? linkedCard(snapshot.cards, jumpRequest.cardId)
    : snapshot.cards.find((c) => c.id === selectedCardId);
  if (
    chosenCard &&
    tabOf(chosenCard) !== statusTab &&
    (jumpRequest || (cardShown && !selectMode && chosenCard.status === 'open'))
  ) {
    setStatusTab(tabOf(chosenCard));
  }

  const placeKey = `${statusTab}|${workspaceFilter}`;
  // Back in a workspace, its own open card counts, also when the list holds the one opened elsewhere,
  // and also when the workspace was changed in another view.
  const backInWorkspace = !jumpRequest && lastShown.workspace !== workspaceFilter && listPlaces.has(placeKey);
  useEffect(() => {
    lastShown.workspace = workspaceFilter;
  }, [workspaceFilter]);
  const activeCard = missingJumpCardId
    ? null
    : openCardFor({
        listed: filteredCards,
        tab: statusScopedCards,
        chosenId: backInWorkspace ? null : (chosenCard?.id ?? reloadedCardId),
        place: listPlaces.get(placeKey),
        // The agent's report on a failed run takes the place of the card the run had before it.
        replacementFor: (gone, place) =>
          linkedCard(statusScopedCards, gone.id) ?? findReplacementCard(gone, filteredCards, new Set(place.ids)),
      });

  // A card can be answered elsewhere while a person types in it. `CardDetail` tells the guard so itself.
  const linkedCardId = activeCard?.metadata.environment ? activeCard.id : null;
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (linkedCardId) return () => notifyEditableContainerUnmounting(card);
  }, [linkedCardId]);

  useEffect(() => {
    if (activeCard) listPlaces.set(placeKey, { ids: statusScopedCards.map((c) => c.id), open: activeCard });
  }, [placeKey, statusScopedCards, activeCard]);

  const handledJumpNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpRequest || handledJumpNonceRef.current === jumpRequest.nonce) return;
    handledJumpNonceRef.current = jumpRequest.nonce;
    setMobileDetailOpen(true);
    if (chosenCard) {
      setMissingJumpCardId(null);
      if (!filteredCards.some((c) => c.id === chosenCard.id)) {
        setQueueQuery('');
        setThreadFilter(null);
      }
      setSelectMode(false);
      setSelectedIds(new Set());
      onSelectCard(chosenCard.id);
    } else {
      setMissingJumpCardId(jumpRequest.cardId);
      onSelectCard(null);
      toast.warning('Card not found', {
        description: 'That link points to a card that was removed or is no longer available.',
      });
    }
    onJumpHandled?.();
  }, [jumpRequest, chosenCard, filteredCards, onSelectCard, onJumpHandled]);

  useEffect(() => {
    if (jumpRequest || missingJumpCardId) return;
    setReloadedCardId(null);
    const openId = activeCard?.id ?? null;
    if (openId !== selectedCardId) onSelectCard(openId);
  }, [jumpRequest, missingJumpCardId, activeCard, selectedCardId, onSelectCard]);

  // Kept for a reload: the tab, and the card when it is on the screen.
  useEffect(() => rememberList({ tab: statusTab }), [statusTab]);
  const cardOnScreenId = cardShown && activeCard ? activeCard.id : null;
  useEffect(() => {
    setActiveChunkRecoveryCardId(cardOnScreenId);
    persistChunkReloadCardId(cardOnScreenId);
  }, [cardOnScreenId]);
  useEffect(() => () => setActiveChunkRecoveryCardId(null), []);

  // An alert closes by itself, also while it is read. Another card then stands in its place, so a word says why.
  const alertOnScreen = useRef<InboxCard | null>(null);
  useEffect(() => {
    const before = alertOnScreen.current;
    alertOnScreen.current = cardShown && activeCard && isHostAlert(activeCard) && activeCard.status !== 'done' ? activeCard : null;
    if (!before || before.id === activeCard?.id) return;
    const now = snapshot.cards.find((c) => c.id === before.id);
    // The card of a machine that is connected again is not kept.
    const connectedAgain = !now && (before.metadata.environment as Source | undefined)?.signIn;
    if (connectedAgain || now?.resolutionNote === 'recovered_automatically') {
      toast.success('Card closed, its cause is gone', { description: before.title });
    }
  }, [snapshot.cards, activeCard, cardShown]);

  // Leaving the view would drop a batch selection, attached files or an edited draft.
  const busy = selectMode || detailBusy;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  // J and K walk the queue from anywhere outside a text field. The arrows do too, unless
  // focus is in the conversation, where they scroll, or in a toolbar or tab strip.
  useEffect(() => {
    ensureShortcutGuardInstalled();
    if (paletteOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (
          !isTypingTarget(event.target) &&
          !(event.target instanceof HTMLElement && event.target.isContentEditable) &&
          !isOverlayTarget(event.target) &&
          selectMode
        ) {
          setSelectMode(false);
          setSelectedIds(new Set());
        }
        return;
      }
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      handleInboxQueueNavigationKey({
        event,
        cards: filteredCards,
        activeCardId: activeCard?.id ?? null,
        selectMode,
        container: rootRef.current,
        onSelectCard: (nextId) => {
          setMissingJumpCardId(null);
          onSelectCard(nextId);
        },
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, selectMode, filteredCards, activeCard, onSelectCard]);

  const showWorkspace = workspaceFilter === 'all';
  const coverageIncomplete = Boolean(
    snapshot.t3Coverage &&
      (snapshot.t3Coverage.incomplete ||
        snapshot.t3Coverage.asksOmitted > 0 ||
        snapshot.t3Coverage.threadsOmitted > 0 ||
        snapshot.t3Coverage.messageWindowsTruncated > 0)
  );
  const partialOpenEmpty = statusTab === 'open' && !queueQuery.trim() && coverageIncomplete;
  const empty = queueQuery.trim()
    ? { title: 'No matching cards', line: 'Try clearing or widening your queue filter.' }
    : partialOpenEmpty
      ? {
          title: 'No more loaded requests right now.',
          line: 'Older activity was omitted above — check T3 directly to make sure nothing older is still waiting.',
        }
      : EMPTY_COPY[statusTab];

  return (
    <div ref={rootRef} data-inbox-view className="flex h-full min-h-0 flex-col">
      {snapshot.t3Coverage?.incomplete && (
        <div inert={covering || undefined} className="shrink-0 border-b border-[var(--hairline)] px-3 py-2 sm:px-4">
          <T3CoverageBanner coverage={snapshot.t3Coverage} />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <InboxQueue
        hiddenOnMobile={mobileDetailOpen && !phone && !isLargeViewport}
        covered={covering}
        placeKey={placeKey}
        statusTab={statusTab}
        onStatusTab={(tab) => {
          setMissingJumpCardId(null);
          setStatusTab(tab);
          onSelectCard(null);
        }}
        query={queueQuery}
        onQuery={setQueueQuery}
        threadFilter={threadFilter}
        onClearThreadFilter={() => setThreadFilter(null)}
        cards={filteredCards}
        sections={openSections}
        activeCardId={activeCard?.id ?? null}
        marksOpenCard={isLargeViewport || !touch}
        nowMs={nowMs}
        // An alert is about what every workspace runs on, so it names none.
        workspaceLabelFor={showWorkspace ? (card) => (isHostAlert(card) ? null : wsLabelMap.get(card.workspace) ?? card.workspace) : null}
        selectMode={selectMode}
        selectedIds={selectedIds}
        selectedCount={selectedVisibleIds.length}
        batchBusy={batchBusy}
        onToggleSelectMode={() => {
          setSelectMode((on) => !on);
          setSelectedIds(new Set());
        }}
        onToggleSelected={toggleSelectId}
        onSelectAll={(all) => setSelectedIds(all ? new Set(filteredCards.map((c) => c.id)) : new Set())}
        onBatch={(status, opts) => void handleBatchStatus(status, opts)}
        onOpenCard={(id) => {
          setMissingJumpCardId(null);
          onSelectCard(id);
          setMobileDetailOpen(true);
        }}
      />

      <section
        ref={cardRef}
        aria-label="Card"
        tabIndex={covering ? -1 : undefined}
        data-covers-phone={covering || undefined}
        style={covering && area ? { top: area.top, height: area.height } : undefined}
        className={cn(
          mobileDetailOpen ? 'flex' : 'hidden lg:flex',
          'min-h-0 min-w-0 flex-col overflow-hidden',
          covering
            ? 'fixed inset-x-0 top-0 z-40 h-dvh bg-[var(--surface)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] outline-none'
            : 'relative flex-1'
        )}
      >
        {missingJumpCardId ? (
          <div data-missing-card className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl bg-[var(--u-high-soft)] text-[var(--u-high-ink)]">
              <AlertCircle className="size-5" aria-hidden />
            </div>
            <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              Card not found
            </h2>
            <p className="mt-1 max-w-sm text-[13px] leading-[19px] text-[var(--ink-secondary)]">
              This link points to a card that is no longer available or has been removed. No other card was opened automatically.
            </p>
            <div className="mt-4">
              <Button
                type="button"
                size="compact"
                variant="secondary"
                onClick={() => {
                  setMissingJumpCardId(null);
                  setStatusTab('open');
                  setMobileDetailOpen(false);
                }}
              >
                Show open queue
              </Button>
            </div>
          </div>
        ) : activeCard && isHostAlert(activeCard) ? (
          <AlertCard
            key={activeCard.id}
            card={activeCard}
            nowMs={nowMs}
            keysEnabled={!paletteOpen && !selectMode && cardShown}
            onSnapshot={onSnapshot}
            onOpenConnectors={onOpenConnectors}
            onOpenTidyingPlan={onOpenTidyingPlan}
            onBack={() => setMobileDetailOpen(false)}
          />
        ) : activeCard?.metadata?.environment ? (
          <EnvironmentCard key={activeCard.id} card={activeCard} onBack={() => setMobileDetailOpen(false)} onSnapshot={onSnapshot} />
        ) : activeCard ? (
          <CardDetail
            key={activeCard.id}
            card={activeCard}
            snapshot={snapshot}
            nowMs={nowMs}
            workspaceLabel={showWorkspace ? (wsLabelMap.get(activeCard.workspace) ?? activeCard.workspace) : null}
            threadCount={activeCard.threadId ? (threadCardCounts.get(activeCard.threadId) ?? 0) : 0}
            threadFilterActive={Boolean(threadFilter && threadFilter.threadId === activeCard.threadId)}
            onToggleThreadFilter={() => {
              const threadId = activeCard.threadId;
              if (!threadId) return;
              setThreadFilter((current) =>
                current?.threadId === threadId ? null : { threadId, title: activeCard.threadTitle ?? 'Thread' }
              );
            }}
            keysEnabled={!paletteOpen && !selectMode && cardShown}
            onSnapshot={onSnapshot}
            onOpenHealth={onOpenHealth}
            onBusyChange={setDetailBusy}
            onBack={() => setMobileDetailOpen(false)}
            providerCatalog={providerCatalog}
            onRefreshCatalog={onRefreshCatalog}
            connectorNudges={connectorNudges}
            onOpenComms={onOpenComms}
            onOpenConnectors={onOpenConnectors}
          />
        ) : (
          <div
            data-inbox-empty
            data-inbox-empty-partial={partialOpenEmpty ? 'true' : undefined}
            className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center"
          >
            {mobileDetailOpen && (
              <button
                type="button"
                onClick={() => setMobileDetailOpen(false)}
                className="mb-6 min-h-11 px-3 text-[12.5px] text-[var(--brand-ink)] underline-offset-2 hover:underline lg:hidden"
              >
                Back to Needs you
              </button>
            )}
            <div
              className={`mx-auto mb-4 flex size-11 items-center justify-center rounded-2xl ${
                partialOpenEmpty
                  ? 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]'
                  : 'bg-[var(--ok-soft)] text-[var(--ok-ink)]'
              }`}
            >
              {partialOpenEmpty ? (
                <AlertCircle className="size-5" aria-hidden />
              ) : (
                <CheckCheck className="size-5" aria-hidden />
              )}
            </div>
            <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
              {empty.title}
            </h2>
            <p className="mt-1 max-w-xs text-[13px] leading-[19px] text-[var(--ink-secondary)]">{empty.line}</p>
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
