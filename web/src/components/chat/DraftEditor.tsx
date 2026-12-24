import { useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { fieldTouchClass } from '@/lib/type-scale';
import { cn } from '@/lib/utils';

/**
 * The body of a "Draft, not sent" bubble: the outgoing text, editable in place. Edits stay in
 * the browser until the operator copies the draft, and Reset brings back the agent's wording.
 */
export function DraftEditor({
  value,
  original,
  onChange,
  label,
}: {
  value: string;
  original: string;
  onChange: (value: string) => void;
  /** Accessible name of the field. */
  label: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useAutoHeight(ref, value, 420);

  return (
    <div className="w-[min(520px,68vw)] max-w-full">
      <textarea
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) event.currentTarget.blur();
        }}
        aria-label={label}
        data-draft-editor
        rows={3}
        className={cn('block w-full resize-none bg-transparent text-[14px] leading-[21px] text-[var(--ink)] outline-none', fieldTouchClass)}
      />
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
        <span>Edits stay here until you copy the draft.</span>
        {value !== original && (
          <button
            type="button"
            onClick={() => onChange(original)}
            className="inline-flex items-center gap-1 rounded px-1 text-[var(--brand-ink)] underline-offset-2 hover:underline"
          >
            <RotateCcw size={11} aria-hidden />
            Reset draft
          </button>
        )}
      </div>
    </div>
  );
}
