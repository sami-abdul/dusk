import { cn } from '@/lib/utils';

/** An on and off switch. It takes a finger's 44 pixels without growing on the page. */
export function ToggleSwitch({
  checked,
  disabled,
  busy,
  label,
  onChange,
  dataAttr,
}: {
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  label: string;
  onChange: (next: boolean) => void;
  dataAttr?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy || undefined}
      data-toggle={dataAttr}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border p-0.5 outline-none transition-colors after:absolute after:-inset-[11px] after:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-50 pointer-coarse:after:block',
        checked
          ? 'border-[var(--brand)] bg-[var(--brand)]'
          : 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'block size-4.5 rounded-full shadow-xs transition-transform duration-150',
          checked ? 'translate-x-4 bg-[var(--surface-raised)]' : 'translate-x-0 bg-[var(--ink-tertiary)]'
        )}
      />
    </button>
  );
}
