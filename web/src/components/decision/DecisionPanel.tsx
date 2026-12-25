import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Eye, ListChecks } from 'lucide-react';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { READING_WORDS, ReadingBadge } from '@/components/inbox/ReadingBadge';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { ChatMessage } from '@/components/ui/chat-message';
import type { DecisionSelection } from '@/lib/api';
import type { InboxCard } from '@/lib/types';
import { useFinger } from '@/hooks/useMediaQuery';
import { KeyCaps } from '@/lib/key-cap';
import { keysHere } from '@/lib/keys';
import { claimDecisionDigits, isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import {
  ensureShortcutGuardInstalled,
  isShortcutSuppressedAfterInvoluntaryBlur,
} from '@/lib/shortcut-guard';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';
import { DecisionRow } from './DecisionRow';
import { DockSendRow } from './DockSendRow';
import {
  canTakeAllDefaults,
  choicesFor,
  EMPTY_ROW,
  isPending,
  outcomeWords,
  rowAskText,
  rowContextText,
  rowDefaultAction,
  rowDraftStaleReason,
  rowRevision,
  safeDefaultRows,
  sendSummary,
  sendsWords,
  settledByWords,
  type RowModel,
} from './logic';
import { KeptLine, keptWords } from './MovedLine';
import type { DecisionDraftState } from './useDecisionDraft';
import { useWaitingRows } from './useWaitingRows';

export interface DecisionPanelProps {
  cardId: string;
  state: DecisionDraftState;
  /** The plan reads which of the open items the person's words settle. */
  reading?: boolean;
  /** The card cannot take answers right now. */
  disabled: boolean;
  /** The composer holds text that will ride along as a note. */
  hasNote: boolean;
  /** Files attached in the composer that will ride along. */
  fileCount: number;
  /** The lane picked in the composer, which will ride along too. */
  lane?: 'min' | 'max' | null;
  /** The exact message the agent will receive if the operator sends now. */
  previewText: string;
  /** Send the chosen answers, with the note and the files. */
  onSend: () => void;
  /** Send these answers at once, without going through the per-row choices. Ends when they are out, or with the word for where they stand. */
  onSendSelections: (selections: DecisionSelection[]) => Promise<string | undefined>;
  /** Counts the messages that did not go out and are gone since, so that a button stops speaking of them. */
  gone?: number;
  /** The person's words that keep the card open because they move something, when nobody could read what. */
  kept?: InboxCard['keptBy'];
  /** Gives an item its old day back, which the person had moved to another one in their own words. Null says that the words of `kept` move nothing. */
  onUndoMove?: (index: number | null, move: NonNullable<RowModel['moved'] | InboxCard['keptBy']>) => void;
  /** Whether that is on its way. */
  movingBack?: (index: number | null) => boolean;
  /** False while another surface owns the keyboard (batch select, the palette). */
  keysEnabled: boolean;
  /** On a phone everything has the size of a thumb. */
  phone?: boolean;
  /**
   * On a phone and in a narrow column the list stands in the conversation, under the question.
   * The row that sends goes into `sendSlot`, a place in the dock, so it is always in view.
   */
  inTalk?: boolean;
  sendSlot?: HTMLElement | null;
}

/** Tells a screen reader that the answer is being read, and then how many items are open. */
function ReadingAloud({ reading, count }: { reading: boolean; count: string }) {
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (reading) setRead(true);
  }, [reading]);
  return <span role="status" className="sr-only">{reading ? READING_WORDS : read && count}</span>;
}

/**
 * The agent's open questions, one row each, docked above the composer. Each row shows the exact
 * ask and the exact default, and takes one choice. Nothing is sent until the operator presses
 * Send, except by "Approve default" on the only open question and "Approve all defaults" over several.
 * Both are offered only when every open row has a default that can be undone, or by which nothing happens.
 */
export function DecisionPanel({
  cardId,
  state,
  reading = false,
  disabled,
  hasNote,
  fileCount,
  lane = null,
  previewText,
  onSend,
  onSendSelections,
  gone = 0,
  kept,
  onUndoMove,
  movingBack,
  keysEnabled,
  phone = false,
  inTalk = phone,
  sendSlot = null,
}: DecisionPanelProps) {
  const { rows, draft, pending, staleRows, selections, problems, setChoice, setText, reopen, closeReopened, reviewLatest, selectSafe } = state;
  const multi = rows.length > 1;
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const listId = useId();
  // The list can fold away so the conversation gets the room, unless it is part of the conversation.
  const [shut, setFolded] = useState(false);
  const folded = shut && !inTalk;
  // Key hints are noise where there is no keyboard.
  const touch = useFinger();
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  const inputRefs = useRef(new Map<number, HTMLTextAreaElement>());
  const focusInputFor = useRef<number | null>(null);
  // The row a digit key asked to focus on the next frame. A choice made before that frame
  // withdraws it, so the row never takes the caret back out of an override field.
  const focusRowFor = useRef<number | null>(null);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  /** The rows that the person's words settled, opened again or moved while somebody is at the panel. */
  const waiting = useWaitingRows(cardId, rows, panelRef, kept);
  const waits = waiting.settled.size + waiting.opened.size + waiting.moves.size > 0;
  /** A row that still stands folded, as it stood. One that something is chosen for stands open. */
  const foldedStill = ({ index }: RowModel) => {
    const stood = waiting.opened.get(index);
    return stood && !isPending(stood, draft) ? stood : undefined;
  };

  const hasChoices = selections.length > 0 || problems.length > 0;
  const allSafe = canTakeAllDefaults(rows, draft);
  // Words of the person's own can stand in a row whose field is closed again, or in the composer. They must not be lost or sent without preview at one press.
  const written = pending.some((row) => (draft.rows[String(row.index)] ?? EMPTY_ROW).text.trim() !== '');
  const composerDirty = hasNote || fileCount > 0 || lane !== null;
  // Defaults are on their way out at one press. The button says so itself, and everything else waits.
  const [atOnce, setAtOnce] = useState(false);
  /** What it says when that did not get them out. */
  const [notSent, setNotSent] = useState('Not sent');
  /** A button that sends at once is as new when this changes. */
  const resetKey = `${draft.askMessageId ?? 'none'}/${gone}`;
  const safeUnset = useMemo(
    () => safeDefaultRows(rows, draft).filter((row) => !(draft.rows[String(row.index)] ?? EMPTY_ROW).choice),
    [rows, draft]
  );

  const sendsAll = allSafe && !hasChoices && !written && !composerDirty && pending.length > 1;
  const sendsOne = allSafe && !written && !composerDirty && pending.length === 1;
  // A press on a default sends it or only marks it. While somebody is at the panel no button turns from the one into the other, or goes away.
  const offered = useRef<{ button: 'all' | 'safe' | null; one: boolean }>({ button: null, one: false });
  if (!waits) offered.current = { button: sendsAll ? 'all' : safeUnset.length > 1 ? 'safe' : null, one: sendsOne };
  const { button, one } = offered.current;

  // The row the keyboard acts on: the one picked, or the only one there is.
  const activeRow: RowModel | null = useMemo(() => {
    const picked = pending.find((row) => row.index === activeIndex);
    if (picked) return picked;
    return pending.length === 1 ? pending[0] : null;
  }, [pending, activeIndex]);

  useEffect(() => {
    claimDecisionDigits(keysEnabled && pending.length >= 2);
    return () => claimDecisionDigits(false);
  }, [keysEnabled, pending.length]);

  // Once the override field for a row exists, put the caret in it.
  useEffect(() => {
    const index = focusInputFor.current;
    if (index === null) return;
    const input = inputRefs.current.get(index);
    if (input) {
      focusInputFor.current = null;
      input.focus();
    }
  });

  const choose = useCallback(
    (row: RowModel, choice: DecisionSelection['choice']) => {
      const current = (draft.rows[String(row.index)] ?? EMPTY_ROW).choice;
      focusRowFor.current = null;
      setChoice(row.index, choice);
      setActiveIndex(row.index);
      if (choice === 'override' && current !== 'override') focusInputFor.current = row.index;
    },
    [draft.rows, setChoice]
  );

  useEffect(() => {
    ensureShortcutGuardInstalled();
    if (!keysEnabled || disabled || atOnce) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainKey(event)) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      const key = event.key;

      if (/^[1-9]$/.test(key) && pending.length >= 2) {
        const wanted = Number(key);
        const row = pending.find((r) => r.number === wanted) ?? pending[wanted - 1];
        if (!row) return;
        event.preventDefault();
        setFolded(false);
        setActiveIndex(row.index);
        // The row may be unfolding: focus it once it is back in the layout.
        focusRowFor.current = row.index;
        requestAnimationFrame(() => {
          if (focusRowFor.current !== row.index) return;
          focusRowFor.current = null;
          const el = rowRefs.current.get(row.index);
          if (!el || isTypingTarget(document.activeElement)) return;
          el.focus({ preventScroll: true });
          el.scrollIntoView({ block: 'nearest' });
        });
        return;
      }

      const letter = key.toLowerCase();
      if (letter === 'd' && event.shiftKey) {
        if (safeUnset.length === 0) return;
        event.preventDefault();
        setFolded(false);
        selectSafe();
        return;
      }
      // A folded list takes no blind choices: its letter keys wait until it is open again.
      if (event.shiftKey || !activeRow || folded) return;
      const [first] = choicesFor(activeRow);
      if (letter === 'd' && first !== 'override') {
        event.preventDefault();
        choose(activeRow, first);
      } else if (letter === 'o') {
        event.preventDefault();
        choose(activeRow, 'override');
      } else if (letter === 'h') {
        event.preventDefault();
        choose(activeRow, 'hold');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysEnabled, disabled, atOnce, pending, activeRow, safeUnset.length, selectSafe, choose, folded]);

  // The preview closes on Escape and on a click anywhere outside the footer.
  useEffect(() => {
    if (!previewOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setPreviewOpen(false);
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (footerRef.current && event.target instanceof Node && !footerRef.current.contains(event.target)) {
        setPreviewOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [previewOpen]);

  useEffect(() => {
    if (!hasChoices) setPreviewOpen(false);
  }, [hasChoices]);

  if (rows.length === 0) return null;

  const sendLabel = sendSummary(selections.length, hasNote, fileCount);
  const sends = sendsWords(rows, selections, { hasNote, files: fileCount, lane });
  const outcome = outcomeWords(rows, draft, { selections, problems }, staleRows);
  const canSend = !disabled && selections.length > 0 && problems.length === 0 && staleRows.length === 0;
  const takeAllSelections = (): DecisionSelection[] =>
    pending.map((row) => {
      const entry = draft.rows[String(row.index)];
      const isReopened = draft.reopened.includes(row.index);
      const hasLegacyEntry =
        isReopened || Boolean(entry && (entry.choice !== null || entry.text.trim().length > 0));
      const expectedPriorAnsweredAt =
        entry?.baseAnsweredAt !== undefined
          ? entry.baseAnsweredAt
          : hasLegacyEntry
            ? null
            : rowRevision(row);
      const expectedDefaultAction =
        entry && (entry.choice === 'default' || entry.choice === 'approve') && entry.baseDefaultAction !== undefined
          ? entry.baseDefaultAction
          : rowDefaultAction(row);
      const expectedAsk =
        entry?.baseAsk !== undefined ? entry.baseAsk : rowAskText(row);
      const expectedContext =
        entry?.baseContext !== undefined ? entry.baseContext : rowContextText(row);
      return {
        index: row.index,
        choice: 'default',
        expectedDefaultAction,
        expectedAsk,
        expectedContext,
        expectedPriorAnsweredAt,
      };
    });

  const count = pending.length > 0 ? `${pending.length} open` : multi ? 'All answered' : 'Answered';
  const takeDefaults = async () => {
    setAtOnce(true);
    const stands = await onSendSelections(takeAllSelections()).finally(() => setAtOnce(false));
    if (!stands) return;
    setNotSent(stands);
    throw new Error(stands);
  };
  const title = multi ? 'Questions' : rows[0].sensitive ? 'Your step' : 'Question';

  const name = (
    <>
      <ListChecks size={14} className="shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
      <h3
        // A narrow phone has no room for both beside the button, and a second line would push the rows down.
        className={cn('text-[12.5px] leading-[18px] text-[var(--ink)]', reading && phone && 'sr-only')}
        style={{ fontVariationSettings: '"wght" 600' }}
      >
        {title}
      </h3>
      {reading ? <ReadingBadge /> : (multi || (pending.length === 0 && settledByWords(rows[0]))) && (
        <ToneBadge tone={pending.length > 0 ? 'brand' : 'ok'} numeric data-decision-count>
          {count}
        </ToneBadge>
      )}
    </>
  );

  return (
    <section
      ref={panelRef}
      data-decision-panel
      data-open-count={pending.length}
      aria-label={title}
      className="flex min-h-0 shrink flex-col"
    >
      <ReadingAloud reading={reading} count={kept ? `${count}. ${keptWords(kept)}` : count} />
      <header
        className={cn(
          'flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-1',
          folded ? 'pb-0.5' : 'pb-2'
        )}
      >
        {inTalk ? (
          <span className="flex min-w-0 items-center gap-2">{name}</span>
        ) : (
          <button
            type="button"
            data-decision-fold
            aria-expanded={!folded}
            aria-controls={listId}
            onClick={() => setFolded((value) => !value)}
            className="-ml-1 flex min-h-8 min-w-0 items-center gap-2 rounded-lg px-1 pointer-coarse:min-h-11 outline-none transition-colors hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
          >
            {name}
            <ChevronDown
              size={13}
              aria-hidden
              className={cn('shrink-0 text-[var(--ink-tertiary)] transition-transform duration-150', folded && '-rotate-90')}
            />
            <span className="sr-only">{folded ? 'Show the list' : 'Hide the list'}</span>
          </button>
        )}
        {button === 'all' ? (
          <div data-approve-defaults className="ml-auto max-w-full shrink-0">
            <GlassActionButton
              size={phone ? 'lg' : touch ? 'md' : 'sm'}
              disabled={!atOnce && (disabled || staleRows.length > 0 || !sendsAll)}
              resetKey={resetKey}
              pendingLabel="Sending"
              successLabel="Sent"
              errorLabel={notSent}
              onAction={takeDefaults}
            >
              Approve all defaults
            </GlassActionButton>
          </div>
        ) : (
          button === 'safe' && (
            <Button
              type="button"
              size="compact"
              variant="tertiary"
              disabled={disabled || atOnce || safeUnset.length === 0}
              aria-keyshortcuts={touch ? undefined : 'Shift+D'}
              data-safe-defaults
              className={cn(
                'ml-auto h-auto max-w-full shrink-0 py-1 whitespace-normal',
                phone ? 'min-h-11 px-3.5 text-[13px]' : 'min-h-7 pointer-coarse:min-h-11 sm:h-7 sm:py-0 sm:whitespace-nowrap'
              )}
              onClick={selectSafe}
            >
              <span className="inline-flex flex-wrap items-center justify-center gap-1">
                <span>Approve all defaults</span>
                {!touch && <KeyCaps aria-hidden keys="⇧D" className="hidden sm:inline-flex" />}
              </span>
            </Button>
          )
        )}
      </header>

      {waiting.kept && onUndoMove && (
        <div data-kept-open className="shrink-0 px-1 pb-2">
          <KeptLine
            kept={waiting.kept}
            roomy={phone}
            disabled={disabled || atOnce || movingBack?.(null) === true}
            onUndo={() => {
              waiting.movesNow(null);
              rowRefs.current.get(pending[0]?.index ?? -1)?.focus({ preventScroll: true });
              onUndoMove(null, waiting.kept!);
            }}
          />
        </div>
      )}

      <div
        id={listId}
        data-decision-rows
        hidden={folded}
        className={cn(
          inTalk
            ? 'flex-col gap-2'
            // Without "relative" the hidden words of rows out of sight would make the whole card scroll
            : 'relative -mx-1 min-h-0 shrink flex-col gap-1.5 overflow-y-auto px-1 pb-1 max-h-[min(28dvh,320px)] sm:max-h-[min(30dvh,340px)] [@media(max-height:500px)]:max-h-none [@media(max-height:500px)]:shrink-0 [@media(max-height:500px)]:overflow-visible max-sm:[@media(max-height:680px)]:max-h-none max-sm:[@media(max-height:680px)]:shrink-0 max-sm:[@media(max-height:680px)]:overflow-visible',
          folded ? 'hidden' : 'flex'
        )}
      >
        {rows.map((row) => {
          const staleReason = rowDraftStaleReason(
            row,
            draft.rows[String(row.index)],
            draft.reopened.includes(row.index)
          );
          const stood = foldedStill(row);
          const shown = stood ?? waiting.shown(row);
          return (
          <DecisionRow
            key={row.index}
            ref={(el) => {
              if (el) rowRefs.current.set(row.index, el);
              else rowRefs.current.delete(row.index);
            }}
            row={shown}
            openAgain={stood !== undefined}
            moves={waiting.moves.has(row.index)}
            draft={draft.rows[String(row.index)] ?? EMPTY_ROW}
            pending={waiting.settled.has(row.index) || (!stood && isPending(row, draft))}
            waiting={waiting.settled.has(row.index)}
            settled={!isPending(row, draft)}
            stale={staleReason !== null}
            staleReason={staleReason}
            multi={multi}
            roomy={phone}
            active={activeRow?.index === row.index && pending.length > 1}
            disabled={disabled}
            onTake={one ? (sendsOne ? takeDefaults : null) : undefined}
            taking={atOnce}
            notSent={notSent}
            resetKey={resetKey}
            onChoice={(choice) => choose(row, choice)}
            onText={(text) => setText(row.index, text)}
            onReopen={() => {
              if (stood) waiting.open(row.index);
              else reopen(row.index);
              setActiveIndex(row.index);
            }}
            onKeepAnswer={() => closeReopened(row.index)}
            onReviewLatest={() => reviewLatest(row.index)}
            onUndoMove={onUndoMove && shown.moved && (() => {
              waiting.movesNow(row.index);
              // Its button goes away with the day, and the keyboard would start again at the top of the page
              rowRefs.current.get(row.index)?.focus({ preventScroll: true });
              onUndoMove(row.index, shown.moved!);
            })}
            movingBack={movingBack?.(row.index)}
            onActivate={() => setActiveIndex(row.index)}
            registerInput={(el) => {
              if (el) inputRefs.current.set(row.index, el);
              else inputRefs.current.delete(row.index);
            }}
          />
          );
        })}
      </div>

      {inTalk && sendSlot && createPortal(
        hasChoices && (
          <DockSendRow
            roomy={phone}
            outcome={outcome}
            sends={selections.length > 0 ? sends : null}
            sendLabel={sendLabel}
            previewText={previewText}
            canPreview={selections.length > 0}
            canSend={canSend}
            keysEnabled={keysEnabled}
            onSend={onSend}
          />
        ),
        sendSlot
      )}
      <AnimatePresence initial={false}>
        {hasChoices && !inTalk && (
          <motion.div
            ref={footerRef}
            key="footer"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.fast}
            className="relative shrink-0"
          >
            <div data-decision-footer className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-1 pt-2">
              {/* What goes out stands here before it does, cut off where the line ends. A press shows all of it. */}
              <div className="flex min-w-0 flex-[1_1_12rem]">
                {selections.length > 0 && (
                  <button
                    type="button"
                    data-preview-toggle
                    aria-expanded={previewOpen}
                    title="Show the whole message"
                    onClick={() => setPreviewOpen((open) => !open)}
                    className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] leading-[16px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                  >
                    <Eye size={13} className="shrink-0" aria-hidden />
                    <span data-send-summary className="truncate">{sends}</span>
                  </button>
                )}
              </div>
              <span data-decision-outcome className="text-[12px] leading-[16px] text-[var(--ink-tertiary)]">
                {outcome}
              </span>
              <Button
                type="button"
                size="compact"
                variant="primary"
                data-send-decisions
                disabled={!canSend}
                shortcut={touch ? undefined : keysHere('⌘↵')}
                onClick={onSend}
              >
                {sendLabel}
              </Button>
            </div>

            <AnimatePresence>
              {previewOpen && selections.length > 0 && (
                <motion.div
                  key="preview"
                  role="group"
                  aria-label="Reply preview"
                  data-reply-preview
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.98 }}
                  transition={spring.fast}
                  className="absolute bottom-full left-0 z-[var(--z-popover)] mb-2 w-[min(460px,100%)] origin-bottom-left rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] p-3 shadow-[0_18px_48px_-18px_rgba(17,25,48,0.35)]"
                >
                  <p className="mb-2 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
                    The agent receives exactly this.
                  </p>
                  <div className="max-h-[260px] overflow-y-auto">
                    <ChatMessage from="user" size="compact">
                      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{previewText}</span>
                    </ChatMessage>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
