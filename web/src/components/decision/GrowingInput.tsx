import { useEffect, useLayoutEffect, useRef, type ComponentProps } from 'react';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { goOnTyping, notifyEditableContainerUnmounting } from '@/lib/shortcut-guard';
import { fieldTouchClass } from '@/lib/type-scale';
import { cn } from '@/lib/utils';

/** A text field that is as tall as what was typed into it, up to `max` pixels. */
export function GrowingInput({
  value,
  onChange,
  max = 168,
  inputRef,
  className,
  ...props
}: Omit<ComponentProps<'textarea'>, 'value' | 'onChange' | 'ref'> & {
  value: string;
  onChange: (value: string) => void;
  max?: number;
  inputRef?: (el: HTMLTextAreaElement | null) => void;
}) {
  const local = useRef<HTMLTextAreaElement | null>(null);
  const restored = useRef(false);
  useAutoHeight(local, value, max);
  // Turning a tablet moves the decisions to another place on the card.
  useLayoutEffect(() => {
    const field = local.current;
    restored.current = goOnTyping(field);
    return () => notifyEditableContainerUnmounting(field);
  }, []);
  // A field that takes the keyboard as it opens goes on where its words end.
  useEffect(() => {
    if (props.autoFocus && !restored.current) local.current?.setSelectionRange(value.length, value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <textarea
      ref={(el) => {
        local.current = el;
        inputRef?.(el);
      }}
      rows={1}
      value={value}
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
        fieldTouchClass,
        className
      )}
      {...props}
    />
  );
}
