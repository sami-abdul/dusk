import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import type { SignInAnswer, SignInField, SignInForm as Answerable } from '@dusk/shared/t3-sign-ins';
import { FIELD, NotSent, Sending } from '@/components/inbox/QuestionForm';
import { Banner, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { useSettled } from '@/hooks/useSettled';
import { replyFailure } from '@/lib/api';
import { useUnsentWork } from '@/lib/chunk-recovery';
import { readAlong, T3State } from '@/lib/open-in-t3';
import { afterEnter, answerOf } from '@/lib/sign-in-form';
import type { ReplyFailure } from '@/lib/types';
import { cn } from '@/lib/utils';

/** How long the page can be out of sight before the fields are emptied. Fetching a code from another app takes less. */
const OUT_OF_SIGHT_MS = 5 * 60_000;

/** Keeps what is typed out of the browser's lists, and password managers from offering to keep or to fill it. */
const PRIVATE = {
  autoCorrect: 'off', autoCapitalize: 'none', spellCheck: false,
  'data-1p-ignore': true, 'data-bwignore': true, 'data-lpignore': 'true', 'data-form-type': 'other',
} as const;

/** One field. Its text is in the field alone: React does not hold it, and it is not in the markup of the page. */
function Field({ field, input, about, isNamed, isShown, isLast, isLocked, onType, onEnter, onShow }: {
  field: SignInField; input: Ref<HTMLInputElement>; about: string | undefined; isNamed: boolean; isShown: boolean; isLast: boolean; isLocked: boolean;
  onType(): void; onEnter(event: KeyboardEvent): void; onShow(): void;
}) {
  const id = useId();
  const hides = field.isHidden && !isShown;
  const Look = isShown ? EyeOff : Eye;
  return <div>
    {isNamed && <label htmlFor={id} dir="auto" className="mb-1 block text-[12px] leading-[17px] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
      {field.label}{field.isOptional && <span className="text-[var(--ink-tertiary)]"> (optional)</span>}
    </label>}
    <div className="relative">
      <input ref={input} id={id} type={hides ? 'password' : 'text'} readOnly={isLocked} data-sign-in-field={field.name ?? ''}
        // A browser fills a password that it keeps for this address into any other hidden field. It offers to keep a new one
        // even while its text shows.
        autoComplete={field.isHidden ? 'one-time-code' : 'off'} {...PRIVATE}
        aria-label={isNamed ? undefined : field.label} aria-required={!field.isOptional} aria-describedby={about}
        placeholder={field.placeholder ?? (isNamed ? undefined : 'Paste or type it here')}
        enterKeyHint={isLast ? 'go' : 'next'} onInput={onType} onKeyDown={onEnter} className={cn(FIELD, field.isHidden && 'pr-11')} />
      {field.isHidden && <button type="button" aria-label={`Show ${field.label}`} aria-pressed={isShown} title={isShown ? 'Hide it' : 'Show it'}
        // A press leaves the caret in the field.
        onMouseDown={(event) => event.preventDefault()} onClick={onShow}
        className="absolute inset-y-0 right-0 flex w-10 cursor-pointer items-center justify-center rounded-xl text-[var(--ink-tertiary)] outline-none hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-coarse:w-11">
        <Look className="size-4" aria-hidden />
      </button>}
    </div>
  </div>;
}

export interface SignInFormProps {
  /** What the card is titled with. The one field of that name needs no label of its own. */
  title: string;
  fields: SignInField[];
  way: Answerable;
  /** Where the answer goes, such as "T3 on Studio". */
  place: string;
  /** Why no answer can leave from here now, or null. */
  blocked: string | null;
  /** Sends the answer. It fails with what the server says of it. */
  onAnswer(answer: SignInAnswer): Promise<unknown>;
  /** Is told of an answer that failed after this form was gone. */
  onMissed(failure: ReplyFailure): void;
}

/**
 * Where a person types what T3 asks for, a sign-in, a key or a password. It goes from the fields to T3 with the press on
 * "Save securely", and nobody here keeps it: there is no draft of it, and the fields are empty from that press on.
 */
export function SignInForm(props: SignInFormProps) {
  const { mark } = props.way;
  const [first] = useState(mark);
  // T3 can ask for something else under the same ID. What was typed for the words before is not for these.
  return <Form key={mark} {...props} isReworded={mark !== first} />;
}

function Form({ title, fields, way, place, blocked, isReworded, onAnswer, onMissed }: SignInFormProps & { isReworded: boolean }) {
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  /** Whether any field has text, and whether all have it that T3 needs. */
  const [typed, setTyped] = useState({ some: false, enough: false });
  const [shown, setShown] = useState<number | null>(null);
  const [going, setGoing] = useState<SignInAnswer['type'] | null>(null);
  const [failure, setFailure] = useState<ReplyFailure | null>(null);
  const [isTooLate, setIsTooLate] = useState(false);
  const alive = useRef(true);
  /** What is on its way, to come back into the fields when T3 can still get it. It is dropped once nobody is there for that. */
  const sent = useRef<string[] | null>(null);
  const settled = useSettled();
  const about = useId();
  const others = readAlong(useContext(T3State));
  useUnsentWork(typed.some);

  const texts = () => fields.map((_, at) => inputs.current[at]?.value ?? '');
  const look = () => {
    const now = texts();
    const [some, enough] = [now.some(Boolean), answerOf(fields, now) !== null];
    setTyped((before) => (before.some === some && before.enough === enough ? before : { some, enough }));
  };
  const empty = useCallback(() => {
    for (const input of inputs.current) if (input) input.value = '';
    setTyped({ some: false, enough: false });
    setShown(null);
  }, []);

  useEffect(() => {
    alive.current = true;
    let since = Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      sent.current = null;
      if (inputs.current.some((input) => input?.value)) setIsTooLate(true);
      empty();
    };
    const turn = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') {
        setShown(null);
        since = Date.now();
        timer = setTimeout(leave, OUT_OF_SIGHT_MS);
      } else if (Date.now() - since >= OUT_OF_SIGHT_MS) leave(); // A phone stops the timers of a page out of sight.
    };
    document.addEventListener('visibilitychange', turn);
    // A page that a browser keeps to come back to would keep the text too.
    window.addEventListener('pagehide', leave);
    return () => {
      alive.current = false;
      sent.current = null;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', turn);
      window.removeEventListener('pagehide', leave);
    };
  }, [empty]);
  useLayoutEffect(() => {
    const own = [...inputs.current];
    return () => { for (const input of own) if (input) input.value = ''; };
  }, []);

  const send = async (answer: SignInAnswer) => {
    if (going || blocked) return;
    sent.current = answer.type === 'save' ? texts() : null;
    empty();
    setGoing(answer.type);
    setFailure(null);
    setIsTooLate(false);
    try {
      await onAnswer(answer);
    } catch (error) {
      const why = replyFailure(error);
      if (!alive.current) return onMissed(why);
      // It comes back only where none of it went out for certain and T3 still waits for it.
      const isWanted = !why.mayHaveArrived && !why.isOver;
      if (sent.current && isWanted) {
        sent.current.forEach((text, at) => { if (inputs.current[at]) inputs.current[at].value = text; });
        look();
      } else if (answer.type === 'save' && isWanted) setIsTooLate(true);
      setFailure(why);
    } finally {
      sent.current = null;
      if (alive.current) setGoing(null);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const answer = answerOf(fields, texts());
    if (answer) void send(answer);
  };
  const enter = (event: KeyboardEvent, at: number) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    const next = afterEnter(fields, texts(), at);
    if (next === null) return;
    event.preventDefault();
    inputs.current[next]?.focus();
  };
  const show = (at: number) => {
    const input = inputs.current[at];
    const [from, to] = [input?.selectionStart ?? null, input?.selectionEnd ?? null];
    // The caret jumps when a hidden field turns into one that shows its text.
    flushSync(() => setShown(shown === at ? null : at));
    if (input && document.activeElement === input) input.setSelectionRange(from, to);
  };

  return <form data-sign-in-form noValidate autoComplete="off" onSubmit={save} className="space-y-3">
    {/* It comes with the new fields, and only an alert is read out when it does. */}
    {isReworded && <p role="alert" className="text-[12px] leading-[17px] text-[var(--u-high-ink)]">T3 changed what it asks for. Read it again, then answer.</p>}
    {fields.map((field, at) => <Field key={at} field={field} input={(input) => { inputs.current[at] = input; }}
      // Read out with the first field, before anything is typed.
      about={at ? undefined : others ? `${about}way ${about}others` : `${about}way`}
      isNamed={fields.length > 1 || field.label !== title || field.isOptional} isShown={shown === at} isLast={at === fields.length - 1} isLocked={going !== null}
      onType={() => { look(); setIsTooLate(false); }} onEnter={(event) => enter(event, at)} onShow={() => show(at)} />)}
    <p id={`${about}way`} data-sign-in-way className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">
      {way.isReadable ? `${place} keeps it in a private file that this agent can read.` : `${place} keeps it and never shows it to the agent.`}
      {` ${BRAND.name} passes it on and keeps nothing of it.`}
    </p>
    {others && <p id={`${about}others`} data-sign-in-others className="text-[12px] leading-[17px] text-[var(--u-high-ink)]">{others}</p>}
    {isTooLate && <p role="status" data-sign-in-emptied className="text-[12px] leading-[17px] text-[var(--u-high-ink)]">
      This page was out of sight for a while, so what you typed is gone.
    </p>}
    {failure && (failure.mayHaveArrived ? <Banner status="warning" size="compact" className="mb-4" data-answer-unsure>
      <BannerTitle>Not known yet whether your answer arrived</BannerTitle>
      <BannerDescription>{failure.error} T3 takes only the first one, so you can give it again.</BannerDescription>
    </Banner> : <NotSent error={failure.error} />)}
    {blocked && <p data-answer-blocked className="text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{blocked}</p>}
    {/* The button that saves comes first for the keyboard, and stands at the end as on every card. */}
    <div className="flex flex-row-reverse flex-wrap items-center gap-x-2 gap-y-2">
      <Button type="submit" leadingIcon={going === 'save' ? Sending : Lock} aria-busy={going === 'save' || undefined}
        disabled={going !== null || blocked !== null || !typed.enough} data-sign-in-save className="pointer-coarse:h-11">
        {going === 'save' ? 'Saving…' : 'Save securely'}
      </Button>
      <Button type="button" variant="ghost" loading={going === 'decline'} disabled={going !== null || blocked !== null} data-sign-in-decline className="pointer-coarse:h-11"
        onClick={() => { if (settled()) void send({ type: 'decline' }); }}>
        Decline
      </Button>
    </div>
  </form>;
}
