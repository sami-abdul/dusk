import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Keyboard, X } from 'lucide-react';
import { Kbd } from '@/components/FluidLabel';
import { spring } from '@/lib/springs';

interface ShortcutGroup {
  title: string;
  items: { keys: string[]; label: string }[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Navigation',
    items: [
      { keys: ['⌘K'], label: 'Open Command Palette' },
      { keys: ['1'], label: 'Go to Needs You' },
      { keys: ['2'], label: 'Go to Workstreams' },
      { keys: ['3'], label: 'Go to Comms & Drafts' },
      { keys: ['4'], label: 'Go to Health & Trackers' },
      { keys: ['?'], label: 'Toggle this shortcuts guide' },
    ],
  },
  {
    title: 'Inbox Triage',
    items: [
      { keys: ['J', '↓'], label: 'Next card in queue' },
      { keys: ['K', '↑'], label: 'Previous card in queue' },
      { keys: ['R'], label: 'Open reply box' },
      { keys: ['E'], label: 'Mark active card done' },
      { keys: ['P'], label: 'Set card priority' },
      { keys: ['X'], label: 'Hide / suppress card' },
      { keys: ['Esc'], label: 'Close open dialog or exit Select mode' },
    ],
  },
  {
    title: 'Voice Dictation',
    items: [{ keys: ['Hold Space'], label: 'Push-to-talk local Whisper dictation into reply' }],
  },
];

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4, transition: spring.fast.exit }}
            transition={spring.moderate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-2">
                <Keyboard className="size-4 text-[var(--accent)]" />
                <h2 className="font-editorial text-xl text-[var(--ink)]">Keyboard shortcuts</h2>
              </div>
              <button
                type="button"
                aria-label="Close shortcuts"
                onClick={onClose}
                className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="max-h-[70vh] space-y-5 overflow-y-auto p-5">
              {SHORTCUT_GROUPS.map((group) => (
                <div key={group.title}>
                  <h3 className="mb-2 font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--ink-muted)]">
                    {group.title}
                  </h3>
                  <div className="divide-y divide-[var(--hairline)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--canvas)]/60">
                    {group.items.map((item) => (
                      <div
                        key={item.label}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <span className="text-[var(--ink-secondary)]">{item.label}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {item.keys.map((k) => (
                            <Kbd key={k}>{k}</Kbd>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
