import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, Check, Clock, Loader2, Pencil, RotateCw, X } from 'lucide-react';
import { ChatAvatar } from '@/components/chat/ChatBubble';
import { pktClock } from '@/components/chat/grouping';
import type { QueuedMessageItem } from '@/components/composer/useMessageQueue';
import { RichContent } from '@/components/rich/RichContent';
import { Button } from '@/components/ui/button';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';

export interface OptimisticChatRowsProps {
  items: QueuedMessageItem[];
  paused?: boolean;
  agentWorking: boolean;
  onRetry: (id: string) => void;
  onEdit: (id: string) => void;
  onCancelQueued: (id: string) => void;
}

/**
 * Renders optimistic outgoing bubbles (`queued`, `sending`, `sent`, `failed`) and the live
 * `"Agent is working..."` indicator directly underneath `<ChatThread />` inside `CardDetail`.
 */
export function OptimisticChatRows({
  items,
  paused = false,
  agentWorking,
  onRetry,
  onEdit,
  onCancelQueued,
}: OptimisticChatRowsProps) {
  if (items.length === 0 && !agentWorking) return null;
  const hasBlocker = items.some((entry) => entry.delivery === 'failed' || entry.delivery === 'sending');

  return (
    <div data-optimistic-chat-rows className="flex flex-col">
      <AnimatePresence initial={false}>
        {items.map((item) => {
          const clock = pktClock(item.createdAt);
          const failed = item.delivery === 'failed';
          const queued = item.delivery === 'queued';
          const sending = item.delivery === 'sending';
          const sent = item.delivery === 'sent';

          return (
            <motion.div
              key={item.id}
              data-chat-row
              data-chat-side="out"
              data-optimistic-id={item.id}
              data-delivery={item.delivery}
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
                  failed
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

                  {sending && (
                    <span className="inline-flex items-center gap-1 text-[var(--brand-ink)]">
                      <Loader2 className="size-3 animate-spin" aria-hidden />
                      <span>Sending</span>
                    </span>
                  )}

                  {queued && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--u-high-soft)] px-2 py-0.5 font-sans text-[10.5px] font-medium text-[var(--u-high-ink)]">
                        <Clock className="size-2.5" aria-hidden />
                        {paused ? 'Paused in queue' : 'Queued'}
                      </span>
                      {paused && !hasBlocker && (
                        <button
                          type="button"
                          data-resume-queued={item.id}
                          onClick={() => onRetry(item.id)}
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 font-sans text-[11px] font-medium text-[var(--brand-ink)] hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                        >
                          <RotateCw className="size-2.5" aria-hidden />
                          Send
                        </button>
                      )}
                      <button
                        type="button"
                        data-edit-queued={item.id}
                        onClick={() => onEdit(item.id)}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 font-sans text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                      >
                        <Pencil className="size-2.5" aria-hidden />
                        Edit
                      </button>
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
                    <span className="inline-flex items-center gap-1 font-sans font-medium text-[var(--u-urgent-ink)]">
                      <AlertCircle className="size-3" aria-hidden />
                      <span>{item.timedOut ? 'Delivery unconfirmed' : 'Not sent'}</span>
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
                      <Button
                        type="button"
                        size="compact"
                        variant="secondary"
                        leadingIcon={RotateCw}
                        data-retry-message={item.id}
                        onClick={() => onRetry(item.id)}
                      >
                        Retry
                      </Button>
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

        {agentWorking && (
          <motion.div
            key="agent-working-bubble"
            role="status"
            aria-live="polite"
            data-agent-working
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97, transition: spring.fast.exit }}
            transition={spring.fast}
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
              <span>Agent is working...</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
