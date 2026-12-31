import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCheck,
  ChevronRight,
  Clock,
  Cpu,
  EyeOff,
  History,
  Layers,
  Plus,
  Repeat2,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { Button } from '@/components/ui/button';
import { isFlowCard } from '@dusk/shared/flow';
import { plainWords } from '@dusk/shared/markdown';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { formatLocalTime, formatRelativeTime } from '@/lib/api';
import { spring } from '@/lib/springs';
import type { AuditEntry, DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

function iconForAction(action: string) {
  if (action === 'start_workstream') return Plus;
  if (action === 'comms_turn_cleared') return Sparkles;
  if (action.endsWith('asked_again')) return Repeat2;
  if (action.startsWith('signed_')) return Smartphone;
  if (/reply|revision|decide|respond/.test(action)) return Send;
  if (action.includes('default')) return Sparkles;
  if (action.includes('subscription') || action.includes('lane')) return Cpu;
  if (action.includes('tracker')) return Layers;
  if (action.includes('priority')) return SlidersHorizontal;
  if (action.includes('snoozed')) return Clock;
  if (action.includes('hidden')) return EyeOff;
  if (/(?:card_(?:open|undo)|comms_undismiss)$/.test(action)) return RotateCcw;
  return CheckCheck;
}

/** The entry of a snoozed card holds when it comes back, which only the browser can put on the person's clock. */
const moreAbout = ({ action, detail }: AuditEntry) =>
  detail && action.endsWith('card_snoozed') && /^\d{4}-\d\d-\d\dT/.test(detail) ? `Until ${formatLocalTime(detail)}` : detail;

export function ActivityDrawer({
  open,
  onClose,
  snapshot,
  onSelectCard,
  onSelectComms,
  onUndo,
  onUndoComms,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: Pick<DashboardSnapshot, 'recentAudit' | 'cards' | 'comms'>;
  onSelectCard: (cardId: string) => void;
  onSelectComms: (commsId: string) => void;
  /** Opens again the cards that an entry says closed by themselves. */
  onUndo: (closed: NonNullable<AuditEntry['closed']>) => void;
  /** Puts back a conversation that the tidying plan cleared. */
  onUndoComms?: (commsId: string) => void | Promise<void>;
}) {
  const entries = snapshot.recentAudit;
  /** What stands in the list of Flow is shown letter by letter. */
  const isOfFlow = ({ action, targetType, targetId }: AuditEntry) =>
    action === 'flow_answer' || (targetType === 'card' && snapshot.cards.some((card) => card.id === targetId && isFlowCard(card)));
  const [undoingIds, setUndoingIds] = useState<ReadonlySet<string>>(() => new Set());
  /** What shows the target of an entry, or null when that is gone. An entry about several cards names the first alone. */
  const opens = ({ action, targetType, targetId }: AuditEntry) => {
    const isTarget = ({ id }: { id: string }) => id === targetId;
    if (targetType === 'card' && !action.startsWith('batch_') && snapshot.cards.some(isTarget)) return onSelectCard;
    if (targetType === 'comms' && snapshot.comms.some(isTarget)) return onSelectComms;
    return null;
  };
  const seenUndoTargets = new Set<string>();
  const canUndoEntry = (entry: AuditEntry): boolean => {
    if (!onUndoComms || entry.action !== 'comms_turn_cleared' || entry.targetType !== 'comms') return false;
    if (seenUndoTargets.has(entry.targetId)) return false;
    const item = snapshot.comms.find((c) => c.id === entry.targetId);
    if (!item || item.direction !== 'inbound' || item.state !== 'waiting' || item.waitReason !== 'resolved_by_reconciler') {
      return false;
    }
    seenUndoTargets.add(entry.targetId);
    return true;
  };
  const handleUndo = async (commsId: string) => {
    if (!onUndoComms || undoingIds.has(commsId)) return;
    setUndoingIds((prev) => new Set(prev).add(commsId));
    try {
      await onUndoComms(commsId);
    } finally {
      setUndoingIds((prev) => {
        const next = new Set(prev);
        next.delete(commsId);
        return next;
      });
    }
  };
  const drawerRef = useRef<HTMLElement>(null);
  useFocusTrap(open, drawerRef);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: spring.fast.exit }}
          transition={spring.fast}
          onClick={onClose}
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1.5px]"
        >
          <motion.aside
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Recent activity"
            tabIndex={-1}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%', transition: spring.fast.exit }}
            transition={spring.moderate}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col border-l border-[var(--hairline-strong)] bg-[var(--surface)] pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-2">
                <History className="size-4 text-[var(--ink-tertiary)]" />
                <h2 className="font-display text-xl text-[var(--ink)]">Recent activity</h2>
              </div>
              <button
                type="button"
                aria-label="Close activity drawer"
                onClick={onClose}
                className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(16px,env(safe-area-inset-bottom))]">
              {entries.length === 0 ? (
                <div className="rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] p-6 text-center text-xs leading-relaxed text-[var(--ink-tertiary)]">
                  Nothing yet. What you send, change and close shows up here.
                </div>
              ) : (
                <div className="divide-y divide-[var(--hairline)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--canvas)]/60">
                  {entries.map((entry) => {
                    const Icon = iconForAction(entry.action);
                    const more = moreAbout(entry);
                    const exact = isOfFlow(entry);
                    const select = opens(entry);
                    const showUndo = canUndoEntry(entry);
                    const undoing = undoingIds.has(entry.targetId);
                    const Row = select ? 'button' : 'div';
                    const { closed } = entry;
                    return (
                      <div key={entry.id} className="flex items-start">
                        <Row
                          {...(select && {
                            type: 'button' as const,
                            onClick: () => {
                              onClose();
                              select(entry.targetId);
                            },
                          })}
                          className={cn(
                            'flex min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left',
                            select && 'cursor-pointer outline-none transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--brand)]'
                          )}
                        >
                          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--ink-secondary)] shadow-[inset_0_0_0_1px_var(--hairline)]">
                            <Icon className="size-3.5" aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 text-[13px] leading-[18px] font-medium break-words text-[var(--ink)]">
                              <InlineMarkdown plainLinks exact={exact} text={entry.summary} />
                            </span>
                            {more && (
                              <span className="mt-0.5 line-clamp-2 text-xs break-words text-[var(--ink-secondary)]">
                                <InlineMarkdown plainLinks exact={exact} text={more} />
                              </span>
                            )}
                            <span className="mt-1 block text-xs tabular-nums text-[var(--ink-tertiary)]">
                              {formatRelativeTime(entry.createdAt)} · {formatLocalTime(entry.createdAt)}
                            </span>
                          </span>
                          {select && !closed && !showUndo && <ChevronRight className="mt-1.5 size-4 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />}
                        </Row>
                        {closed && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="compact"
                            leadingIcon={Undo2}
                            aria-label={`Undo: ${exact ? entry.summary : plainWords(entry.summary)}`}
                            className="mt-2.5 mr-2.5 shrink-0"
                            onClick={() => {
                              onClose();
                              onUndo(closed);
                            }}
                          >
                            Undo
                          </Button>
                        )}
                        {!closed && showUndo && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="compact"
                            leadingIcon={Undo2}
                            data-undo-comms={entry.targetId}
                            aria-label={`Undo: ${entry.summary}`}
                            disabled={undoing}
                            className="mt-2.5 mr-2.5 shrink-0"
                            onClick={() => void handleUndo(entry.targetId)}
                          >
                            {undoing ? 'Undoing…' : 'Undo'}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
