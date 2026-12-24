import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { ToneBadge } from '@/components/ToneBadge';
import { MenuContent } from '@/components/Menu';
import { DropdownLabel, DropdownMenu, DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import type { ContextVisibilityEntry } from '@/lib/types';
import type { TrackerWorkstream } from '@/lib/workstreams-api';

/** Files a workstream under a context, or under its workspace's own with null. Settles once saved or refused. */
export type AssignContext = (row: TrackerWorkstream, contextId: string | null) => Promise<void>;

/** The context a workstream belongs to, as a badge that opens the list of contexts to move it to. */
export function ContextPicker({ row, contexts, onAssign }: {
  row: TrackerWorkstream; contexts: readonly ContextVisibilityEntry[]; onAssign: AssignContext;
}) {
  /** The choice being saved. It shows at once and gives way to the server's answer. */
  const [pending, setPending] = useState<string>();
  const index = contexts.findIndex(context => context.contextId === (pending ?? row.contextId));
  const label = contexts[index]?.label ?? row.contextLabel;
  if (contexts.length < 2) {
    return <ToneBadge className="border border-hairline-strong" style={{ backgroundColor: 'var(--surface)' }}>{label}</ToneBadge>;
  }

  const own = contexts.find(context => context.workspaceIds.includes(row.workspaceId))?.contextId;
  async function pick(contextId: string) {
    if (pending !== undefined || contextId === row.contextId) return;
    setPending(contextId);
    await onAssign(row, contextId === own ? null : contextId);
    setPending(undefined);
  }

  return (
    // The menu opens in a portal, and React still passes its clicks up through the row.
    <span className="relative inline-flex min-w-0" onClick={e => e.stopPropagation()}>
      <DropdownMenu size="compact">
        <DropdownTrigger
          render={
            <button
              type="button"
              data-context-picker
              aria-label={'Workspace: ' + label}
              aria-busy={pending !== undefined || undefined}
              className="relative inline-flex h-5 min-w-0 cursor-pointer items-center gap-1 rounded-lg border border-hairline-strong bg-surface pr-1.5 pl-2 text-[11px] leading-[14px] font-medium text-ink-secondary transition-colors duration-100 after:absolute after:-inset-x-1 after:-inset-y-2.5 pointer-coarse:after:-inset-y-[13px] hover:border-brand hover:text-ink data-[state=open]:border-brand data-[state=open]:text-ink"
            >
              <span className="truncate">{label}</span>
              <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden />
            </button>
          }
        />
        <MenuContent className="w-60" collisionPadding={12} checkedIndex={index < 0 ? undefined : index}>
          <DropdownLabel>Workspace</DropdownLabel>
          {contexts.map((context, i) => (
            <MenuItem
              key={context.contextId}
              index={i}
              label={context.label + (context.contextId === own ? ' (default)' : '') + (context.hidden ? ' (hidden)' : '')}
              checked={i === index}
              onSelect={() => void pick(context.contextId)}
            />
          ))}
        </MenuContent>
      </DropdownMenu>
    </span>
  );
}
