import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCheck,
  Clock,
  Cpu,
  History,
  Layers,
  Plus,
  Send,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { formatLocalTime, formatRelativeTime } from '@/lib/api';
import { spring } from '@/lib/springs';
import type { AuditEntry } from '@/lib/types';

function iconForAction(action: string) {
  if (action === 'start_workstream') return Plus;
  if (action.startsWith('signed_')) return Smartphone;
  if (action.includes('reply') || action.includes('revision')) return Send;
  if (action.includes('default')) return Sparkles;
  if (action.includes('subscription') || action.includes('lane')) return Cpu;
  if (action.includes('tracker')) return Layers;
  if (action.includes('priority')) return SlidersHorizontal;
  if (action.includes('snoozed')) return Clock;
  return CheckCheck;
}

export function ActivityDrawer({
  open,
  onClose,
  entries,
}: {
  open: boolean;
  onClose: () => void;
  entries: AuditEntry[];
}) {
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
                <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
                  {entries.length}
                </span>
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
                  No actions recorded yet. Replies, defaults taken, account switches, tracker
                  updates, and confirmed drafts will appear here with exact timestamps.
                </div>
              ) : (
                <div className="divide-y divide-[var(--hairline)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--canvas)]/60">
                  {entries.map((entry) => {
                    const Icon = iconForAction(entry.action);
                    return (
                      <div key={entry.id} className="flex items-start gap-3 px-4 py-3">
                        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--ink-secondary)] shadow-[inset_0_0_0_1px_var(--hairline)]">
                          <Icon className="size-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-xs font-medium text-[var(--ink)]">
                              {entry.summary}
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-tertiary)]">
                              {formatRelativeTime(entry.createdAt)}
                            </span>
                          </div>
                          {entry.detail && (
                            <p className="mt-0.5 line-clamp-2 text-xs text-[var(--ink-secondary)]">
                              {entry.detail}
                            </p>
                          )}
                          <div className="mt-1 flex items-center gap-2 text-[11px] tabular-nums text-[var(--ink-tertiary)]">
                            <span className="first-letter:uppercase">{entry.action.replace(/_/g, ' ')}</span>
                            <span>·</span>
                            <span>{formatLocalTime(entry.createdAt)}</span>
                          </div>
                        </div>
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
