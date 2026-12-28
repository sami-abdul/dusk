import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Eye, ListChecks } from 'lucide-react';
import { READING_WORDS, ReadingBadge } from '@/components/inbox/ReadingBadge';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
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
import { ANSWERED, DecisionRow, SETTLED, type AsksUntil, type DecisionRowProps } from './DecisionRow';
import { DefaultLine } from './DefaultLine';
import { DockSendRow } from './DockSendRow';
import {
  answerKey,
  approvesDefault,
  canTakeAllDefaults,
  choicesFor,
  chosenPress,
  defaultPress,
  EMPTY_ROW,
  goesAtOnce,
  holdsWork,
  inOrder,
  isPending,
  linesFor,
  outcomeWords,
  ridesWords,
  rowDraftStaleReason,
  safeDefaultRows,
  selectionFor,
  sendSummary,
  sendsWords,
  settledByAgent,
  settledByWords,
  sharedDefaults,
  withoutDefault,
  type Answer,
  type RowModel,
  type SharedDefault,
} from './logic';
import { KeptLine, keptWords } from './MovedLine';
import { WHY_ONCE_MORE } from './OnceMore';
import type { DecisionDraftState } from './useDecisionDraft';
import { LOOK_AGAIN_MS, useLookAgain } from './useSteadyAsk';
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
  /** The person dictates something for the composer, and its words are still to come. */
  speaks?: boolean;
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
  /** Where the answers stand that wait here and do not go out by themselves, each at its question. */
  standing?: ReadonlyMap<number, string>;
  /** The plan still reads what the message asks. The questions are there, and the place of their buttons waits. */
  reads?: boolean;
  /** Opens the conversation in Comms with somebody that a question is about. */
  onOpenComms?: (id: string) => void;
  /** The person's words that keep the card open because they move something, when nobody could read what. */
  kept?: InboxCard['keptBy'];
  /** Gives an item its old day back, which the person had moved to another one. Null says that the words of `kept` move nothing. Calls `onRefused` if the server refuses it. */
  onUndoMove?: (index: number | null, move: NonNullable<RowModel['moved'] | InboxCard['keptBy']>, onRefused?: () => void) => void;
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
  /** Gets how to ask whether somebody is at the questions right now, see `useWaitingRows`. */
  isThere?: RefObject<() => boolean>;
}

/** The name of the button that takes every default, beside those of the rows. */
const ALL = 'all';
/** The name of the button for a default that several questions share. No row has it: theirs begin with a number. */
const sharedName = ({ key }: SharedDefault) => `default/${key}`;

/** Tells a screen reader that the answer is being read, and then how many items are open. */
function ReadingAloud({ reading, count }: { reading: boolean; count: string }) {
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (reading) setRead(true);
  }, [reading]);
  return <span role="status" className="sr-only">{reading ? READING_WORDS : read && count}</span>;
}

/**
 * The agent's open questions, one row each, docked above the composer. Each can be answered without the others and
 * without any other message. With one question a press on an answer sends it, unless it reaches somebody or cannot be
 * taken back: then a strip shows what goes out and asks once more. With several a press chooses, and Send takes all
 * chosen answers along in one message. A default that several questions share stands once below them, with one button for
 * them. "Approve all defaults" sends when every open question has a default that can
 * be undone, or by which nothing happens, and else it chooses those. Where one shared default is all it would take, the
 * button of that does this in its place.
 */
export function DecisionPanel({
  cardId,
  state,
  reading = false,
  disabled,
  hasNote,
  speaks = false,
  fileCount,
  lane = null,
  previewText,
  onSend,
  onSendSelections,
  gone = 0,
  standing,
  reads: planReads = false,
  onOpenComms,
  kept,
  onUndoMove,
  movingBack,
  keysEnabled,
  phone = false,
  inTalk = phone,
  sendSlot = null,
  isThere,
}: DecisionPanelProps) {
  const { rows, draft, staleRows, selections, problems, setChoice, setText, setChanged, reopen, closeReopened, reviewLatest, selectSafe } = state;
  const pending = useMemo(() => inOrder(state.pending), [state.pending]);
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
  const panelRef = useRef<HTMLElement | null>(null);
  /** The rows that the person's words settled, opened again or moved while somebody is at the panel. */
  const waiting = useWaitingRows(cardId, rows, panelRef, kept);
  useEffect(() => {
    if (isThere) isThere.current = waiting.isThere;
  });
  const waits = waiting.settled.size + waiting.opened.size + waiting.moves.size > 0;
  /** A row that still stands folded, as it stood. One that something is chosen for stands open. */
  const foldedStill = ({ index }: RowModel) => {
    const before = waiting.opened.get(index);
    return before && !isPending(before, draft) ? before : undefined;
  };
  /**
   * How the panel stood before that. A press sends or only chooses, and until nobody is at the panel none turns from
   * the one into the other, no button goes away and nothing unfolds. `chooses`: there were several questions, so a press only chose.
   */
  const stable = useRef<{ all: 'sends' | 'chooses' | null; alone: number | null; earlierLeft: boolean; chooses: boolean; byLine: string | null }>({
    all: null, alone: null, earlierLeft: false, chooses: false, byLine: null,
  });
  /** A press that only chose goes on doing so while somebody is there, also when a button answered the other question. */
  const stillChooses = stable.current.chooses && waiting.isThere();

  /** The question whose "Not now" asks until when, by its place in this very list, and whether that is its menu or the field for another day. */
  const [until, setUntil] = useState<{ index: number; how: AsksUntil; list: string } | null>(null);
  const list = JSON.stringify([draft.askMessageId, rows.map(({ readingId, ask }) => [readingId, ask])]);
  const asksUntil = until?.list === list ? until : null;

  const inWork = (row: RowModel) => draft.reopened.includes(row.index) || holdsWork(draft.rows[String(row.index)]) || asksUntil?.index === row.index;
  // Whoever answers already is not made to wait.
  const reads = planReads && !rows.some(inWork);

  /** What the reply box holds for a question. It is the answer to it, so no button there counts beside it. */
  const lines = useMemo(() => linesFor(rows, draft), [rows, draft]);

  /** What only an earlier message asks for is one line, until it is opened, worked on, or all that is left. */
  const [unfolded, setUnfolded] = useState(false);
  const earlier = rows.filter((row) => row.askedBefore);
  const openEarlier = pending.filter((row) => row.askedBefore);
  const earlierLeft = waits ? stable.current.earlierLeft : openEarlier.length === pending.length;
  const earlierStays = earlierLeft || openEarlier.some((row) => inWork(row) || lines.has(row.index));
  const showsEarlier = unfolded || earlierStays;
  const inView = useMemo(() => (showsEarlier ? pending : pending.filter((row) => !row.askedBefore)), [pending, showsEarlier]);
  const lone = inView.length === 1 ? inView[0] : null;
  /** The only question in view. One press answers it. */
  const alone = stillChooses || (waits && stable.current.alone !== lone?.index) ? null : lone;

  const hasChoices = selections.length > 0 || problems.length > 0;
  const allSafe = !reads && canTakeAllDefaults(inView, draft);
  // Words of the person's own can stand in a row whose field is closed again. They must not be lost at one press.
  const written = inView.some((row) => holdsWork(draft.rows[String(row.index)]));
  // What stands in the composer would go out with any answer, so nothing goes at one press then: Send shows all of it first.
  const composerDirty = hasNote || speaks || fileCount > 0 || lane !== null;
  const safeUnset = useMemo(
    () => (reads ? [] : safeDefaultRows(inView, draft).filter(({ index }) => !(draft.rows[String(index)] ?? EMPTY_ROW).choice && !lines.has(index))),
    [inView, draft, reads, lines]
  );
  const sendsAll = allSafe && !hasChoices && !written && !composerDirty && inView.length > 1;
  const isSendHeld = sendsAll && stillChooses && stable.current.all === 'chooses';
  /** The questions of a list that stand open there, in the words that they show. */
  const placed = (list: RowModel[]) => list.filter((row) => !foldedStill(row) && (waiting.settled.has(row.index) || isPending(row, draft))).map(waiting.shown);
  const defaultsOf = (list: RowModel[]) => sharedDefaults(placed(list), { rows, inView, draft, lines });
  const newest = inOrder(rows.filter((row) => !row.askedBefore));
  const defaults = defaultsOf(newest);
  const defaultsBefore = defaultsOf(showsEarlier ? earlier : []);
  const allShared = [...defaults.shared, ...defaultsBefore.shared];
  if (!waits) {
    const all = sendsAll && !isSendHeld ? 'sends' : safeUnset.length > 1 ? 'chooses' : null;
    const taken = all === 'sends' ? inView : safeUnset;
    stable.current = {
      all, alone: alone?.index ?? null, earlierLeft, chooses: stillChooses || inView.length > 1,
      byLine: (all && allShared.find((one) => taken.every(({ index }) => one.rows.some((row) => row.index === index)))?.key) ?? null,
    };
  }
  /** The default that "Approve all defaults" would take, where it is a single one. Its own button does that then. */
  const byLine = allShared.find(({ key }) => key === stable.current.byLine);
  const all = byLine ? null : stable.current.all;
  const isSentByLine = (one: SharedDefault) => one === byLine && stable.current.all === 'sends';
  useLookAgain(isSendHeld || (stillChooses && lone) ? LOOK_AGAIN_MS : null);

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
    return inView.find((row) => row.index === activeIndex) ?? lone;
  }, [inView, lone, activeIndex]);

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
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });

  const choose = useCallback(
    (row: RowModel, answer: Answer) => {
      const current = (draft.rows[String(row.index)] ?? EMPTY_ROW).choice;
      focusRowFor.current = null;
      setUntil(null);
      if (answer === 'override') setChoice(row.index, answer);
      else setChoice(row.index, answer.choice, answer);
      setActiveIndex(row.index);
      if (answer === 'override' && current !== 'override') focusInputFor.current = row.index;
    },
    [draft.rows, setChoice]
  );

  const chooseShared = (one: SharedDefault) => {
    focusRowFor.current = null;
    setUntil(null);
    for (const row of one.takes) {
      const press = approvesDefault(row)!;
      // A second press on a chosen one lets go of it
      if (one.picked || !chosenPress(row, draft.rows[String(row.index)])) setChoice(row.index, press.choice, press);
    }
  };
  /** Chooses the default that a row shares, if it does, for all that it is for. One that has another answer is not among them, and takes it alone. */
  const choosesShared = useRef<(index: number) => boolean>(() => false);
  useEffect(() => {
    choosesShared.current = (index) => {
      const one = allShared.find((shared) => shared.takes.some((row) => row.index === index));
      if (one) chooseShared(one);
      return one !== undefined;
    };
  });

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
      if (event.shiftKey || !activeRow || folded || reads || lines.has(activeRow.index)) return;
      const [first] = activeRow.presses;
      if (letter === 'd' && first) {
        event.preventDefault();
        if (!choosesShared.current(activeRow.index)) choose(activeRow, first);
      } else if (letter === 'o') {
        event.preventDefault();
        choose(activeRow, 'override');
      } else if (letter === 'h' && choicesFor(activeRow).includes('hold')) {
        event.preventDefault();
        focusRowFor.current = null;
        setActiveIndex(activeRow.index);
        setUntil({ index: activeRow.index, how: 'menu', list });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysEnabled, disabled, busy, inView, activeRow, safeUnset, selectSafe, choose, folded, reads, lines, list]);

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
  /** A chosen answer that asks for a second press, while the list with its strip is folded. Then the row that sends says why. */
  const outOfSight = folded && staleRows.length === 0 ? inView.map((row) => chosenPress(row, draft.rows[String(row.index)])?.once).find(Boolean) : undefined;
  const outcome = outOfSight ? WHY_ONCE_MORE[outOfSight] : outcomeWords(rows, draft, { selections, problems }, staleRows);
  const canSend = !disabled && selections.length > 0 && problems.length === 0 && staleRows.length === 0;
  const chosen = alone && chosenPress(alone, draft.rows[String(alone.index)]);
  /** The strip under the only question has the second press, so the row that sends is not there twice, unless the list is folded. */
  const asksOnce = Boolean(chosen?.once) && staleRows.length === 0;
  const footer = hasChoices && (!asksOnce || folded);

  const sendNow = async (key: string, answers: DecisionSelection[]) => {
    setAtOnce(key);
    setLast(null);
    const stands = await onSendSelections(answers).catch(() => 'Not sent').finally(() => setAtOnce(null));
    setLast({ key, stands: stands ?? 'Sent', turn });
    if (stands) throw new Error(stands);
  };
  /** The button for every default is at work or done, and says so. It takes no press then. */
  const saysOfAll = atOnce === ALL || (stood?.key === ALL && stood.stands === 'Sent');
  const takeDefaults = () => sendNow(ALL, inView.map((row) => selectionFor(row, defaultPress(row)!, draft)));

  const takeShared = (one: SharedDefault) => {
    if (!isSentByLine(one)) return chooseShared(one);
    setUntil(null);
    void sendNow(sharedName(one), one.takes.map((row) => selectionFor(row, approvesDefault(row)!, draft))).catch(() => undefined);
  };

  const [{ reading: asked, sensitive }] = rows;
  const title = multi ? 'Questions' : asked?.kind === 'offer' ? 'Offer' : sensitive || asked?.kind === 'do' ? 'Your step' : 'Question';
  const count = inView.length > 0 ? `${inView.length} open` : rows.some(settledByAgent) ? (multi ? 'All settled' : SETTLED) : multi ? 'All answered' : ANSWERED;
  // In the conversation a single question stands right under the message that asks it, and needs no head.
  const head = !inTalk || multi;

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
      {reading ? <ReadingBadge /> : (multi || (inView.length === 0 && settledByWords(rows[0]))) && (
        <ToneBadge tone={inView.length > 0 ? 'brand' : 'ok'} numeric data-decision-count>
          {count}
        </ToneBadge>
      )}
    </>
  );

  /** The rows of a list, each shared default behind the last question that it is for. */
  const drawnList = (list: RowModel[], { shared, sameAs }: ReturnType<typeof sharedDefaults>) => list.flatMap((row) => {
    const below = shared.find((one) => one.rows.some(({ index }) => index === row.index));
    const words = sameAs.get(row.index);
    return [
      drawn(row, below ? 'below' : words === undefined ? undefined : { sameAs: words }),
      ...shared.filter((one) => one.rows.at(-1)!.index === row.index).map((one) => (
        <DefaultLine
          key={sharedName(one)}
          shared={one}
          atOnce={isSentByLine(one)}
          roomy={phone}
          disabled={disabled || busy || (isSentByLine(one) && (!sendsAll || staleRows.length > 0))}
          going={atOnce === sharedName(one)}
          stands={stood?.key === sharedName(one) ? stood.stands : null}
          reads={reads}
          onTake={() => takeShared(one)}
        />
      )),
    ];
  });

  const drawn = (row: RowModel, defaultIs: DecisionRowProps['defaultIs']) => {
    const entry = draft.rows[String(row.index)] ?? EMPTY_ROW;
    const staleReason = rowDraftStaleReason(row, draft.rows[String(row.index)], draft.reopened.includes(row.index));
    const fresh = !composerDirty && staleReason === null && entry.choice === null && entry.text.trim() === '';
    const mine = (key: string | undefined) => (key?.startsWith(`${row.index}/`) ? key.slice(`${row.index}/`.length) : null);
    const still = foldedStill(row);
    const shown = still ?? waiting.shown(row);
    const settling = waiting.settled.has(row.index);
    // Where neither the head nor the place of the number can say what became of the words, the row does.
    const became = settling && (multi ? !row.numbered : !head) ? (settledByAgent(row) ? SETTLED : ANSWERED) : reading && !head ? READING_WORDS : null;
    return (
      <DecisionRow
        key={`${row.readingId ?? ''}/${row.index}`}
        ref={(el) => {
          if (el) rowRefs.current.set(row.index, el);
          else rowRefs.current.delete(row.index);
        }}
        row={defaultIs === 'below' ? withoutDefault(shown) : shown}
        defaultIs={defaultIs}
        draft={entry}
        pending={settling || (!still && isPending(row, draft))}
        waiting={settling}
        settled={!isPending(row, draft)}
        openAgain={still !== undefined}
        moves={waiting.moves.has(row.index)}
        staleReason={staleReason}
        multi={multi}
        roomy={phone}
        active={activeRow?.index === row.index && inView.length > 1}
        disabled={disabled}
        busy={busy}
        atOnce={fresh && row.index === stable.current.alone}
        going={mine(atOnce ?? undefined)}
        stands={mine(stood?.key) ? stood!.stands : became ?? (entry.choice === null ? standing?.get(row.index) ?? null : null)}
        reads={reads}
        line={lines.get(row.index)}
        rides={asksOnce ? ridesWords({ hasNote, files: fileCount, lane }) : ''}
        second={asksOnce && row === alone ? { canSend, onSend } : undefined}
        asksUntil={asksUntil?.index === row.index ? asksUntil.how : null}
        onAsksUntil={(how) => setUntil((now) => (how === 'shut' ? (now?.how === 'menu' ? null : now) : how && { index: row.index, how, list }))}
        onAnswer={(answer) => {
          if (!(fresh && row === alone && goesAtOnce(answer))) return choose(row, answer);
          setUntil(null);
          // Where it did not go out, the row says so.
          void sendNow(`${row.index}/${answerKey(answer)}`, [selectionFor(row, answer, draft)]).catch(() => undefined);
        }}
        onTakeBack={() => setChoice(row.index, null)}
        onText={(text) => setText(row.index, text)}
        onChanged={(text) => setChanged(row.index, text)}
        onReopen={() => {
          if (still) waiting.open(row.index);
          else reopen(row.index);
          setActiveIndex(row.index);
        }}
        onKeepAnswer={() => closeReopened(row.index)}
        onReviewLatest={() => reviewLatest(row.index)}
        onUndoMove={onUndoMove && shown.moved && (() => {
          const stop = waiting.movesNow(row.index);
          // Its button goes away with the day, and the keyboard would start again at the top of the page
          rowRefs.current.get(row.index)?.focus({ preventScroll: true });
          onUndoMove(row.index, shown.moved!, stop);
        })}
        movingBack={movingBack?.(row.index)}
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
      ref={panelRef}
      data-decision-panel
      data-open-count={inView.length}
      aria-label={title}
      className="flex min-h-0 shrink flex-col"
    >
      <ReadingAloud reading={reading} count={kept ? `${count}. ${keptWords(kept)}` : count} />
      {head && <header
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
        {all === 'sends' ? (
          <div data-approve-defaults className="ml-auto max-w-full shrink-0">
            <GlassActionButton
              size={phone ? 'lg' : touch ? 'md' : 'sm'}
              disabled={!saysOfAll && (disabled || busy || staleRows.length > 0 || !sendsAll)}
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
          all === 'chooses' && (
            <Button
              type="button"
              size="compact"
              variant="tertiary"
              disabled={disabled || busy || safeUnset.length === 0}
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

      {waiting.kept && onUndoMove && (
        <div data-kept-open className="shrink-0 px-1 pb-2">
          <KeptLine
            kept={waiting.kept}
            roomy={phone}
            disabled={disabled || busy || movingBack?.(null) === true}
            onUndo={() => {
              const stop = waiting.movesNow(null);
              rowRefs.current.get(pending[0]?.index ?? -1)?.focus({ preventScroll: true });
              onUndoMove(null, waiting.kept!, stop);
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
            : 'relative -mx-1 min-h-0 max-h-[66dvh] shrink flex-col gap-2 overflow-y-auto px-1 pb-1 scroll-fade [--scroll-fade-size:28px]! [@media(max-height:500px)]:max-h-none [@media(max-height:500px)]:shrink-0 [@media(max-height:500px)]:overflow-visible max-sm:[@media(max-height:680px)]:max-h-none max-sm:[@media(max-height:680px)]:shrink-0 max-sm:[@media(max-height:680px)]:overflow-visible',
          folded ? 'hidden' : 'flex'
        )}
      >
        {drawnList(newest, defaults)}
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
              {showsEarlier && drawnList(earlier, defaultsBefore)}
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
