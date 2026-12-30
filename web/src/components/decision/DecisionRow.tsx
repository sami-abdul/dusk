import { forwardRef, Fragment, useLayoutEffect, useRef, useState } from 'react';
import { CalendarClock, Check, Clock, RotateCcw } from 'lucide-react';
import { LONGEST_BROUGHT } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { READING_WORDS } from '@/components/inbox/ReadingBadge';
import { InlineMarkdown } from '@/components/MarkdownText';
import { ToneBadge } from '@/components/ToneBadge';
import { whenWords } from '@/lib/comms-words';
import { cn } from '@/lib/utils';
import { BroughtBox, CopyButton, MissingBox, OpenChatButton } from './BroughtBox';
import { GrowingInput } from './GrowingInput';
import {
  agentsTime,
  answerKey,
  answerWords,
  choiceLabel,
  choicesFor,
  chosenPress,
  dayWords,
  goesAtOnce,
  pressWords,
  proposalLine,
  rowDue,
  saysMore,
  settledByAgent,
  type Press,
  type Answer,
  type RowDraft,
  type RowModel,
  type RowStaleReason,
  type StoredAnswer,
} from './logic';
import { MovedLine } from './MovedLine';
import { DayField, NotNowMenu, useDayField } from './NotNow';
import { OnceMore, type OnceMoreProps } from './OnceMore';
import { Recommended, RowButton } from './RowButton';

/** How "Not now" asks for its day: in a menu, or in a field for any other day. */
export type AsksUntil = 'menu' | 'day';

/** The words that settled an item, without the marks they were written with, or null when a button did. */
const wordsOf = ({ by, text }: StoredAnswer): string | null => (by === 'words' && plainWords(text).trim()) || null;

export interface DecisionRowProps {
  row: RowModel;
  draft: RowDraft;
  /** False for an item that is answered, or its answer on its way, and not opened again: it shows as one closed line. */
  pending: boolean;
  /** The person's words settled it while somebody is at the panel, so it keeps its size for now. */
  waiting?: boolean;
  /** Nothing is left to do for it. While it is still open, a tick in place of its number says so. */
  settled?: boolean;
  /** Later words of the person opened it again while somebody is at the panel, so it stands folded for now, and says so. */
  openAgain?: boolean;
  /** The person's words gave it another day while somebody is at the panel, so it still shows the one before. */
  moves?: boolean;
  /** Why what is chosen or typed here no longer fits, or null. */
  staleReason?: RowStaleReason;
  /** The card has several items, so each shows its number. */
  multi: boolean;
  /** Buttons at the size of a thumb, for a phone. */
  roomy?: boolean;
  /** The row the keyboard is on. */
  active: boolean;
  disabled: boolean;
  /** An answer is on its way out or just left, so no other one can be given. */
  busy?: boolean;
  /** One press sends an answer: the question is the only one, and nothing is chosen or typed for it yet. */
  atOnce?: boolean;
  /** The answer of this row that a press is sending right now, by its key. */
  going?: string | null;
  /** Where the answer stands: "Sent", "Not sent" or "Waiting" after a press, and what became of the person's own words. */
  stands?: string | null;
  /** What the reply box holds for this question, in a line with its number. It is the answer then, and no button is. */
  line?: string;
  /** Its default stands once above several questions, and not here. */
  isDefaultAbove?: boolean;
  /** The plan still reads what the message asks. The place of the buttons waits for it. */
  reads?: boolean;
  /** What else goes out with an answer, as in "your note, 2 files". */
  rides?: string;
  /** The second press for an answer that asks for one, where the question is the only one. */
  second?: Pick<NonNullable<OnceMoreProps['second']>, 'canSend' | 'onSend'>;
  /** "Not now" asks until when: its menu is open, or the field for another day. */
  asksUntil?: AsksUntil | null;
  /** `shut`: the menu is gone, and the field may have taken its place. */
  onAsksUntil?: (how: AsksUntil | 'shut' | null) => void;
  onAnswer: (answer: Answer) => void;
  /** Lets go of a chosen "Not now". */
  onTakeBack?: () => void;
  onText: (text: string) => void;
  onChanged: (text: string | undefined) => void;
  onReopen: () => void;
  onKeepAnswer: () => void;
  onReviewLatest: () => void;
  /** Gives it its old day back. */
  onUndoMove?: () => void;
  /** Its old day is on the way back. */
  movingBack?: boolean;
  onActivate: () => void;
  onOpenComms?: (id: string) => void;
  registerInput: (el: HTMLTextAreaElement | null) => void;
}

/** How the label of a time starts that is not over yet. */
const DUE = 'Due ';
/** Tells the "Done" of a question from the one that closes the whole card. */
const DONE_TELLS = 'Tells the agent this is done.';
const isDone = ({ choice, label }: Press) => choice === 'done' || (choice === 'offered' && label === 'Done');
/** What stands beside the buttons of an item that words settled, where nothing else can say it: the person's, or the agent's. */
export const ANSWERED = 'Answered';
export const SETTLED = 'Settled';
/** States that are good, and that the panel says aloud itself. */
const isOver = (stands: string) => stands === ANSWERED || stands === SETTLED;

const STALE: Partial<Record<NonNullable<RowStaleReason>, string>> = {
  default_changed: "The agent's default changed. Review it before sending.",
  ask_changed: 'This question changed since you wrote your answer. Review it before sending.',
  answers_changed: 'The answers to this changed since you chose one. Review it before sending.',
};

/**
 * One item the agent asked about, so that it can be answered without any other message: what is asked and by when,
 * what it is about, what it points at word for word, what happens without an answer, and one button for each answer.
 * An answered item folds to one line with a tick, and a click opens it again.
 */
export const DecisionRow = forwardRef<HTMLDivElement, DecisionRowProps>(function DecisionRow(
  {
    row, draft, pending, waiting = false, settled = false, openAgain = false, moves = false, staleReason = null, multi, roomy = false, active, disabled, busy = false, atOnce = false,
    going = null, stands = null, line, isDefaultAbove = false, reads = false, rides = '', second, asksUntil = null, onAsksUntil,
    onAnswer, onTakeBack, onText, onChanged, onReopen, onKeepAnswer, onReviewLatest, onUndoMove, movingBack = false, onActivate, onOpenComms, registerInput,
  },
  ref
) {
  const hasChange = draft.changed !== undefined;
  /** The text for somebody is open, to be changed before it is sent. One that the person changed is so from the start, unless they put the question off. */
  const [opened, setOpened] = useState(hasChange && !row.moved && !row.heldAt);
  /** They opened it with a press, so the caret goes into it. */
  const byHand = useRef(false);
  const { field: dayField, wants: wantsDay, onButtonFocus } = useDayField();
  /** The button that takes the focus back once what it opened is closed again. */
  const back = useRef<string | null>(null);
  const takesFocus = (name: string) => (el: HTMLButtonElement | null) => {
    if (!el || back.current !== name) return;
    back.current = null;
    el.focus();
  };
  const sent = row.presses.find((press) => press.sent);
  /** Another answer or "Not now" is picked, or on its way, here or by a key. It takes the place of the open text, which stays as it was changed. */
  const isElse = going !== null ? !sent || going !== answerKey(sent) : draft.choice !== null && !chosenPress(row, draft)?.sent;
  useLayoutEffect(() => {
    if (hasChange) setOpened((now) => now || !(row.moved || row.heldAt));
    // Only a change that comes back opens it, such as one that did not go out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasChange]);
  useLayoutEffect(() => {
    if (pending && !isElse) return;
    byHand.current = false;
    setOpened(false);
  }, [pending, isElse]);
  const { reading } = row;
  const number = multi && row.numbered ? row.number : null;
  const said = row.answered && wordsOf(row.answered);
  const byAgent = settledByAgent(row);

  if (!pending && row.answered) {
    const { onItsWay } = row.answered;
    const words = answerWords(row.answered, reading);
    return (
      <div ref={ref} data-decision-row data-index={row.index} data-state={openAgain ? 'open-again' : onItsWay ? 'on-its-way' : 'answered'} className="group/answered">
        <button
          type="button"
          onClick={onReopen}
          disabled={disabled || Boolean(onItsWay)}
          aria-label={openAgain ? `${number ? `Question ${number}` : 'The question'} is open again. Answer it`
            : `${number ? `Question ${number}` : 'Question'} ${byAgent ? 'settled' : 'answered'}. ${words.replace(/\.$/, '')}. ${onItsWay ? 'On its way' : byAgent ? 'Answer it' : 'Change the answer'}`}
          className={cn(
            'flex w-full gap-2 rounded-lg px-2.5 text-left transition-colors hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none',
            // The tick, the number and "Change" stay on the first line when the person's words stand below it
            said ? 'items-start' : 'items-center',
            roomy ? 'min-h-11 py-2.5' : 'py-1.5'
          )}
        >
          {onItsWay ? (
            <Clock size={14} className="mx-px shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
          ) : (
            <span
              className={cn(
                'flex h-4 w-4 shrink-0 items-center justify-center rounded-full',
                openAgain ? 'border border-[var(--hairline-strong)]' : 'bg-[var(--ok-soft)] text-[var(--ok-ink)]',
                said && 'mt-px'
              )}
            >
              {!openAgain && <Check size={10} strokeWidth={3.2} aria-hidden />}
            </span>
          )}
          {number && (
            <span className="shrink-0 font-mono text-[11px] leading-[18px] tabular-nums text-[var(--ink-tertiary)]">{number}</span>
          )}
          <span className="min-w-0 flex-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
            <span className="block truncate">
              <InlineMarkdown plainLinks text={row.ask} />
            </span>
            {said && (
              <span data-answer-words className="line-clamp-2 text-[12px] leading-[17px] text-[var(--ink-tertiary)] [overflow-wrap:anywhere]">
                {byAgent && 'The agent wrote '}“{said}”
              </span>
            )}
          </span>
          {!said && <span className="max-w-[46%] shrink-0 truncate text-[12px] leading-[18px] text-[var(--ink-tertiary)]">{words}</span>}
          <span
            className={cn(
              'shrink-0 leading-[18px]',
              onItsWay ? 'text-[var(--ink-tertiary)]' : 'text-[var(--brand-ink)]',
              roomy ? 'text-[12px]' : 'text-[11px]',
              // A finger cannot hover, so on a phone the word is always there
              !roomy && !onItsWay && !openAgain && 'opacity-0 transition-opacity group-hover/answered:opacity-100 group-focus-within/answered:opacity-100'
            )}
          >
            {onItsWay ? 'On its way' : openAgain ? 'Open again' : byAgent ? 'Answer' : 'Change'}
          </span>
        </button>
      </div>
    );
  }

  const now = Date.now();
  // The line of a moved item says its day already, until that day is near
  const when = rowDue(row, now);
  const due = when && row.moved && when.tone === 'later' ? null : when;
  const theirs = due && agentsTime(row);
  /** When the person said something to it that leaves it open, unless they gave it a day, which stands there then. What they asked for because it was not there counts too. */
  const wrote = row.answered === null && !row.moved && (row.heldAt ?? (reading?.missing ? row.revision : null));
  const proposal = proposalLine(row);
  const chosen = chosenPress(row, draft);
  const mayWait = choicesFor(row).includes('hold');
  /** No press answers it now. */
  const shut = disabled || busy || line !== undefined;
  const answers = row.presses.filter(({ offered }) => offered !== 'missing');
  const asksForMissing = row.presses.find(({ offered }) => offered === 'missing');
  const overrideLabel = choiceLabel('override', row);
  // With one question on a card the reply box right below it is the answer, so a bare "Answer" button is redundant.
  const showOverride = multi || overrideLabel !== 'Answer' || draft.choice === 'override';
  const message = sent && reading?.brings.find(({ what }) => what === 'message');
  const editing = Boolean(message) && !reads && opened && asksUntil === null;
  const text = draft.changed ?? message?.text ?? '';

  const small = cn('[overflow-wrap:anywhere]', roomy ? 'text-[13.5px] leading-[19px]' : 'text-[12.5px] leading-[18px]');
  const note = cn('text-[var(--ink-tertiary)] [overflow-wrap:anywhere]', roomy ? 'text-[12.5px] leading-[18px]' : 'text-[12px] leading-[17px]');
  const under = cn('min-w-0', number && (roomy ? 'col-span-2' : 'col-start-2'));

  const button = (answer: Press | 'override', label: string, quiet = false) => {
    const key = answerKey(answer);
    const picked = answer === 'override' ? draft.choice === answer : answer === chosen;
    const sendsNow = atOnce && goesAtOnce(answer);
    const isSent = editing && answer === sent;
    const best = answer !== 'override' && Boolean(answer.recommended);
    return (
      <RowButton
        key={key}
        roomy={roomy}
        wraps={answer !== 'override'}
        // Where several are chosen and then sent, the strongest look means that it is chosen.
        variant={picked || (isSent && atOnce) || (best && atOnce && !draft.choice) ? 'primary' : quiet ? 'ghost' : best ? 'secondary' : 'tertiary'}
        data-choice-button={key}
        aria-pressed={sendsNow ? undefined : picked}
        title={answer !== 'override' && isDone(answer) ? DONE_TELLS : undefined}
        loading={going === key}
        disabled={shut || (isSent && text.trim() === '')}
        onClick={() => onAnswer(answer)}
        ref={takesFocus(key)}
      >
        {label}
        {best && <Recommended />}
      </RowButton>
    );
  };
  const standing = stands && (
    <span
      // The panel says these aloud
      role={isOver(stands) || stands === READING_WORDS ? undefined : 'status'}
      data-answer-stands
      className={cn('px-1.5 font-medium', note, stands === 'Sent' || isOver(stands) ? 'text-[var(--ok-ink)]' : stands !== 'Waiting' && stands !== READING_WORDS && 'text-[var(--u-urgent-ink)]')}
    >
      {stands}
    </span>
  );
  const gap = roomy ? 'gap-2' : 'gap-1.5';

  return (
    <div
      ref={ref}
      tabIndex={-1}
      data-decision-row
      data-index={row.index}
      data-state="pending"
      data-settled={(waiting && settled) || undefined}
      data-choice={draft.choice ?? 'none'}
      data-active={active ? 'true' : undefined}
      onPointerDown={onActivate}
      onFocusCapture={onActivate}
      className={cn(
        '@container rounded-xl border px-3 pt-2.5 pb-3 outline-none transition-[border-color,background-color,box-shadow] duration-150',
        draft.choice || editing
          ? 'border-[var(--hairline-strong)] bg-[var(--surface-raised)]'
          : 'border-[var(--hairline)] bg-[var(--surface)]',
        active && 'shadow-[0_0_0_2px_var(--brand-soft)] border-[var(--brand)]/45'
      )}
    >
      <div className={cn('grid gap-x-2.5', number ? 'grid-cols-[auto_minmax(0,1fr)]' : 'grid-cols-[minmax(0,1fr)]')}>
        {number && (
          <span
            aria-hidden
            className={cn(
              'flex h-5 min-w-5 items-center justify-center rounded-md px-1 font-mono text-[11px] tabular-nums',
              waiting && settled ? 'bg-[var(--ok-soft)] text-[var(--ok-ink)]' : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
            )}
          >
            {waiting && settled ? <Check size={11} strokeWidth={3} /> : moves ? <CalendarClock size={12} /> : number}
          </span>
        )}
        <div className="min-w-0">
          <div className="flex flex-col gap-1 @lg:flex-row @lg:items-start @lg:justify-between @lg:gap-3">
            <p
              data-decision-ask
              className={cn('min-w-0 text-[var(--ink)] [overflow-wrap:anywhere]', roomy ? 'text-[15px] leading-[21px]' : 'text-[13.5px] leading-[20px]')}
              style={{ fontVariationSettings: '"wght" 580' }}
            >
              {number && <span className="sr-only">Question {number}: </span>}
              {reading ? row.ask : <InlineMarkdown text={row.ask} />}
            </p>
            {due && (
              <p className={cn('flex shrink-0 flex-wrap items-center gap-x-2', note)}>
                <ToneBadge
                  tone={due.tone === 'overdue' ? 'urgent' : due.tone === 'soon' ? 'high' : 'neutral'}
                  numeric
                  icon={<Clock size={12} aria-hidden />}
                  data-decision-deadline
                >
                  {/* The clock says "due" to whoever sees it */}
                  {due.label.startsWith(DUE) && <span className="sr-only">{DUE}</span>}
                  {due.label.replace(DUE, '')}
                </ToneBadge>
                {theirs && <span data-agents-time>{theirs}</span>}
              </p>
            )}
          </div>
          {(reading ? reading.about : row.context) && (
            <p data-decision-about className={cn('mt-0.5 whitespace-pre-line text-[var(--ink-secondary)]', small)}>
              {reading ? reading.about : <InlineMarkdown text={row.context!} />}
            </p>
          )}
          {row.beside && <p data-decision-beside className={cn('mt-1 whitespace-pre-line', note)}><InlineMarkdown text={row.beside} /></p>}
          {reading?.wrote && (
            <p data-agent-wrote className={cn('mt-1 whitespace-pre-line text-[var(--ink-secondary)]', small)}>
              <span className="text-[var(--ink-tertiary)]">The agent wrote:</span>{' '}
              “{reading.wrote.split('\n').map((line, at) => <Fragment key={at}>{at > 0 && '\n'}<InlineMarkdown text={line} /></Fragment>)}”
            </p>
          )}
          {row.askedBefore?.at && <p className={cn('mt-1', note)}>Asked {whenWords(row.askedBefore.at, now)}.</p>}
          {row.moved && onUndoMove && (
            <div data-decision-moved className="mt-1">
              <MovedLine says={`Moved to ${dayWords(row.moved)}`} quote={row.moved.quote} undo={`Undo the move of ${number ? `question ${number}` : 'this question'}`}
                roomy={roomy} disabled={disabled || busy || movingBack} onUndo={onUndoMove} />
            </div>
          )}
          {wrote && (
            <p data-decision-put-off className={cn('mt-1', note, 'text-[var(--ink-secondary)]')}>
              {!row.heldAt ? 'You wrote to the agent about this' : row.sensitive && !reading ? 'You told the agent to wait' : 'You said “Not now”'} {whenWords(wrote, now)}.
            </p>
          )}
        </div>

        <div className={under}>
          {reading?.brings.map((thing, place) => {
            if (editing && thing === message) return null;
            // A change that was put away with the question is still what "Done" tells
            const shown = thing === message && draft.changed?.trim() ? { ...thing, text: draft.changed, writtenAt: null } : thing;
            return <BroughtBox key={place} thing={shown} roomy={roomy} onOpenComms={onOpenComms} />;
          })}
          {editing && message && (
            <>
              <GrowingInput
                data-changed-text
                value={text}
                max={360}
                maxLength={LONGEST_BROUGHT + 2000}
                autoFocus={byHand.current}
                disabled={disabled || busy}
                aria-label={message.to ? `The text for ${message.to}` : 'The text to send'}
                className="px-3 py-2 text-[13.5px] leading-[21px]"
                onChange={(words) => onChanged(words === message.text ? undefined : words)}
              />
              <div className={cn('mt-2 flex flex-wrap', gap)}>
                <CopyButton text={text} roomy={roomy} />
                {message.commsId && onOpenComms && <OpenChatButton to={message.to} roomy={roomy} onOpen={() => onOpenComms(message.commsId!)} />}
              </div>
            </>
          )}
          {reading?.missing && (
            <MissingBox missing={reading.missing} hasNotes={reading.brings.some(({ isNotes }) => isNotes)} roomy={roomy}>
              {asksForMissing && !reads && button(asksForMissing, asksForMissing.label)}
            </MissingBox>
          )}
          {(editing || !isDefaultAbove) && <p data-decision-default data-proposal={row.proposal} className={cn(reading || row.context ? 'mt-2' : 'mt-1', 'text-[var(--ink-secondary)]', small)}>
            {editing ? (
              `Sent it? The agent then reads this text${draft.changed === undefined ? '' : ', with your change'}.`
            ) : (
              <>
                <span className="text-[var(--ink-tertiary)]">{proposal.lead}</span>
                {proposal.text && <> <InlineMarkdown text={proposal.text} /></>}
              </>
            )}
          </p>}

          {reads ? (
            <p data-reading-wait role="status" className={cn('mt-2.5 flex items-center', note, roomy ? 'h-11' : 'h-7 pointer-coarse:h-11')}>
              Reading what it asks. The answers come in a moment.
            </p>
          ) : editing && sent ? (
            <div className={cn('mt-2.5 flex flex-wrap items-center', gap)}>
              {button(sent, sent.label)}
              <RowButton
                roomy={roomy}
                variant="ghost"
                data-take-back
                disabled={disabled || busy}
                onClick={() => {
                  back.current = 'change';
                  byHand.current = false;
                  setOpened(false);
                  onChanged(undefined);
                }}
              >
                {draft.changed === undefined ? 'Back' : 'Take back my change'}
              </RowButton>
              {standing}
            </div>
          ) : (
            <div className={cn('mt-2.5 flex flex-wrap items-center', gap)}>
              {answers.map((press) => (press === sent && message ? (
                <Fragment key={answerKey(press)}>
                  {button(press, press.label)}
                  <RowButton roomy={roomy} variant="tertiary" data-change-text disabled={disabled || busy} onClick={() => { byHand.current = true; setOpened(true); }} ref={takesFocus('change')}>
                    Change the text
                  </RowButton>
                </Fragment>
              ) : button(press, press.label)))}
              {(showOverride || mayWait || (row.answered && staleReason === null && !waiting)) && (
                <span className={cn('inline-flex max-w-full flex-wrap items-center gap-0.5', roomy && answers.length > 0 && '-ml-1.5')}>
                  {showOverride && button('override', overrideLabel, answers.length > 0)}
                  {mayWait && (
                    <NotNowMenu
                      until={draft.choice === 'hold' ? draft.until ?? null : undefined}
                      open={asksUntil === 'menu'}
                      onOpenChange={(open) => onAsksUntil?.(open ? 'menu' : 'shut')}
                      buttonRef={takesFocus('hold')}
                      roomy={roomy}
                      loading={going === 'hold'}
                      disabled={shut}
                      onPick={(until) => onAnswer({ choice: 'hold', until })}
                      onOtherDay={() => {
                        wantsDay();
                        onAsksUntil?.('day');
                      }}
                      onTakeBack={() => onTakeBack?.()}
                      onFocus={onButtonFocus}
                    />
                  )}
                  {row.answered && staleReason === null && !waiting && (
                    <RowButton roomy={roomy} variant="ghost" leadingIcon={RotateCcw} disabled={disabled} onClick={onKeepAnswer}>
                      {byAgent ? 'Leave it settled' : 'Keep my answer'}
                    </RowButton>
                  )}
                </span>
              )}
              {standing}
              {sent && message && <span className={cn('px-1.5', note)}>“{sent.label}” tells the agent which text went out.</span>}
            </div>
          )}
          {!reads && !editing && (
            <>
              {mayWait && asksUntil === 'day' && (
                <DayField
                  roomy={roomy}
                  disabled={shut}
                  day={draft.until}
                  inputRef={dayField}
                  onPick={(until) => {
                    back.current = 'hold';
                    onAnswer({ choice: 'hold', until });
                  }}
                  onBack={() => {
                    back.current = 'hold';
                    onAsksUntil?.(null);
                  }}
                />
              )}
              {answers.filter(saysMore).map((press) => (
                <p key={answerKey(press)} data-answer-says className={cn('mt-1.5', note)}>“{press.label}” tells the agent: “{press.says}”</p>
              ))}
            </>
          )}

          {line !== undefined && (
            <p data-in-message className={cn('mt-1.5 line-clamp-2 text-[var(--ink)] [overflow-wrap:anywhere]', small)}>
              <span className="text-[var(--ink-tertiary)]">In your message:</span> “{line}”
            </p>
          )}

          {chosen?.once && staleReason === null && (
            <OnceMore
              once={chosen.once}
              quote={reading?.quote}
              says={pressWords(row, chosen, draft.changed)}
              rides={rides}
              roomy={roomy}
              second={second && { ...second, onBack: () => {
                back.current = answerKey(chosen);
                onAnswer(chosen);
              } }}
            />
          )}
          {draft.choice === 'override' && !reads && (
            <GrowingInput
              data-decision-override
              value={draft.text}
              onChange={onText}
              disabled={disabled}
              inputRef={registerInput}
              aria-label={number ? `Your answer to question ${number}` : 'Your answer'}
              placeholder={choiceLabel('override', row) === 'Answer' ? 'Write your answer' : 'What should the agent do instead?'}
            />
          )}
          {said && staleReason === null && !waiting && (
            <p data-settled-by-words className={cn('mt-2 line-clamp-2', note, 'text-[var(--ink-secondary)]')}>
              {byAgent ? <>The agent wrote “{said}” later, so nothing waits here. You can still answer it.</> : <>You settled this with “{said}”. What you send here takes its place.</>}
            </p>
          )}
          {staleReason !== null && (
            <div
              role="alert"
              data-decision-row-conflict
              data-conflict-reason={staleReason}
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-[var(--u-high-soft)] px-3 py-1.5 text-[12px] leading-[17px] text-[var(--u-high-ink)]"
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {STALE[staleReason] ?? (row.answered ? (
                  <>
                    Answered meanwhile: <strong>{answerWords(row.answered, reading)}</strong>. Review it before sending.
                  </>
                ) : (
                  'This question changed meanwhile. Review it before sending.'
                ))}
              </span>
              <RowButton roomy={roomy} variant="secondary" data-review-latest-decision disabled={disabled} onClick={onReviewLatest}>
                Review latest
              </RowButton>
            </div>
          )}
          {!reading && row.sensitive && choicesFor(row).includes('approve') && (
            <p className={cn('mt-1.5', note)}>
              “{choiceLabel('approve', row)}” only says that the plan is fine. The question stays open until you did your step.
            </p>
          )}
        </div>
      </div>
    </div>
  );
});
