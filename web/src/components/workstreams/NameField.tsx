import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';

export interface NameFieldProps {
  value: string;
  label: string;
  max: number;
  /** Stands there once the field is empty. */
  placeholder?: string;
  className?: string;
  /** Gets what was typed when the person leaves the field, or null when they gave it up. `byKey` when the focus has nowhere to go. */
  onDone: (name: string | null, byKey: boolean) => void;
}

/** A name that is typed where it stands. Enter and leaving the field keep it, Escape gives it up. */
export function NameField({ value, label, max, placeholder, className, onDone }: NameFieldProps) {
  const [text, setText] = useState(value);
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  const done = (name: string | null, byKey = true) => {
    if (over.current) return;
    over.current = true;
    onDone(name?.replace(/\s+/g, ' ').trim() ?? null, byKey);
  };
  useEffect(() => {
    // A frame later, when the menu that led here has let go of the focus
    const frame = requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.select();
    });
    return () => cancelAnimationFrame(frame);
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
      onChange={(event) => setText(event.target.value)}
      onBlur={() => done(text, false)}
      onKeyDown={onKeyDown}
      onClick={(event) => event.stopPropagation()}
    />
  );
}
