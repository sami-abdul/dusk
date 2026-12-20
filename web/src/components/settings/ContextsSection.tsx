import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Eye, RefreshCw } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { contextsApi, isVisibilityApplied } from '@/lib/contexts-api';
import { omit } from '@/lib/omit';
import type {
  ContextVisibilityEntry, ContextVisibilityState, ContextVisibilityUpdate, DashboardSnapshot,
} from '@/lib/types';
import { cn } from '@/lib/utils';

interface Save {
  change: ContextVisibilityUpdate;
  /** What the change does, worded to follow "Could not". */
  action: string;
}

function facts({ workspaceIds, activeItemCount }: ContextVisibilityEntry): string {
  return [
    workspaceIds.length > 1 && `${workspaceIds.length} workspaces`,
    activeItemCount > 0 && `${activeItemCount} waiting`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Shows or hides each configured context. The server filters, so one save updates every open tab. */
export function ContextsSection({
  visibility,
  onSnapshot,
}: {
  visibility?: ContextVisibilityState;
  onSnapshot: (snap: DashboardSnapshot) => void;
}) {
  /** Choices still being saved, by context. They show at once and give way to the server's answer. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [failure, setFailure] = useState<(Save & { message: string }) | null>(null);
  const saving = useRef(new Set<string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (!visibility?.contexts.length) return null;
  const contexts = visibility.contexts.map((context) => ({
    ...context,
    hidden: pending[context.contextId] ?? context.hidden,
  }));

  const save = async ({ change, action }: Save) => {
    const next: Record<string, boolean> =
      'contextId' in change
        ? { [change.contextId]: change.hidden }
        : Object.fromEntries(contexts.map(({ contextId: id }) => [id, change.hiddenContextIds.includes(id)]));
    const ids = Object.keys(next);
    if (ids.some((id) => saving.current.has(id))) return;
    for (const id of ids) saving.current.add(id);
    setFailure(null);
    setPending((current) => ({ ...current, ...next }));
    try {
      onSnapshot((await contextsApi.update(change)).snapshot);
    } catch (err) {
      // An answer can get lost after the change was saved, so ask the server before reporting a failure.
      const rejected = err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408;
      const latest = rejected ? null : await api.getSnapshot().catch(() => null);
      if (latest) onSnapshot(latest);
      if (!isVisibilityApplied(change, latest?.contextVisibility)) {
        const message = `Could not ${action}. ${err instanceof Error ? err.message : 'Server unavailable'}`;
        if (mounted.current) setFailure({ change, action, message });
        else toast.error(message);
      }
    } finally {
      for (const id of ids) saving.current.delete(id);
      setPending((current) => omit(current, ids));
    }
  };

  return (
    <section
      aria-labelledby="contexts-title"
      data-context-visibility
      className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5 py-4">
        <div className="min-w-0 flex-[1_1_16rem]">
          <h2
            id="contexts-title"
            className="text-[14px] leading-[20px] text-[var(--ink)]"
            style={{ fontVariationSettings: '"wght" 600' }}
          >
            Contexts
          </h2>
          <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
            Choose which work contexts appear in the app. Hidden contexts keep syncing and running in the
            background.
          </p>
        </div>
        {contexts.some((context) => context.hidden) && (
          <Button
            type="button"
            size="compact"
            variant="secondary"
            leadingIcon={Eye}
            data-show-all-contexts
            className="shrink-0"
            onClick={() => void save({ change: { hiddenContextIds: [] }, action: 'show all contexts' })}
          >
            Show all contexts
          </Button>
        )}
      </div>

      {failure && (
        <div
          role="alert"
          data-context-error
          className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-5 py-3 text-[12.5px] leading-[18px] text-[var(--u-urgent-ink)]"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            {failure.message}
          </span>
          <Button
            type="button"
            size="compact"
            variant="secondary"
            leadingIcon={RefreshCw}
            data-retry-context
            onClick={() => void save(failure)}
          >
            Retry
          </Button>
        </div>
      )}

      <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
        {contexts.map((context) => (
          <li
            key={context.contextId}
            data-context={context.contextId}
            className="flex items-center justify-between gap-4 px-5 py-3.5"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3
                  className="text-[13.5px] leading-[20px] text-[var(--ink)] [overflow-wrap:anywhere]"
                  style={{ fontVariationSettings: '"wght" 560' }}
                >
                  {context.label}
                </h3>
                {context.hidden && <ToneBadge data-context-hidden>Hidden · syncing in background</ToneBadge>}
              </div>
              {context.description && (
                <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                  {context.description}
                </p>
              )}
              {facts(context) && (
                <p className="mt-0.5 text-[11.5px] leading-[16px] tabular-nums text-[var(--ink-tertiary)]">
                  {facts(context)}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2.5">
              <span aria-hidden className="text-[12px] leading-[18px] text-[var(--ink-secondary)]">
                {context.hidden ? 'Hidden' : 'Visible'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={!context.hidden}
                aria-label={`Show ${context.label}`}
                aria-busy={context.contextId in pending || undefined}
                data-context-toggle={context.contextId}
                onClick={() =>
                  void save({
                    change: { contextId: context.contextId, hidden: !context.hidden },
                    action: `${context.hidden ? 'show' : 'hide'} ${context.label}`,
                  })
                }
                className={cn(
                  'relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border p-0.5 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]',
                  context.hidden
                    ? 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
                    : 'border-[var(--brand)] bg-[var(--brand)]'
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'block size-4.5 rounded-full bg-[var(--surface-raised)] shadow-xs transition-transform duration-150',
                    !context.hidden && 'translate-x-4'
                  )}
                />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
