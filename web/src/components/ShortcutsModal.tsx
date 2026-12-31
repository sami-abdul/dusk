import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Keyboard, X } from 'lucide-react';
import { isHostAlert, onlyClosesByItself } from '@dusk/shared';
import { isFlowCard } from '@dusk/shared/flow';
import { hasDraft } from '@/components/decision/useDecisionDraft';
import { Kbd } from '@/components/FluidLabel';
import { answeredElsewhere, listsDecisions } from '@/components/inbox/card-actions';
import { asksInT3 } from '@/components/inbox/T3Question';
import { SectionLabel } from '@/components/SectionLabel';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { cardFace } from '@/lib/card-kinds';
import { askedOn } from '@/lib/card-request';
import { keysHere } from '@/lib/keys';
import { spring } from '@/lib/springs';
import type { InboxCard } from '@/lib/types';

/** What a card has to offer for a key to do something on it. `flow` is a list for that page. */
type Offer = 'done' | 'rank' | 'decide' | 'reply' | 'compose' | 'flow';

interface ShortcutGroup {
  title: string;
  items: { keys: string[]; label: string; needs?: Offer }[];
}

/** Every key the app binds, grouped by where it works. `docs/shortcuts.md` lists the same. */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Anywhere',
    items: [
      { keys: ['⌘K'], label: 'Search, and go to any place' },
      { keys: ['1', '2', '3', '4', '5'], label: 'Needs you, Workstreams, Comms, Health, Settings' },
      { keys: ['6'], label: 'Flow, while there is a list for it', needs: 'flow' },
      { keys: ['T'], label: 'Talk to the maintenance agent' },
      { keys: ['?'], label: 'Show or hide this list' },
      { keys: ['Esc'], label: 'Close a dialog, or leave Select mode' },
    ],
  },
  {
    title: 'Queue',
    items: [
      { keys: ['J', '↓'], label: 'Next card' },
      { keys: ['K', '↑'], label: 'Previous card' },
      { keys: ['E'], label: 'Close the card', needs: 'done' },
      { keys: ['P'], label: 'Set its priority', needs: 'rank' },
      { keys: ['X'], label: 'Hide it', needs: 'rank' },
      { keys: ['Z'], label: 'Undo Close, Snooze, Hide or Reopen' },
    ],
  },
  {
    title: 'Workstreams',
    items: [
      { keys: ['J', '↓'], label: 'Next workstream' },
      { keys: ['K', '↑'], label: 'Previous workstream' },
      { keys: ['↵'], label: 'Show what needs you there' },
      { keys: ['A'], label: 'Answer it, or say what to change' },
      { keys: ['Esc'], label: 'Go back from a question to its row' },
      { keys: ['→', '←'], label: 'Show its tasks, or fold them' },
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
    items: [
      { keys: ['J', '↓'], label: 'Next person' },
      { keys: ['K', '↑'], label: 'Previous person' },
      { keys: ['E'], label: 'Dismiss from Waiting on you' },
    ],
  },
  {
    title: 'Questions',
    items: [
      { keys: ['1', '…', '9'], label: 'Pick a question, on a card with two or more', needs: 'decide' },
      { keys: ['D'], label: 'Choose the first answer', needs: 'decide' },
      { keys: ['O'], label: 'Write your own answer', needs: 'decide' },
      { keys: ['H'], label: 'Not now, and until when', needs: 'decide' },
      { keys: ['⇧D'], label: 'Choose every safe default', needs: 'decide' },
      { keys: ['⌘↵'], label: 'Send the answers', needs: 'decide' },
    ],
  },
  {
    title: 'Reply',
    items: [
      { keys: ['R', '/'], label: 'Write a reply', needs: 'reply' },
      { keys: ['↵'], label: 'Send', needs: 'compose' },
      { keys: ['⇧↵'], label: 'New line', needs: 'compose' },
      { keys: ['↑'], label: 'Bring back your last reply', needs: 'compose' },
      { keys: ['Esc'], label: 'Leave the reply field', needs: 'reply' },
      { keys: ['Hold Space'], label: 'Dictate while held', needs: 'compose' },
    ],
  },
  {
    title: 'Image viewer',
    items: [
      { keys: ['←', '→'], label: 'Previous and next image' },
      { keys: ['+', '−'], label: 'Zoom in and out' },
      { keys: ['0', '1'], label: 'Fit the window, actual size' },
    ],
  },
];

function offersOf(shown: InboxCard): Offer[] {
  if (shown.status !== 'open') return [];
  // Its answers are buttons, and it is never closed or ranked
  if (isFlowCard(shown)) return ['reply', 'compose'];
  if (isHostAlert(shown)) return onlyClosesByItself(shown) ? [] : ['done'];
  const card = askedOn(shown);
  if (!cardFace(card).box || answeredElsewhere(card, hasDraft(card))) return ['done', 'rank'];
  // What T3 itself asks is answered in its form on the card, or in T3, and there is no reply box.
  if (asksInT3(card)) return ['done', 'rank'];
  return ['done', 'rank', 'reply', 'compose', ...(listsDecisions(card) ? ['decide' as const] : [])];
}

/** The list without the keys that do nothing on the open card, and without the one for Flow where that has no list. */
export function shortcutsFor(card: InboxCard | null | undefined, hasFlow = false): ShortcutGroup[] {
  const offers = card && offersOf(card);
  return SHORTCUT_GROUPS.map((group) => ({ ...group, items: group.items.filter(({ needs }) => !needs || (needs === 'flow' ? hasFlow : !offers || offers.includes(needs))) }))
    .filter((group) => group.items.length > 0);
}

/** The groups for two stacks side by side, in reading order: on the left what has its middle in the first half of the keys. */
export function inTwoStacks(groups: ShortcutGroup[]): [left: ShortcutGroup[], right: ShortcutGroup[]] {
  const half = groups.reduce((keys, { items }) => keys + items.length, 0) / 2;
  let above = 0;
  const left = groups.filter(({ items }) => {
    above += items.length;
    return above - items.length / 2 < half;
  });
  return [left, groups.slice(left.length)];
}

export function ShortcutsModal({ open, hasFlow, card, onClose }: {
  open: boolean;
  /** Whether there is a list for Flow. */
  hasFlow?: boolean;
  /** The open card, in the Inbox. */
  card?: InboxCard | null;
  onClose: () => void;
}) {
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
              <div className="flex flex-wrap items-center gap-x-2">
                <Keyboard className="size-4 text-[var(--brand)]" />
                <h2 className="text-[15px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
                  Keyboard shortcuts
                </h2>
                {card && (
                  <p className="text-[12px] leading-[16px] text-[var(--ink-tertiary)]">What does nothing on the open card is left out.</p>
                )}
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

            {/* Two stacks side by side, and one below the other where there is no room. The body
                scrolls down when it is taller than the window, never sideways. */}
            <div className="grid max-h-[72vh] grid-cols-1 gap-5 overflow-y-auto p-5 sm:grid-cols-2">
              {inTwoStacks(shortcutsFor(card, hasFlow)).map((stack, side) => (
                <div key={side} className="flex flex-col gap-5">
                  {stack.map((group) => (
                    <div key={group.title}>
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
                                <Kbd key={k}>{keysHere(k)}</Kbd>
                              ))}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
