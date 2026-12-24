import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Keyboard, X } from 'lucide-react';
import { Kbd } from '@/components/FluidLabel';
import { SectionLabel } from '@/components/SectionLabel';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { spring } from '@/lib/springs';

interface ShortcutGroup {
  title: string;
  /** The column the group stands in when the guide is two columns wide. */
  column: 0 | 1;
  items: { keys: string[]; label: string }[];
}

/** Every key the app binds, grouped by where it works. `docs/shortcuts.md` lists the same. */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Anywhere',
    column: 0,
    items: [
      { keys: ['⌘K'], label: 'Search and commands' },
      { keys: ['1', '2', '3', '4', '5'], label: 'Needs you, Workstreams, Comms, Health, Settings' },
      { keys: ['?'], label: 'Show or hide this list' },
      { keys: ['Esc'], label: 'Close a dialog, or leave Select mode' },
    ],
  },
  {
    title: 'Queue',
    column: 0,
    items: [
      { keys: ['J', '↓'], label: 'Next card' },
      { keys: ['K', '↑'], label: 'Previous card' },
      { keys: ['E'], label: 'Mark the card done' },
      { keys: ['P'], label: 'Set its priority' },
      { keys: ['X'], label: 'Hide it and save a rule' },
    ],
  },
  {
    title: 'Workstreams',
    column: 0,
    items: [
      { keys: ['J', '↓'], label: 'Next workstream' },
      { keys: ['K', '↑'], label: 'Previous workstream' },
      { keys: ['↵'], label: 'Show its tasks and pull requests' },
      { keys: ['C'], label: 'Write what it is about' },
      { keys: ['R'], label: 'Rename it' },
      { keys: ['P'], label: 'Pin it to the top' },
      { keys: ['G'], label: 'Move it to another group' },
      { keys: ['M'], label: 'Merge it into another one' },
      { keys: ['D'], label: 'Dismiss it' },
      { keys: ['⌘Z'], label: 'Take back the last change' },
      { keys: ['/'], label: 'Search the page' },
    ],
  },
  {
    title: 'Comms',
    column: 1,
    items: [
      { keys: ['J', '↓'], label: 'Next person' },
      { keys: ['K', '↑'], label: 'Previous person' },
    ],
  },
  {
    title: 'Decisions',
    column: 1,
    items: [
      { keys: ['1', '…', '9'], label: 'Pick a decision, on a card with two or more' },
      { keys: ['D'], label: 'Stage approval' },
      { keys: ['O'], label: 'Override with your own answer' },
      { keys: ['H'], label: 'Defer and keep the ask open' },
      { keys: ['⇧D'], label: 'Use every safe default' },
      { keys: ['⌘↵'], label: 'Send the answers' },
    ],
  },
  {
    title: 'Reply',
    column: 1,
    items: [
      { keys: ['R', '/'], label: 'Put the caret in the reply' },
      { keys: ['↵'], label: 'Send' },
      { keys: ['⇧↵'], label: 'New line' },
      { keys: ['↑'], label: 'Bring back your last reply' },
      { keys: ['Esc'], label: 'Leave the reply field' },
      { keys: ['Hold Space'], label: 'Dictate while held' },
    ],
  },
  {
    title: 'Image viewer',
    column: 1,
    items: [
      { keys: ['←', '→'], label: 'Previous and next image' },
      { keys: ['+', '−'], label: 'Zoom in and out' },
      { keys: ['0', '1'], label: 'Fit the window, actual size' },
    ],
  },
];

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, dialogRef);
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 pt-[max(16px,var(--edge-top,env(safe-area-inset-top)))] pr-[max(16px,env(safe-area-inset-right))] pb-[max(16px,env(safe-area-inset-bottom))] pl-[max(16px,env(safe-area-inset-left))] backdrop-blur-[2px]"
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4, transition: spring.fast.exit }}
            transition={spring.moderate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl overflow-hidden rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-2">
                <Keyboard className="size-4 text-[var(--brand)]" />
                <h2 className="text-[15px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
                  Keyboard shortcuts
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close shortcuts"
                onClick={onClose}
                className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Two stacks side by side; one list in reading order where there is no room. The
                body scrolls down when it is taller than the window, never sideways. */}
            <div className="grid max-h-[72vh] grid-cols-1 gap-5 overflow-y-auto p-5 sm:grid-cols-2">
              {([0, 1] as const).map((column) => (
                <div key={column} className="contents sm:flex sm:flex-col sm:gap-5">
                  {SHORTCUT_GROUPS.map((group, index) =>
                    group.column === column ? (
                      // `order` keeps the reading order when the two stacks collapse into one list
                      <div key={group.title} data-shortcut-group style={{ order: index }}>
                        <SectionLabel as="h3" className="mb-1.5 px-1">
                          {group.title}
                        </SectionLabel>
                        <div className="divide-y divide-[var(--hairline)] overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)]/60">
                          {group.items.map((item) => (
                            <div
                              key={item.label}
                              className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px] leading-[18px]"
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
                    ) : null
                  )}
                </div>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
