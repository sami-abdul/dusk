import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Loader2, Send } from 'lucide-react';
import { REPLY_MAX_CHARS } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import {
  answersFor, explanationOf, headingOf, pick, picksNeeded, startDraft, stateOf, takesOwnWords, writeOwn,
  type CardQuestion, type T3Draft, type T3Drafts, type T3Question, type ToldAnswer,
} from '@dusk/shared/t3-asks';
import { InlineMarkdown, MarkdownText } from '@/components/MarkdownText';
import { Banner, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { replyFailure } from '@/lib/api';
import { clearScopedDraft, readScopedDraft, writeScopedDraft } from '@/lib/draft-store';
import type { IconComponent } from '@/lib/icon-context';
import { fieldTouchClass } from '@/lib/type-scale';
import type { ReplyFailure } from '@/lib/types';
import { cn } from '@/lib/utils';

export const Sending: IconComponent = (props) => <Loader2 {...props} className="motion-safe:animate-spin" />;

/** The look of a field that a person types into on a card. */
export const FIELD = cn('block w-full rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)] px-3 py-2 text-[13px] leading-[19px] text-[var(--ink)] outline-none',
  'placeholder:text-[var(--ink-tertiary)] focus:border-[var(--brand)] focus:shadow-[0_0_0_3px_var(--brand-soft)] disabled:opacity-60 pointer-coarse:py-2.5', fieldTouchClass);

/** Says that an answer did not go out, and why. */
export function NotSent({ error }: { error: string }) {
  return <Banner role="alert" status="warning" size="compact" className="mb-4" data-answer-failed>
    <BannerTitle>Not sent</BannerTitle>
    <BannerDescription>{error}</BannerDescription>
  </Banner>;
}

/** What was answered, question by question. */
export function ToldAnswers({ told }: { told: readonly ToldAnswer[] }) {
  return <dl data-told-answers className="space-y-2 text-[13px] leading-[19px]">
    {told.map(({ question, answer }, index) => <div key={index}>
      <dt className="[overflow-wrap:anywhere]" dir="auto">
        <MarkdownText content={question} compact className="text-[12px] leading-[17px] text-[var(--ink-tertiary)]" />
      </dt>
      <dd className="[overflow-wrap:anywhere]" dir="auto">{answer.map((one, at) => <MarkdownText key={at} content={one} compact />)}</dd>
    </div>)}
  </dl>;
}

/** What a person chose for this very question before, or how the form starts. */
function kept({ questions, mark }: CardQuestion, draftKey: string): { drafts: T3Drafts; changed: boolean } {
  const fresh = () => Object.fromEntries(questions.map((q) => [q.id, startDraft(q)]));
  const saved = readScopedDraft(draftKey, mark);
  // What a page from before an update kept under this name has another form, and says nothing of the question.
  if (!saved || saved.sourceChanged) return { drafts: fresh(), changed: Boolean(saved?.value.includes('"picks":')) };
  try {
    return { drafts: { ...fresh(), ...(JSON.parse(saved.value) as T3Drafts) }, changed: false };
  } catch {
    return { drafts: fresh(), changed: false };
  }
}

function OwnWords({ q, value, locked, onWrite }: { q: T3Question; value: string; locked: boolean; onWrite(text: string): void }) {
  const field = useRef<HTMLTextAreaElement | null>(null);
  useAutoHeight(field, value, 168);
  const label = q.options.length ? 'Your own answer' : 'Your answer';
  return <textarea ref={field} rows={1} value={value} disabled={locked} dir="auto" placeholder={label} aria-label={`${label}: ${plainWords(q.question)}`}
    onChange={(event) => onWrite(event.target.value)}
    onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
    className={cn(FIELD, 'resize-none')} />;
}

function Question({ q, draft, locked, onDraft }: { q: T3Question; draft: T3Draft; locked: boolean; onDraft(next: T3Draft): void }) {
  const id = useId();
  const heading = headingOf(q);
  const least = q.multiSelect && q.options.length ? picksNeeded(q) : 1;
  const how = [
    q.multiSelect && q.options.length ? (least > 1 ? `Pick at least ${least}.` : 'Pick one or more.') : '',
    q.required === false ? 'You can leave this one open.' : '',
  ].filter(Boolean).join(' ');
  return <div role={q.multiSelect ? 'group' : 'radiogroup'} aria-labelledby={id} data-question={q.id} data-state={stateOf(q, draft)} className="space-y-2">
    <div id={id}>
      {heading && <p dir="auto" className="text-[11.5px] leading-[16px] text-[var(--ink-tertiary)] [overflow-wrap:anywhere]"><InlineMarkdown text={heading} /></p>}
      <MarkdownText content={q.question} compact className="text-[var(--ink)]" />
    </div>
    {how && <p className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">{how}</p>}
    {q.options.map((option, index) => {
      const picked = draft.picks.includes(index);
      return <div key={index}>
        <label className={cn('flex min-h-11 items-start gap-2.5 rounded-xl border px-3 py-2.5 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-[var(--brand)]',
          picked ? 'border-[var(--brand)] bg-[var(--brand-soft)]' : 'border-[var(--hairline-strong)] bg-[var(--surface)]',
          locked ? !picked && 'opacity-60' : cn('cursor-pointer', !picked && 'hover:border-[var(--brand)]/45'))}>
          <input type={q.multiSelect ? 'checkbox' : 'radio'} name={id} checked={picked} disabled={locked}
            className="mt-0.5 size-4 shrink-0 accent-[var(--brand)] outline-none"
            onChange={() => onDraft(pick(q, draft, index))}
            // A radio that is picked does not change when it is pressed, and this takes the pick back.
            onClick={() => { if (picked && !q.multiSelect) onDraft(pick(q, draft, index)); }} />
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <p dir="auto" className="text-[13px] leading-[19px] text-[var(--ink)]"><InlineMarkdown plainLinks text={option.label} /></p>
            {explanationOf(option) && <div dir="auto" className="mt-0.5">
              <MarkdownText content={explanationOf(option)} compact className="text-[12px] leading-[17px] text-[var(--ink-secondary)]" />
            </div>}
          </div>
        </label>
        {option.preview && <div className="mt-1 ml-9 max-h-56 overflow-auto rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-2.5 py-2">
          <MarkdownText content={option.preview} compact />
        </div>}
      </div>;
    })}
    {takesOwnWords(q) && <OwnWords q={q} value={draft.own ?? ''} locked={locked} onWrite={(text) => onDraft(writeOwn(q, draft, text))} />}
  </div>;
}

const tooLong = (drafts: T3Drafts) => Object.values(drafts).some(({ own }) => (own?.length ?? 0) > REPLY_MAX_CHARS);

/** What still keeps the button off, or what goes without an answer. */
function leftOver(questions: readonly T3Question[], drafts: T3Drafts): string | null {
  if (tooLong(drafts)) return 'An answer is too long. Shorten it before you send it.';
  const count = (state: ReturnType<typeof stateOf>) => questions.filter((q) => stateOf(q, drafts[q.id]) === state).length;
  const missing = count('missing');
  const open = count('open');
  if (missing) return questions.length === 1 ? null : `${missing} ${missing === 1 ? 'question still needs' : 'questions still need'} an answer.`;
  return open ? `${open} ${open === 1 ? 'question goes' : 'questions go'} out without an answer.` : null;
}

export interface QuestionFormProps {
  question: CardQuestion;
  /** Where the choices are kept while they are not sent. */
  draftKey: string;
  /** Why no answer can leave from here now, or null. */
  blocked: ReactNode;
  /** Whether the choices can still be made while it is blocked, for later. */
  waits?: boolean;
  /** Sends what was chosen. It fails with what the server says of it. */
  onSend(answers: T3Drafts): Promise<unknown>;
}

/** The questions an agent asks with T3's own form. One press sends all answers, and T3 gets what its own page would send. */
export function QuestionForm(props: QuestionFormProps) {
  // T3 can ask something else under the same ID. What was chosen for the words before is not for these.
  return <Form key={props.question.mark} {...props} />;
}

function Form({ question, draftKey, blocked, waits = false, onSend }: QuestionFormProps) {
  const { questions, mark, tried, taken } = question;
  const [start] = useState(() => kept(question, draftKey));
  const [drafts, setDrafts] = useState(start.drafts);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<ReplyFailure | null>(null);
  // While nobody knows whether an answer arrived, only that one can go out again.
  const unsure = tried ?? (failure?.mayHaveArrived ? drafts : null);
  const isTaken = taken && !failure?.mayHaveArrived;
  const shown = unsure ?? drafts;
  const locked = sending || Boolean(unsure) || (Boolean(blocked) && !waits);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const change = (id: string, next: T3Draft) => {
    const all = { ...drafts, [id]: next };
    setDrafts(all);
    setFailure(null);
    writeScopedDraft(draftKey, JSON.stringify(all), mark);
  };
  const send = async () => {
    if (sending || blocked || !whole) return;
    setSending(true);
    setFailure(null);
    try {
      await onSend(shown);
      clearScopedDraft(draftKey);
    } catch (error) {
      if (alive.current) setFailure(replyFailure(error));
    } finally {
      if (alive.current) setSending(false);
    }
  };
  const left = unsure ? null : leftOver(questions, drafts);
  const whole = answersFor(questions, shown) !== null && !tooLong(shown);

  return <div data-question-form className="space-y-4">
    {start.changed && !tried && <p role="status" className="text-[12px] leading-[17px] text-[var(--u-high-ink)]">The agent changed this question. Choose again.</p>}
    {questions.map((q) => <Question key={q.id} q={q} draft={shown[q.id] ?? startDraft(q)} locked={locked} onDraft={(next) => change(q.id, next)} />)}
    {(unsure && !sending) ? <Banner status={isTaken ? 'info' : 'warning'} size="compact" className="mb-4" data-answer-unsure>
      <BannerTitle>{isTaken ? 'T3 took your answer' : 'Not known yet whether your answer arrived'}</BannerTitle>
      <BannerDescription>{failure ? failure.error + ' ' : ''}{isTaken
        ? 'This card closes once T3 is done with the question. If it stays, you can send the same answer again.'
        : 'You can send the same answer again. It arrives only once.'}</BannerDescription>
    </Banner> : failure && <NotSent error={failure.error} />}
    {blocked && <div data-answer-blocked className="text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{blocked}</div>}
    {!(blocked && !waits) && <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
      {left && <p role="status" className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">{left}</p>}
      <Button type="button" leadingIcon={sending ? Sending : Send} aria-busy={sending || undefined} disabled={sending || Boolean(blocked) || !whole}
        data-send-answers className="pointer-coarse:h-11" onClick={() => void send()}>
        {sending ? 'Sending…' : unsure ? 'Send the same answer again' : questions.length === 1 ? 'Send answer' : 'Send answers'}
      </Button>
    </div>}
  </div>;
}
