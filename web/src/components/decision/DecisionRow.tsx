import { forwardRef, Fragment, useEffect, useId, useRef, useState } from 'react';
import { Check, Clock, RotateCcw } from 'lucide-react';
import { LONGEST_BROUGHT } from '@dusk/shared';
import { InlineMarkdown } from '@/components/MarkdownText';
import { ToneBadge } from '@/components/ToneBadge';
import { Tooltip } from '@/components/ui/tooltip';
import { useFinger } from '@/hooks/useMediaQuery';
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
  goesAtOnce,
  NOT_NOW_DOES,
  pressWords,
  proposalLine,
  rowDue,
  saysMore,
  type Answer,
  type RowDraft,
  type RowModel,
  type RowStaleReason,
} from './logic';
import { OnceMore, type OnceMoreProps } from './OnceMore';
import { RowButton } from './RowButton';

export interface DecisionRowProps {
  row: RowModel;
  draft: RowDraft;
  /** False for an item that is answered, or its answer on its way, and not opened again: it shows as one closed line. */
  pending: boolean;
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
  /** Where the answer stands that a press sent: "Sent", "Not sent", "Waiting". */
  stands?: string | null;
  /** The plan still reads what the message asks. The place of the buttons waits for it. */
  reads?: boolean;
  /** What else goes out with an answer, as in "your note, 2 files". */
  rides?: string;
  /** The second press for an answer that asks for one, where the question is the only one. */
  second?: Pick<NonNullable<OnceMoreProps['second']>, 'sending' | 'canSend' | 'onSend'>;
  onAnswer: (answer: Answer) => void;
  onText: (text: string) => void;
  onChanged: (text: string | undefined) => void;
  onReopen: () => void;
  onKeepAnswer: () => void;
  onReviewLatest: () => void;
  onActivate: () => void;
  onOpenComms?: (id: string) => void;
  registerInput: (el: HTMLTextAreaElement | null) => void;
}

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
    row, draft, pending, staleReason = null, multi, roomy = false, active, disabled, busy = false, atOnce = false, going = null, stands = null, reads = false, rides = '', second,
    onAnswer, onText, onChanged, onReopen, onKeepAnswer, onReviewLatest, onActivate, onOpenComms, registerInput,
  },
  ref
) {
  const touch = useFinger();
  const holdId = useId();
  const [opened, setOpened] = useState(false);
  /** The button that takes the focus back once what it opened is closed again. */
  const back = useRef<string | null>(null);
  const takesFocus = (name: string) => (el: HTMLButtonElement | null) => {
    if (!el || back.current !== name) return;
    back.current = null;
    el.focus();
  };
  useEffect(() => {
    if (!pending) setOpened(false);
  }, [pending]);
  const { reading } = row;
  const number = multi && row.numbered ? row.number : null;

  if (!pending && row.answered) {
    const { onItsWay } = row.answered;
    const goes = onItsWay === 'held' ? 'Waiting' : 'On its way';
    const words = answerWords(row.answered, reading);
    return (
      <div ref={ref} data-decision-row data-index={row.index} data-state={onItsWay ? 'on-its-way' : 'answered'} className="group/answered">
        <button
          type="button"
          onClick={onReopen}
          disabled={disabled || Boolean(onItsWay)}
          aria-label={`${number ? `Question ${number}` : 'Question'} answered. ${words}. ${onItsWay ? goes : 'Change the answer'}`}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-2.5 text-left transition-colors hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none',
            roomy ? 'min-h-11 py-2.5' : 'py-1.5'
          )}
        >
          {onItsWay ? (
            <Clock size={14} className="mx-px shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
          ) : (
            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok-ink)]">
              <Check size={10} strokeWidth={3.2} aria-hidden />
            </span>
          )}
          {number && (
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">{number}</span>
          )}
          <span className="min-w-0 flex-1 truncate text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{row.ask}</span>
          <span className="max-w-[46%] shrink-0 truncate text-[12px] leading-[18px] text-[var(--ink-tertiary)]">{words}</span>
          <span
            className={cn(
              'shrink-0',
              onItsWay ? 'text-[var(--ink-tertiary)]' : 'text-[var(--brand-ink)]',
              roomy ? 'text-[12px]' : 'text-[11px]',
              // A finger cannot hover, so on a phone the word is always there
              !roomy && !onItsWay && 'opacity-0 transition-opacity group-hover/answered:opacity-100 group-focus-within/answered:opacity-100'
            )}
          >
            {onItsWay ? goes : 'Change'}
          </span>
        </button>
      </div>
    );
  }

  const now = Date.now();
  const due = rowDue(row, now);
  const theirs = due && agentsTime(row);
  const proposal = proposalLine(row);
  const chosen = chosenPress(row, draft);
  const mayWait = choicesFor(row).includes('hold');
  const answers = row.presses.filter(({ offered }) => offered !== 'missing');
  const asksForMissing = row.presses.find(({ offered }) => offered === 'missing');
  const sent = answers.find((press) => press.sent);
  const message = sent && reading?.brings.find(({ what }) => what === 'message');
  /** The text for somebody is open, to be changed before it is sent. */
  const editing = Boolean(message) && !reads && (opened || draft.changed !== undefined);
  const text = draft.changed ?? message?.text ?? '';

  const small = cn('[overflow-wrap:anywhere]', roomy ? 'text-[13.5px] leading-[19px]' : 'text-[12.5px] leading-[18px]');
  const note = cn('text-[var(--ink-tertiary)] [overflow-wrap:anywhere]', roomy ? 'text-[12.5px] leading-[18px]' : 'text-[12px] leading-[17px]');
  const under = cn('min-w-0', number && (roomy ? 'col-span-2' : 'col-start-2'));

  const button = (answer: Answer, label: string, quiet = false) => {
    const key = answerKey(answer);
    const picked = typeof answer === 'string' ? draft.choice === answer : answer === chosen;
    const sendsNow = atOnce && goesAtOnce(answer);
    const isSent = editing && answer === sent;
    return (
      <RowButton
        key={key}
        roomy={roomy}
        variant={picked || (isSent && atOnce) ? 'primary' : quiet ? 'ghost' : 'tertiary'}
        data-choice-button={key}
        aria-pressed={sendsNow ? undefined : picked}
        aria-describedby={answer === 'hold' ? holdId : undefined}
        loading={going === key}
        disabled={disabled || busy || (isSent && text.trim() === '')}
        onClick={() => onAnswer(answer)}
        ref={takesFocus(key)}
      >
        {label}
      </RowButton>
    );
  };
  const standing = stands && (
    <span
      role="status"
      data-answer-stands
      className={cn('px-1.5 font-medium', note, stands === 'Sent' ? 'text-[var(--ok-ink)]' : stands !== 'Waiting' && 'text-[var(--u-urgent-ink)]')}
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
            className="flex h-5 min-w-5 items-center justify-center rounded-md bg-[var(--surface-subtle)] px-1 font-mono text-[11px] tabular-nums text-[var(--ink-secondary)]"
          >
            {number}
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
                  <span className="sr-only">Due </span>
                  {due.label}
                </ToneBadge>
                {theirs && <span data-agents-time>{theirs}</span>}
              </p>
            )}
          </div>
          {row.context && (
            <p data-decision-about className={cn('mt-0.5 text-[var(--ink-secondary)]', small)}>
              {reading ? row.context : <InlineMarkdown text={row.context} />}
            </p>
          )}
          {row.askedBefore?.at && <p className={cn('mt-1', note)}>Asked {whenWords(row.askedBefore.at, now)}.</p>}
          {row.answered === null && row.revision && (
            <p data-decision-put-off className={cn('mt-1', note, 'text-[var(--ink-secondary)]')}>
              {reading ? 'You wrote to the agent about this' : row.sensitive ? 'You told the agent to wait' : 'You said “Not now”'} {whenWords(row.revision, now)}.
            </p>
          )}
        </div>

        <div className={under}>
          {reading?.brings.map((thing, place) => (editing && thing === message ? null : <BroughtBox key={place} thing={thing} roomy={roomy} onOpenComms={onOpenComms} />))}
          {editing && message && (
            <>
              <GrowingInput
                data-changed-text
                value={text}
                max={360}
                maxLength={LONGEST_BROUGHT + 2000}
                autoFocus={opened}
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
            <MissingBox missing={reading.missing} roomy={roomy}>
              {asksForMissing && !reads && button(asksForMissing, asksForMissing.label)}
            </MissingBox>
          )}
          <p data-decision-default data-proposal={row.proposal} className={cn(reading || row.context ? 'mt-2' : 'mt-1', 'text-[var(--ink-secondary)]', small)}>
            {editing ? (
              `Sent it? The agent then reads this text${draft.changed === undefined ? '' : ', with your change'}.`
            ) : (
              <>
                <span className="text-[var(--ink-tertiary)]">{proposal.lead}</span>
                {proposal.text && <> <InlineMarkdown text={proposal.text} /></>}
              </>
            )}
          </p>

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
                  <RowButton roomy={roomy} variant="tertiary" data-change-text disabled={disabled || busy} onClick={() => setOpened(true)} ref={takesFocus('change')}>
                    Change the text
                  </RowButton>
                </Fragment>
              ) : button(press, press.label)))}
              <span className={cn('inline-flex max-w-full flex-wrap items-center gap-0.5', roomy && answers.length > 0 && '-ml-1.5')}>
                {button('override', choiceLabel('override', row), answers.length > 0)}
                {mayWait && (
                  <Tooltip content={NOT_NOW_DOES}>{button('hold', choiceLabel('hold', row), true)}</Tooltip>
                )}
                {row.answered && staleReason === null && (
                  <RowButton roomy={roomy} variant="ghost" leadingIcon={RotateCcw} disabled={disabled} onClick={onKeepAnswer}>
                    Keep my answer
                  </RowButton>
                )}
              </span>
              {standing}
              {sent && message && <span className={cn('px-1.5', note)}>“{sent.label}” tells the agent which text went out.</span>}
            </div>
          )}
          {!reads && !editing && (
            <>
              {answers.filter(saysMore).map((press) => (
                <p key={answerKey(press)} data-answer-says className={cn('mt-1.5', note)}>“{press.label}” tells the agent: “{press.says}”</p>
              ))}
              {/* A finger cannot rest on the button to read it, and there one press may send it */}
              {mayWait && (
                <p id={holdId} data-not-now-does className={touch && atOnce ? cn('mt-1.5', note) : 'sr-only'}>
                  {touch && atOnce ? `“${choiceLabel('hold', row)}”: ${NOT_NOW_DOES}` : NOT_NOW_DOES}
                </p>
              )}
            </>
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
