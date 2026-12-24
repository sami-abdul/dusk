import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/comms/controls';

/** Puts the words of a button under those of the lines above it. */
export const MORE_IN_PANEL = '-ml-1 max-md:-ml-2 pointer-coarse:-ml-2';

/** Something in the panel could not be read, with the way to try again. */
export function PanelFailed({ children, onRetry }: { children: string; onRetry: () => void }) {
  return (
    <div data-work-panel-failed className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
      <span>{children}</span>
      <Button type="button" variant="ghost" leadingIcon={RefreshCw} onClick={onRetry}>Try again</Button>
    </div>
  );
}
