import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Eye, ListChecks } from 'lucide-react';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { ChatMessage } from '@/components/ui/chat-message';
import type { DecisionSelection } from '@/lib/api';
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
  answerKey,
  canTakeAllDefaults,
  choicesFor,
  chosenPress,
  defaultPress,
  EMPTY_ROW,
  goesAtOnce,
  holdsWork,
  isPending,
  outcomeWords,
  ridesWords,
  rowDraftStaleReason,
  safeDefaultRows,
  selectionFor,
  sendSummary,
  sendsWords,
  type Answer,
  type RowModel,
} from './logic';
import type { DecisionDraftState } from './useDecisionDraft';

export interface DecisionPanelProps {
  state: DecisionDraftState;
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
  /** The plan still reads what the message asks. The questions are there, and the place of their buttons waits. */
  reads?: boolean;
  /** Opens the conversation in Comms with somebody that a question is about. */
  onOpenComms?: (id: string) => void;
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

/** The name of the button that takes every default, beside those of the rows. */
const ALL = 'all';

/**
 * The agent's open questions, one row each, docked above the composer. Each can be answered without the others and
 * without any other message. With one question a press on an answer sends it, unless it reaches somebody or cannot be
 * taken back: then a strip shows what goes out and asks once more. With several a press chooses, and Send takes all
 * chosen answers along in one message. "Approve all defaults" sends when every open question has a default that can
 * be undone, or by which nothing happens, and else it chooses those.
 */
export function DecisionPanel({
  state,
  disabled,
  hasNote,
  fileCount,
  lane = null,
  previewText,
  onSend,
  onSendSelections,
  gone = 0,
  reads: planReads = false,
  onOpenComms,
  keysEnabled,
  phone = false,
  inTalk = phone,
  sendSlot = null,
}: DecisionPanelProps) {
  const { rows, draft, pending, staleRows, selections, problems, setChoice, setText, setChanged, reopen, closeReopened, reviewLatest, selectSafe } = state;
  const multi = rows.length > 1;
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const listId = useId();
  const earlierId = useId();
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

  const inWork = (row: RowModel) => draft.reopened.includes(row.index) || holdsWork(draft.rows[String(row.index)]);
  // Whoever answers already is not made to wait.
  const reads = planReads && !rows.some(inWork);

  /** What only an earlier message asks for is one line, until it is opened, worked on, or all that is left. */
  const [unfolded, setUnfolded] = useState(false);
  const earlier = rows.filter((row) => row.askedBefore);
  const openEarlier = pending.filter((row) => row.askedBefore);
  const earlierStays = openEarlier.length === pending.length || openEarlier.some(inWork);
  const showsEarlier = unfolded || earlierStays;
  const inView = useMemo(() => (showsEarlier ? pending : pending.filter((row) => !row.askedBefore)), [pending, showsEarlier]);
  /** The only question in view. One press answers it. */
  const alone = inView.length === 1 ? inView[0] : null;

  const hasChoices = selections.length > 0 || problems.length > 0;
  const allSafe = !reads && canTakeAllDefaults(inView, draft);
  // Words of the person's own can stand in a row whose field is closed again. They must not be lost at one press.
  const written = inView.some((row) => holdsWork(draft.rows[String(row.index)]));
  // What stands in the composer would go out with any answer, so nothing goes at one press then: Send shows all of it first.
  const composerDirty = hasNote || fileCount > 0 || lane !== null;
  const safeUnset = useMemo(
    () => (reads ? [] : safeDefaultRows(inView, draft).filter((row) => !(draft.rows[String(row.index)] ?? EMPTY_ROW).choice)),
    [inView, draft, reads]
  );

  // The answer that a press is sending, by its row and its name. The button says so itself, and everything else waits.
  const [atOnce, setAtOnce] = useState<string | null>(null);
  /** Where the last one stands: out, or why not. It counts until the card moves on. */
  const [last, setLast] = useState<{ key: string; stands: string; turn: string } | null>(null);
  const turn = JSON.stringify([draft.askMessageId, gone, rows.map(({ answered, revision }) => [answered?.answeredAt, revision])]);
  const stood = last?.turn === turn ? last : null;
  useEffect(() => {
    if (last && last.turn !== turn) setLast(null);
  }, [last, turn]);
  const busy = atOnce !== null || stood?.stands === 'Sent';

  // The row the keyboard acts on: the one picked, or the only one there is.
  const activeRow: RowModel | null = useMemo(() => {
    return inView.find((row) => row.index === activeIndex) ?? alone;
  }, [inView, alone, activeIndex]);

  useEffect(() => {
    claimDecisionDigits(keysEnabled && inView.length >= 2);
    return () => claimDecisionDigits(false);
  }, [keysEnabled, inView.length]);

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
    (row: RowModel, answer: Answer) => {
      const current = (draft.rows[String(row.index)] ?? EMPTY_ROW).choice;
      focusRowFor.current = null;
      if (typeof answer === 'string') setChoice(row.index, answer);
      else setChoice(row.index, answer.choice, answer);
      setActiveIndex(row.index);
      if (answer === 'override' && current !== 'override') focusInputFor.current = row.index;
    },
    [draft.rows, setChoice]
  );

  useEffect(() => {
    ensureShortcutGuardInstalled();
    if (!keysEnabled || disabled || busy) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainKey(event)) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      if (isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      const key = event.key;

      if (/^[1-9]$/.test(key) && inView.length >= 2) {
        const wanted = Number(key);
        const row = inView.find((r) => r.numbered && r.number === wanted) ?? inView[wanted - 1];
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
        selectSafe(safeUnset);
        return;
      }
      // A folded list takes no blind choices: its letter keys wait until it is open again.
      if (event.shiftKey || !activeRow || folded || reads) return;
      const [first] = activeRow.presses;
      if (letter === 'd' && first) {
        event.preventDefault();
        choose(activeRow, first);
      } else if (letter === 'o') {
        event.preventDefault();
        choose(activeRow, 'override');
      } else if (letter === 'h' && choicesFor(activeRow).includes('hold')) {
        event.preventDefault();
        choose(activeRow, 'hold');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysEnabled, disabled, busy, inView, activeRow, safeUnset, selectSafe, choose, folded, reads]);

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
  const lone = alone && chosenPress(alone, draft.rows[String(alone.index)]);
  /** The strip under the only question has the second press, so the row that sends is not there twice. */
  const asksOnce = Boolean(lone?.once) && staleRows.length === 0;
  const footer = hasChoices && !asksOnce;

  const sendNow = async (key: string, answers: DecisionSelection[]) => {
    setAtOnce(key);
    setLast(null);
    const stands = await onSendSelections(answers).catch(() => 'Not sent').finally(() => setAtOnce(null));
    setLast({ key, stands: stands ?? 'Sent', turn });
    if (stands) throw new Error(stands);
  };
  const takeDefaults = () => sendNow(ALL, inView.map((row) => selectionFor(row, defaultPress(row)!, draft)));

  const [{ reading, sensitive }] = rows;
  const title = multi ? 'Questions' : reading?.kind === 'offer' ? 'Offer' : sensitive || reading?.kind === 'do' ? 'Your step' : 'Question';

  const name = (
    <>
      <ListChecks size={14} className="shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
      <h3 className="text-[12.5px] leading-[18px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
        {title}
      </h3>
      {multi && (
        <ToneBadge tone={inView.length > 0 ? 'brand' : 'ok'} numeric data-decision-count>
          {inView.length > 0 ? `${inView.length} open` : 'All answered'}
        </ToneBadge>
      )}
    </>
  );

  const drawn = (row: RowModel) => {
    const entry = draft.rows[String(row.index)] ?? EMPTY_ROW;
    const staleReason = rowDraftStaleReason(row, draft.rows[String(row.index)], draft.reopened.includes(row.index));
    const now = row === alone && !composerDirty && staleReason === null && entry.choice === null && entry.text.trim() === '';
    const mine = (key: string | undefined) => (key?.startsWith(`${row.index}/`) ? key.slice(`${row.index}/`.length) : null);
    return (
      <DecisionRow
        key={`${row.readingId ?? ''}/${row.index}`}
        ref={(el) => {
          if (el) rowRefs.current.set(row.index, el);
          else rowRefs.current.delete(row.index);
        }}
        row={row}
        draft={entry}
        pending={isPending(row, draft)}
        staleReason={staleReason}
        multi={multi}
        roomy={phone}
        active={activeRow?.index === row.index && inView.length > 1}
        disabled={disabled}
        busy={busy}
        atOnce={now}
        going={mine(atOnce ?? undefined)}
        stands={mine(stood?.key) && stood!.stands}
        reads={reads}
        rides={asksOnce ? ridesWords({ hasNote, files: fileCount, lane }) : ''}
        second={asksOnce && row === alone ? { canSend, onSend } : undefined}
        onAnswer={(answer) => {
          // Where it did not go out, the row says so.
          if (now && goesAtOnce(answer)) void sendNow(`${row.index}/${answerKey(answer)}`, [selectionFor(row, answer, draft)]).catch(() => undefined);
          else choose(row, answer);
        }}
        onText={(text) => setText(row.index, text)}
        onChanged={(text) => setChanged(row.index, text)}
        onReopen={() => {
          reopen(row.index);
          setActiveIndex(row.index);
        }}
        onKeepAnswer={() => closeReopened(row.index)}
        onReviewLatest={() => reviewLatest(row.index)}
        onActivate={() => setActiveIndex(row.index)}
        onOpenComms={onOpenComms}
        registerInput={(el) => {
          if (el) inputRefs.current.set(row.index, el);
          else inputRefs.current.delete(row.index);
        }}
      />
    );
  };

  return (
    <section
      data-decision-panel
      data-open-count={inView.length}
      aria-label={title}
      className="flex min-h-0 shrink flex-col"
    >
      {/* In the conversation a single question stands right under the message that asks it, and needs no head */}
      {(!inTalk || multi) && <header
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
        {allSafe && !hasChoices && !written && !composerDirty && inView.length > 1 ? (
          <div data-approve-defaults className="ml-auto max-w-full shrink-0">
            <GlassActionButton
              size={phone ? 'lg' : touch ? 'md' : 'sm'}
              disabled={atOnce !== ALL && stood?.key !== ALL && (disabled || busy || staleRows.length > 0)}
              resetKey={turn}
              pendingLabel="Sending"
              successLabel="Sent"
              errorLabel={stood?.key === ALL ? stood.stands : 'Not sent'}
              onAction={takeDefaults}
            >
              Approve all defaults
            </GlassActionButton>
          </div>
        ) : (
          safeUnset.length > 1 && (
            <Button
              type="button"
              size="compact"
              variant="tertiary"
              disabled={disabled || busy}
              aria-keyshortcuts={touch ? undefined : 'Shift+D'}
              data-safe-defaults
              className={cn(
                'ml-auto h-auto max-w-full shrink-0 py-1 whitespace-normal',
                phone ? 'min-h-11 px-3.5 text-[13px]' : 'min-h-7 pointer-coarse:min-h-11 sm:h-7 sm:py-0 sm:whitespace-nowrap'
              )}
              onClick={() => selectSafe(safeUnset)}
            >
              <span className="inline-flex flex-wrap items-center justify-center gap-1">
                <span>Approve all defaults</span>
                {!touch && <KeyCaps aria-hidden keys="⇧D" className="hidden sm:inline-flex" />}
              </span>
            </Button>
          )
        )}
      </header>}

      <div
        id={listId}
        data-decision-rows
        hidden={folded}
        className={cn(
          inTalk
            ? 'flex-col gap-2'
            : '-mx-1 min-h-0 max-h-[66dvh] shrink flex-col gap-2 overflow-y-auto px-1 pb-1 scroll-fade [--scroll-fade-size:28px]! [@media(max-height:500px)]:max-h-none [@media(max-height:500px)]:shrink-0 [@media(max-height:500px)]:overflow-visible max-sm:[@media(max-height:680px)]:max-h-none max-sm:[@media(max-height:680px)]:shrink-0 max-sm:[@media(max-height:680px)]:overflow-visible',
          folded ? 'hidden' : 'flex'
        )}
      >
        {rows.filter((row) => !row.askedBefore).map(drawn)}
        {earlier.length > 0 && (
          <div data-asked-before={showsEarlier ? 'open' : 'folded'} className={cn('flex shrink-0 flex-col', phone ? 'gap-2' : 'gap-1.5')}>
            <button
              type="button"
              aria-expanded={showsEarlier}
              aria-controls={earlierId}
              disabled={earlierStays}
              onClick={() => setUnfolded(!unfolded)}
              className="flex min-h-8 items-center gap-2 self-start rounded-lg px-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)] outline-none transition-colors hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] pointer-coarse:min-h-11"
            >
              Asked before
              {openEarlier.length > 0 && <ToneBadge numeric>{openEarlier.length} open</ToneBadge>}
              {!earlierStays && (
                <ChevronDown size={13} aria-hidden className={cn('shrink-0 text-[var(--ink-tertiary)] transition-transform duration-150', !showsEarlier && '-rotate-90')} />
              )}
            </button>
            <div id={earlierId} hidden={!showsEarlier} className={cn('flex-col', phone ? 'gap-2' : 'gap-1.5', showsEarlier && 'flex')}>
              {showsEarlier && earlier.map(drawn)}
            </div>
          </div>
        )}
      </div>

      {inTalk && sendSlot && createPortal(
        footer && (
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
        {footer && !inTalk && (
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
