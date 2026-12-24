import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Check, Clock, Loader2, Pencil, RotateCw, X } from 'lucide-react';
import { ChatAvatar } from '@/components/chat/ChatBubble';
import { localClock } from '@/components/chat/grouping';
import type { QueuedMessageItem } from '@/components/composer/useMessageQueue';
import { RichContent } from '@/components/rich/RichContent';
import { Button } from '@/components/ui/button';
import { spring } from '@/lib/springs';
import type { ActiveRunInfo } from '@/lib/types';
import { cn } from '@/lib/utils';

export function formatWorkingElapsed(
  startedAtIso: string | null | undefined,
  nowMs = Date.now()
): string | null {
  if (!startedAtIso) return null;
  const startMs = Date.parse(startedAtIso);
  if (!Number.isFinite(startMs)) return null;
  const sec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) {
    const mins = Math.floor(sec / 60);
    const remSec = sec % 60;
    return `${mins}m ${remSec}s`;
  }
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  return `${hrs}h ${mins}m`;
}

export interface OptimisticChatRowsProps {
  items: QueuedMessageItem[];
  paused?: boolean;
  editingItemId?: string | null;
  agentWorking: boolean;
  activeRun?: ActiveRunInfo | null;
  workingStartedAt?: string | null;
  /** Optional fixed clock for deterministic SSR/unit tests. */
  nowMs?: number;
  onRetry: (id: string) => void;
  /** Puts the words of a message back into the box. Without it there is no Edit. */
  onEdit?: (id: string) => void;
  onCancelEdit?: () => void;
  onCancelQueued: (id: string) => void;
}

/**
 * Renders optimistic outgoing bubbles (`queued`, `sending`, `sent`, `failed`) and the live
 * `"Agent is working"` indicator (with live elapsed timer when a run start timestamp is known)
 * directly underneath `<ChatThread />` inside `CardDetail`.
 */
export function OptimisticChatRows({
  items,
  paused = false,
  editingItemId = null,
  agentWorking,
  activeRun = null,
  workingStartedAt = null,
  nowMs,
  onRetry,
  onEdit,
  onCancelEdit,
  onCancelQueued,
}: OptimisticChatRowsProps) {
  const reducedMotion = useReducedMotion();
  const showWorking = agentWorking || Boolean(activeRun);
  const effectiveStartedAt = activeRun?.startedAt ?? workingStartedAt ?? null;
  const hasSending = items.some((entry) => entry.delivery === 'sending');
  const [liveNowMs, setLiveNowMs] = useState<number>(() => nowMs ?? Date.now());

  useEffect(() => {
    if (nowMs !== undefined || (!hasSending && (!showWorking || !effectiveStartedAt))) return;
    setLiveNowMs(Date.now());
    const timer = setInterval(() => {
      setLiveNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [nowMs, showWorking, effectiveStartedAt, hasSending]);

  if (items.length === 0 && !showWorking) return null;
  const pendingItems = items.filter((entry) => entry.delivery !== 'sent');
  const headPending = pendingItems[0] ?? null;
  const hasBlocker = pendingItems.some((entry) => entry.delivery === 'failed' || entry.delivery === 'sending');
  // Exact count of contiguous pending items that will dispatch in FIFO order when the head is resumed.
  let resumableCount = 0;
  for (const entry of pendingItems) {
    if (entry.delivery === 'sending') break;
    if (entry.delivery === 'failed' && (entry.timedOut || entry.nonRetryable)) break;
    if (editingItemId && entry.id === editingItemId) break;
    resumableCount += 1;
  }
  const elapsedLabel = formatWorkingElapsed(effectiveStartedAt, nowMs ?? liveNowMs);
  const workingStatus = activeRun?.status ?? (agentWorking ? 'running' : null);
  const workingCopy =
    elapsedLabel !== null
      ? workingStatus === 'starting'
        ? 'Agent is starting'
        : 'Agent is working'
      : 'Agent is working...';

  return (
    <div data-optimistic-chat-rows className="flex flex-col">
      <AnimatePresence initial={false}>
        {items.map((item) => {
          const clock = localClock(item.createdAt);
          const failed = item.delivery === 'failed';
          const queued = item.delivery === 'queued';
          const sending = item.delivery === 'sending';
          const sent = item.delivery === 'sent';
          const isEditing = Boolean(editingItemId && item.id === editingItemId);
          const isHeadPending = headPending?.id === item.id;
          const sendResumeLabel = resumableCount > 1 ? `Send queue (${resumableCount})` : 'Send';
          const retryResumeLabel = resumableCount > 1 ? `Retry queue (${resumableCount})` : 'Retry';

          return (
            <motion.div
              key={item.id}
              data-chat-row
              data-chat-side="out"
              data-optimistic-id={item.id}
              data-delivery={item.delivery}
              data-editing-queued={isEditing ? 'true' : undefined}
              initial={{ opacity: 0, y: 8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97, transition: spring.fast.exit }}
              transition={spring.fast}
              className="mt-2 flex flex-col items-end pl-8"
            >
              <div
                data-chat-bubble
                style={{ borderRadius: '18px 18px 5px 18px' }}
                className={cn(
                  'relative min-w-0 max-w-[min(100%,640px)] border px-3.5 py-2.5 transition-colors',
                  isEditing
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)]/35'
                    : failed
                      ? 'border-[var(--u-urgent-edge)] bg-[var(--u-urgent-wash)]'
                      : queued
                        ? 'border-dashed border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
                        : 'border-[var(--bubble-out-edge)] bg-[var(--bubble-out)]'
                )}
              >
                <div className="text-[13px] leading-[20px] text-[var(--ink)]">
                  <RichContent content={item.outgoingText} />
                </div>

                <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 font-mono text-[10.5px] leading-[14px] tabular-nums text-[var(--ink-tertiary)]">
                  {clock && <time dateTime={item.createdAt}>{clock}</time>}

                  {sending && (() => {
                    const sendingStartedAt = item.payload.startedAt ?? Date.parse(item.createdAt);
                    const isSlowSend =
                      Number.isFinite(sendingStartedAt) &&
                      (nowMs ?? liveNowMs) - sendingStartedAt >= 12_000;
                    return (
                      <span className="inline-flex items-center gap-1 text-[var(--brand-ink)]">
                        <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />
                        <span>{isSlowSend ? 'Sending (still waiting for T3...)' : 'Sending'}</span>
                      </span>
                    );
                  })()}

                  {queued && (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-sans text-[10.5px] font-medium',
                          isEditing
                            ? 'bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                            : 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]'
                        )}
                      >
                        {isEditing ? (
                          <Pencil className="size-2.5" aria-hidden />
                        ) : (
                          <Clock className="size-2.5" aria-hidden />
                        )}
                        {isEditing ? 'Editing in composer' : paused ? 'Paused in queue' : 'Queued'}
                      </span>
                      {paused && !hasBlocker && isHeadPending && !isEditing && resumableCount > 0 && (
                        <button
                          type="button"
                          data-resume-queued={item.id}
                          onClick={() => onRetry(item.id)}
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 font-sans text-[11px] font-medium text-[var(--brand-ink)] hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                        >
                          <RotateCw className="size-2.5" aria-hidden />
                          {sendResumeLabel}
                        </button>
                      )}
                      {isEditing ? (
                        onCancelEdit && (
                          <button
                            type="button"
                            data-cancel-edit={item.id}
                            onClick={onCancelEdit}
                            className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 font-sans text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                          >
                            Cancel edit
                          </button>
                        )
                      ) : onEdit && (
                        <button
                          type="button"
                          data-edit-queued={item.id}
                          onClick={() => onEdit(item.id)}
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 font-sans text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                        >
                          <Pencil className="size-2.5" aria-hidden />
                          Edit
                        </button>
                      )}
                      <button
                        type="button"
                        data-cancel-queued={item.id}
                        onClick={() => onCancelQueued(item.id)}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 font-sans text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                      >
                        <X className="size-3" aria-hidden />
                        Cancel
                      </button>
                    </span>
                  )}

                  {sent && (
                    <span className="inline-flex items-center gap-1 text-[var(--ink-tertiary)]">
                      <Check className="size-3" strokeWidth={2.2} aria-hidden />
                      <span>Sent</span>
                    </span>
                  )}

                  {failed && (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 font-sans font-medium',
                        isEditing ? 'text-[var(--brand-ink)]' : 'text-[var(--u-urgent-ink)]'
                      )}
                    >
                      {isEditing ? (
                        <Pencil className="size-3" aria-hidden />
                      ) : (
                        <AlertCircle className="size-3" aria-hidden />
                      )}
                      <span>
                        {isEditing
                          ? 'Editing in composer'
                          : item.timedOut
                            ? 'Delivery unconfirmed'
                            : 'Not sent'}
                      </span>
                    </span>
                  )}
                </div>
              </div>

              {failed && (
                <div
                  role="alert"
                  data-failed-controls={item.id}
                  className="mt-1.5 flex max-w-[min(100%,640px)] flex-wrap items-center justify-end gap-2 text-[12px] leading-[16px]"
                >
                  <span className="text-right text-[var(--u-urgent-ink)]">
                    {item.errorMessage || 'Could not deliver message.'}
                  </span>
                  {!item.timedOut && (
                    <div className="flex items-center gap-1">
                      {!item.nonRetryable && isHeadPending && !isEditing && resumableCount > 0 && (
                        <Button
                          type="button"
                          size="compact"
                          variant="secondary"
                          leadingIcon={RotateCw}
                          data-retry-message={item.id}
                          onClick={() => onRetry(item.id)}
                        >
                          {retryResumeLabel}
                        </Button>
                      )}
                      {isEditing ? (
                        onCancelEdit && (
                          <Button
                            type="button"
                            size="compact"
                            variant="tertiary"
                            data-cancel-edit={item.id}
                            onClick={onCancelEdit}
                          >
                            Cancel edit
                          </Button>
                        )
                      ) : onEdit && (
                        <Button
                          type="button"
                          size="compact"
                          variant="tertiary"
                          leadingIcon={Pencil}
                          data-edit-message={item.id}
                          onClick={() => onEdit(item.id)}
                        >
                          Edit
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="icon-compact"
                        variant="ghost"
                        aria-label="Dismiss failed message"
                        onClick={() => onCancelQueued(item.id)}
                      >
                        <X />
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          );
        })}

        {showWorking && (
          <motion.div
            key="agent-working-bubble"
            role="status"
            aria-live="polite"
            data-agent-working
            data-run-status={workingStatus ?? undefined}
            initial={reducedMotion ? false : { opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reducedMotion ? undefined : { opacity: 0, y: 4, scale: 0.97, transition: spring.fast.exit }}
            transition={reducedMotion ? { duration: 0 } : spring.fast}
            className="mt-2.5 flex items-end justify-start gap-2"
          >
            <ChatAvatar name="Agent" />
            <div
              style={{ borderRadius: '18px 18px 18px 5px' }}
              className="inline-flex items-center gap-2.5 bg-[var(--bubble-in)] px-3.5 py-2.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
            >
              <span aria-hidden className="inline-flex items-center gap-1">
                <span className="ci-breathe size-1.5 rounded-full bg-[var(--brand)]" />
                <span
                  className="ci-breathe size-1.5 rounded-full bg-[var(--brand)]"
                  style={{ animationDelay: '220ms' }}
                />
                <span
                  className="ci-breathe size-1.5 rounded-full bg-[var(--brand)]"
                  style={{ animationDelay: '440ms' }}
                />
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span>{workingCopy}</span>
                {elapsedLabel !== null && (
                  <>
                    <span aria-hidden className="text-[var(--ink-tertiary)]">
                      ·
                    </span>
                    <span
                      data-working-elapsed
                      className="font-mono text-[11.5px] tabular-nums text-[var(--ink-tertiary)]"
                    >
                      {elapsedLabel}
                    </span>
                  </>
                )}
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
