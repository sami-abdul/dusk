import type { KeyboardEvent, Ref } from 'react';
import { Search, X } from 'lucide-react';
import { useFingers } from '@/components/comms/controls';
import { cn } from '@/lib/utils';

export interface SearchFieldProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** The key that leads here, shown while the field is empty. */
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
  className?: string;
}

/** A field that narrows a list down as one types. */
export function SearchField({ label, placeholder, value, onChange, onKeyDown, hint, inputRef, autoFocus, className }: SearchFieldProps) {
  const fingers = useFingers();
  return (
    <div className={cn('group/search relative', className)}>
      <Search className={cn('pointer-events-none absolute left-2.5 size-3.5 text-[var(--ink-tertiary)]', fingers ? 'top-[15px]' : 'top-[7px]')} strokeWidth={1.8} aria-hidden />
      <input
        ref={inputRef}
        type="text"
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className={cn(
          'w-full rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-raised)] pl-8 text-[var(--ink)] outline-none placeholder:text-[var(--ink-tertiary)] focus:border-[var(--brand)]',
          // Under 16px a phone zooms into a field that takes the focus
          fingers ? 'h-11 pr-11 text-[16px]' : 'h-7 pr-7 text-[12.5px]'
        )}
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear the search"
          onClick={() => onChange('')}
          className={cn(
            'absolute top-0 right-0 inline-flex cursor-pointer items-center justify-center rounded-lg text-[var(--ink-tertiary)] outline-none hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand)]',
            fingers ? 'size-11' : 'size-7'
          )}
        >
          <X className="size-3.5" strokeWidth={1.8} aria-hidden />
        </button>
      ) : hint && !fingers && (
        <kbd aria-hidden className="pointer-events-none absolute top-[5px] right-[5px] inline-flex size-[18px] items-center justify-center rounded-[5px] border border-[var(--hairline)] font-mono text-[10.5px] text-[var(--ink-tertiary)] group-focus-within/search:hidden">{hint}</kbd>
      )}
    </div>
  );
}
