import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Stands in for Needs you and Comms while every workspace is hidden. Workstreams has groups of its own, and lists the hidden ones. */
export function AllContextsHidden({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <div
      data-all-contexts-hidden
      className="flex h-full flex-col items-center justify-center px-6 py-12 text-center"
    >
      <div className="mb-4 flex size-11 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
        <EyeOff className="size-5" aria-hidden />
      </div>
      <h2 className="text-[19px] leading-[26px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
        All workspaces are hidden
      </h2>
      <p className="mt-1 mb-4 max-w-xs text-[13px] leading-[19px] text-[var(--ink-secondary)]">
        They stay up to date meanwhile. Show one to see its work here.
      </p>
      <Button type="button" variant="primary" leadingIcon={Eye} onClick={onOpenSettings}>
        Choose what to show
      </Button>
    </div>
  );
}
