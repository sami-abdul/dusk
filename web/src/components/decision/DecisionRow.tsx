import { forwardRef, useRef } from 'react';
import { CalendarClock, Check, Clock, RotateCcw } from 'lucide-react';
import { plainWords } from '@dusk/shared/markdown';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { InlineMarkdown } from '@/components/MarkdownText';
import { Button } from '@/components/ui/button';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { useFinger } from '@/hooks/useMediaQuery';
import type { DecisionChoice } from '@/lib/api';
import { whenWords } from '@/lib/comms-words';
import { fieldTouchClass } from '@/lib/type-scale';
import { cn } from '@/lib/utils';
import {
  answerWords,
  choiceLabel,
  choicesFor,
  dayWords,
  proposalLine,
  rowDue,
  type RowDraft,
  type RowModel,
  type RowStaleReason,
  type StoredAnswer,
} from './logic';
import { MovedLine } from './MovedLine';

/** The person's own words that settled an item, without the marks they wrote them with, or null when a button did. */
const wordsOf = ({ by, text }: StoredAnswer): string | null => (by === 'words' && plainWords(text).trim()) || null;

/** A text field that is as tall as what was typed into it, up to a cap. */
function GrowingInput({
  value,
  onChange,
  label,
  placeholder,
  disabled,
  inputRef,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  disabled: boolean;
  inputRef: (el: HTMLTextAreaElement | null) => void;
}) {
  const local = useRef<HTMLTextAreaElement | null>(null);
  useAutoHeight(local, value, 168);

  return (
    <textarea
      ref={(el) => {
        local.current = el;
        inputRef(el);
      }}
      data-decision-override
      rows={1}
      value={value}
      disabled={disabled}
      aria-label={label}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        // Escape hands the keyboard back to the row, so the letter keys work again.
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.currentTarget.blur();
        }
      }}
      className={cn(
        'mt-2 block w-full resize-none rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-[13px] leading-[19px] text-[var(--ink)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:shadow-[0_0_0_3px_var(--brand-soft)] disabled:opacity-60',
        // An iPhone zooms the page for a field under 16px
        fieldTouchClass
      )}
    />
  );
}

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
  /** True when another tab updated this row's answer or the agent's proposed default changed after staging. */
  stale?: boolean;
  /** Why this row is stale (`'revision'` vs `'default_changed'`). */
  staleReason?: RowStaleReason;
  /** The card has several items, so each shows its number. */
  multi: boolean;
  /** Buttons at the size of a thumb, for a phone. */
  roomy?: boolean;
  /** The row the keyboard is on. */
  active: boolean;
  disabled: boolean;
  /**
   * Sends the default, for the only question that is still open. "Approve default" then does it at one press, until
   * something is chosen or typed for the question. Elsewhere it makes a choice, as every other button does. Null while
   * it has to stay as large as that button, below a hand, and only makes a choice by now.
   */
  onTake?: (() => Promise<void>) | null;
  /** The default is on its way out from that button right now. */
  taking?: boolean;
  /** What that button says when it was not sent. */
  notSent?: string;
  /** When it changes, that button starts over. */
  resetKey?: string;
  onChoice: (choice: DecisionChoice) => void;
  onText: (text: string) => void;
  onReopen: () => void;
  onKeepAnswer: () => void;
  onReviewLatest?: () => void;
  /** Gives it its old day back. */
  onUndoMove?: () => void;
  /** Its old day is on the way back. */
  movingBack?: boolean;
  onActivate: () => void;
  registerInput: (el: HTMLTextAreaElement | null) => void;
}

/** The place of an "Approve default" that sends. Both of its forms fit in it, so nothing beside it moves when they change. */
const TAKE_PLACE = { sm: 'h-8 min-w-38', md: 'h-10 min-w-44', lg: 'h-12 min-w-50' };

/**
 * One item the agent asked about: the ask in its own words, what the agent does if the operator
 * says nothing, and the choices the server accepts for it. An answered item folds to one line
 * with a tick, and a click opens it again.
 */
export const DecisionRow = forwardRef<HTMLDivElement, DecisionRowProps>(function DecisionRow(
  { row, draft, pending, waiting = false, settled = false, openAgain = false, moves = false, stale = false, staleReason = null, multi, roomy = false, active, disabled, onTake, taking = false, notSent = 'Not sent', resetKey, onChoice, onText, onReopen, onKeepAnswer, onReviewLatest, onUndoMove, movingBack = false, onActivate, registerInput },
  ref
) {
  const touch = useFinger();
  const words = row.answered && wordsOf(row.answered);
  if (!pending && row.answered) {
    const { onItsWay } = row.answered;
    return (
      <div ref={ref} data-decision-row data-index={row.index} data-state={openAgain ? 'open-again' : onItsWay ? 'on-its-way' : 'answered'} className="group/answered">
        <button
          type="button"
          onClick={onReopen}
          disabled={disabled || Boolean(onItsWay)}
          aria-label={openAgain ? `${multi ? `Question ${row.number}` : 'The question'} is open again. Answer it`
            : `${multi ? `Question ${row.number}` : 'Question'} answered. ${answerWords(row.answered)}. ${onItsWay ? 'On its way' : 'Change the answer'}`}
          className={cn(
            'flex w-full gap-2 rounded-lg px-2.5 text-left transition-colors hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none',
            // The tick, the number and "Change" stay on the first line when the person's words stand below it
            words ? 'items-start' : 'items-center',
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
                words && 'mt-px'
              )}
            >
              {!openAgain && <Check size={10} strokeWidth={3.2} aria-hidden />}
            </span>
          )}
          {multi && (
            <span className="shrink-0 font-mono text-[11px] leading-[18px] tabular-nums text-[var(--ink-tertiary)]">{row.number}</span>
          )}
          <span className="min-w-0 flex-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
            <span className="block truncate">
              <InlineMarkdown plainLinks text={row.ask} />
            </span>
            {words && (
              <span data-answer-words className="line-clamp-2 text-[12px] leading-[17px] text-[var(--ink-tertiary)] [overflow-wrap:anywhere]">
                “{words}”
              </span>
            )}
          </span>
          {!words && (
            <span className="max-w-[46%] shrink-0 truncate text-[12px] leading-[18px] text-[var(--ink-tertiary)]">
              {answerWords(row.answered)}
            </span>
          )}
          <span
            className={cn(
              'shrink-0 leading-[18px]',
              onItsWay ? 'text-[var(--ink-tertiary)]' : 'text-[var(--brand-ink)]',
              roomy ? 'text-[12px]' : 'text-[11px]',
              // A finger cannot hover, so on a phone the word is always there
              !roomy && !onItsWay && !openAgain && 'opacity-0 transition-opacity group-hover/answered:opacity-100 group-focus-within/answered:opacity-100'
            )}
          >
            {onItsWay ? 'On its way' : openAgain ? 'Open again' : 'Change'}
          </span>
        </button>
      </div>
    );
  }

  const choices = choicesFor(row);
  const proposal = proposalLine(row);
  const due = rowDue(row);
  // The line of a moved item says its day already, until that day is near
  const showsDue = due && !(row.moved && due.tone === 'later');
  const takeSize = roomy ? 'lg' : touch ? 'md' : 'sm';
  const takeNow = !stale && draft.choice === null && draft.text.trim() === '' ? onTake : undefined;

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
        '@container rounded-xl border px-3 py-2.5 outline-none transition-[border-color,background-color,box-shadow] duration-150',
        draft.choice
          ? 'border-[var(--hairline-strong)] bg-[var(--surface-raised)]'
          : 'border-[var(--hairline)] bg-[var(--surface)]',
        active && 'shadow-[0_0_0_2px_var(--brand-soft)] border-[var(--brand)]/45'
      )}
    >
      <div className="flex gap-2.5">
        {multi && (
          <span
            aria-hidden
            className={cn(
              'mt-px flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md px-1 font-mono text-[11px] tabular-nums',
              waiting && settled ? 'bg-[var(--ok-soft)] text-[var(--ok-ink)]' : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
            )}
          >
            {waiting && settled ? <Check size={11} strokeWidth={3} /> : moves ? <CalendarClock size={12} /> : row.number}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-col gap-2 @2xl:flex-row @2xl:items-start @2xl:gap-4">
          <div className="min-w-0 flex-1">
          <p
            data-decision-ask
            className="text-[13.5px] leading-[20px] text-[var(--ink)] [overflow-wrap:anywhere]"
            style={{ fontVariationSettings: '"wght" 560' }}
          >
            {multi && <span className="sr-only">Question {row.number}: </span>}
            <InlineMarkdown text={row.ask} />
          </p>
          <p
            data-decision-default
            data-proposal={row.proposal}
            className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)] [overflow-wrap:anywhere]"
          >
            {/* The gap belongs to the words, so a time that goes on the next line starts at its edge */}
            <span className={showsDue ? 'mr-1' : undefined}>
              <span className="text-[var(--ink-tertiary)]">{proposal.lead}</span>
              {proposal.text && (
                <>
                  {' '}
                  <InlineMarkdown text={proposal.text} />
                </>
              )}
            </span>
            {showsDue && (
              <>
                {' '}
                <span
                  data-decision-deadline
                  className="inline-flex items-center gap-1 align-baseline text-[11.5px] leading-[16px] whitespace-nowrap text-[var(--ink-tertiary)]"
                >
                  <Clock size={11} className="inline" aria-hidden />
                  {due.label}
                </span>
              </>
            )}
          </p>
          {row.answered === null && row.heldAt && (
            <p data-decision-put-off className="mt-1 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
              {row.sensitive ? 'You told the agent to wait' : 'You said “Not now”'} {whenWords(row.heldAt, Date.now())}.
            </p>
          )}
          {[row.context, row.beside].map((words, i) => words && (
            <p key={i} data-decision-context className="mt-1 whitespace-pre-line text-[12px] leading-[17px] text-[var(--ink-tertiary)] [overflow-wrap:anywhere]">
              <InlineMarkdown text={words} />
            </p>
          ))}
          {row.moved && onUndoMove && (
            <div data-decision-moved className="mt-1">
              <MovedLine says={`Moved to ${dayWords(row.moved)}`} quote={row.moved.quote} undo={`Undo the move of ${multi ? `question ${row.number}` : 'this question'}`}
                roomy={roomy} disabled={disabled || movingBack || taking} onUndo={onUndoMove} />
            </div>
          )}

          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 @2xl:max-w-[52%] @2xl:justify-end">
            {choices.map((choice) => {
              const selected = draft.choice === choice;
              const inPlace = choice === 'default' && onTake !== undefined;
              const button = inPlace && takeNow ? (
                <GlassActionButton
                  key={choice}
                  size={takeSize}
                  data-choice-button={choice}
                  disabled={disabled && !taking}
                  resetKey={resetKey}
                  pendingLabel="Sending"
                  successLabel="Sent"
                  errorLabel={notSent}
                  onAction={takeNow}
                >
                  {choiceLabel(choice, row)}
                </GlassActionButton>
              ) : (
                <Button
                  key={choice}
                  type="button"
                  size={roomy ? 'default' : 'compact'}
                  // Narrow enough that the three of a default stand in one line on most phones
                  className={cn(roomy && 'h-11 px-3', inPlace && 'w-full')}
                  variant={selected ? 'primary' : 'tertiary'}
                  aria-pressed={selected}
                  data-choice-button={choice}
                  title={
                    choice === 'done'
                      ? 'Tells the agent this is done.'
                      : choice === 'hold'
                        ? 'Tells the agent to wait. The card stays open.'
                        : undefined
                  }
                  disabled={disabled || taking}
                  onClick={() => onChoice(choice)}
                >
                  {choiceLabel(choice, row)}
                </Button>
              );
              return inPlace ? <span key={choice} className={cn('inline-flex items-center', TAKE_PLACE[takeSize])}>{button}</span> : button;
            })}
            {row.answered && !stale && !waiting && (
              <Button type="button" size={roomy ? 'default' : 'compact'} className={roomy ? 'h-11' : undefined} variant="ghost" leadingIcon={RotateCcw} disabled={disabled} onClick={onKeepAnswer}>
                Keep my answer
              </Button>
            )}
          </div>
          </div>

          {draft.choice === 'override' && (
            <GrowingInput
              value={draft.text}
              onChange={onText}
              disabled={disabled}
              inputRef={registerInput}
              label={multi ? `Your answer to question ${row.number}` : 'Your answer'}
              placeholder={choiceLabel('override', row) === 'Answer' ? 'Write your answer' : 'What should the agent do instead?'}
            />
          )}
          {words && !stale && !waiting && (
            <p data-settled-by-words className="mt-2 line-clamp-2 text-[12px] leading-[17px] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
              You settled this with “{words}”. What you send here takes its place.
            </p>
          )}
          {stale && (
            <div
              role="alert"
              data-decision-row-conflict
              data-conflict-reason={staleReason ?? undefined}
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--u-high-edge)] bg-[var(--u-high-wash)] px-2.5 py-1.5 text-[12px] leading-[17px] text-[var(--u-high-ink)]"
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {staleReason === 'default_changed' ? (
                  "The agent's default changed. Review it before sending."
                ) : staleReason === 'ask_changed' ? (
                  'This question changed since you wrote your answer. Review it before sending.'
                ) : row.answered ? (
                  <>
                    Answered meanwhile: <strong>{answerWords(row.answered)}</strong>. Review it before sending.
                  </>
                ) : (
                  'This question changed meanwhile. Review it before sending.'
                )}
              </span>
              <Button
                type="button"
                size={roomy ? 'default' : 'compact'}
                className={roomy ? 'h-11' : undefined}
                variant="secondary"
                data-review-latest-decision
                disabled={disabled}
                onClick={onReviewLatest ?? onKeepAnswer}
              >
                Review latest
              </Button>
            </div>
          )}
          {row.sensitive && choices.includes('approve') && (
            <p className="mt-1.5 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
              “{choiceLabel('approve', row)}” only says that the plan is fine. The question stays open until you did your step.
            </p>
          )}
        </div>
      </div>
    </div>
  );
});
