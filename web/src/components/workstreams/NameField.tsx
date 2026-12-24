import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { cn } from '@/lib/utils';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface NameFieldProps {
  value: string;
  label: string;
  max: number;
  /** Stands there once the field is empty. */
  placeholder?: string;
  className?: string;
  /** Keeps what was typed when the line of the name is drawn anew, for example in another group. */
  typed?: RefObject<string | null>;
  /** Gets what was typed when the person leaves the field, or null when they gave it up. `byKey` when the focus has nowhere to go. */
  onDone: (name: string | null, byKey: boolean) => void;
}

/** A name that is typed where it stands. Enter and leaving the field keep it, Escape gives it up. */
export function NameField({ value, label, max, placeholder, className, typed, onDone }: NameFieldProps) {
  const [text, setText] = useState(typed?.current ?? value);
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  const done = (name: string | null, byKey = true) => {
    if (over.current) return;
    over.current = true;
    onDone(name?.replace(/\s+/g, ' ').trim() ?? null, byKey);
  };
  // At once, while the tap still counts that brings up the keyboard of a phone
  useIsoLayoutEffect(() => {
    field.current?.focus();
    // Somebody who was in the middle of it goes on at the end
    if (typeof typed?.current === 'string') field.current?.setSelectionRange(text.length, text.length);
    else field.current?.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') done(text);
    else if (event.key === 'Escape') done(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <input
      ref={field}
      type="text"
      data-work-rename
      aria-label={label}
      value={text}
      maxLength={max}
      placeholder={placeholder}
      autoComplete="off"
      spellCheck={false}
      className={cn('min-w-0 rounded-[6px] border border-[var(--hairline-strong)] bg-[var(--surface)] text-[var(--ink)] outline-none placeholder:text-[var(--ink-tertiary)] focus:border-[var(--brand)] max-md:text-[16px]', className)}
      onChange={(event) => {
        setText(event.target.value);
        if (typed) typed.current = event.target.value;
      }}
      onBlur={() => done(text, false)}
      onKeyDown={onKeyDown}
      onClick={(event) => event.stopPropagation()}
    />
  );
}
