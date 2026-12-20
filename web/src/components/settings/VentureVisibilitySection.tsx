import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Eye, RefreshCw } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { omit } from '@/lib/omit';
import type { DashboardSnapshot, VentureVisibilityEntry, VentureVisibilityState } from '@/lib/types';
import { cn } from '@/lib/utils';
import { isVisibilityApplied, visibilityApi, type VentureVisibilityUpdate } from '@/lib/visibility-api';

interface Save {
  change: VentureVisibilityUpdate;
  /** What the change does, worded to follow "Could not". */
  action: string;
}

function facts({ workspaceIds, activeItemCount }: VentureVisibilityEntry): string {
  return [
    workspaceIds.length > 1 && `${workspaceIds.length} workspaces`,
    activeItemCount > 0 && `${activeItemCount} waiting`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Shows or hides each configured venture. The server filters, so one save updates every open tab. */
export function VentureVisibilitySection({
  visibility,
  onSnapshot,
}: {
  visibility?: VentureVisibilityState;
  onSnapshot: (snap: DashboardSnapshot) => void;
}) {
  /** Choices still being saved, by venture. They show at once and give way to the server's answer. */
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

  if (!visibility?.ventures.length) return null;
  const ventures = visibility.ventures.map((venture) => ({
    ...venture,
    hidden: pending[venture.ventureId] ?? venture.hidden,
  }));

  const save = async ({ change, action }: Save) => {
    const next: Record<string, boolean> =
      'ventureId' in change
        ? { [change.ventureId]: change.hidden }
        : Object.fromEntries(ventures.map(({ ventureId: id }) => [id, change.hiddenVentureIds.includes(id)]));
    const ids = Object.keys(next);
    if (ids.some((id) => saving.current.has(id))) return;
    for (const id of ids) saving.current.add(id);
    setFailure(null);
    setPending((current) => ({ ...current, ...next }));
    try {
      onSnapshot((await visibilityApi.update(change)).snapshot);
    } catch (err) {
      // An answer can get lost after the change was saved, so ask the server before reporting a failure.
      const rejected = err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408;
      const latest = rejected ? null : await api.getSnapshot().catch(() => null);
      if (latest) onSnapshot(latest);
      if (!isVisibilityApplied(change, latest?.ventureVisibility)) {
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
      aria-labelledby="venture-visibility-title"
      data-venture-visibility
      className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]"
    >
      <div className="flex items-start justify-between gap-4 px-5 py-4">
        <div className="min-w-0">
          <h2
            id="venture-visibility-title"
            className="text-[14px] leading-[20px] text-[var(--ink)]"
            style={{ fontVariationSettings: '"wght" 600' }}
          >
            Venture visibility
          </h2>
          <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
            Choose which ventures appear in the app. Hidden ventures keep syncing and running in the
            background.
          </p>
        </div>
        {ventures.some((venture) => venture.hidden) && (
          <Button
            type="button"
            size="compact"
            variant="secondary"
            leadingIcon={Eye}
            data-show-all-ventures
            className="shrink-0"
            onClick={() => void save({ change: { hiddenVentureIds: [] }, action: 'show all ventures' })}
          >
            Show all
          </Button>
        )}
      </div>

      {failure && (
        <div
          role="alert"
          data-venture-error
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
            data-retry-venture
            onClick={() => void save(failure)}
          >
            Retry
          </Button>
        </div>
      )}

      <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
        {ventures.map((venture) => (
          <li
            key={venture.ventureId}
            data-venture={venture.ventureId}
            className="flex items-center justify-between gap-4 px-5 py-3.5"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3
                  className="text-[13.5px] leading-[20px] text-[var(--ink)] [overflow-wrap:anywhere]"
                  style={{ fontVariationSettings: '"wght" 560' }}
                >
                  {venture.label}
                </h3>
                {venture.hidden && <ToneBadge data-venture-hidden>Hidden · syncing in background</ToneBadge>}
              </div>
              {venture.description && (
                <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">
                  {venture.description}
                </p>
              )}
              {facts(venture) && (
                <p className="mt-0.5 text-[11.5px] leading-[16px] tabular-nums text-[var(--ink-tertiary)]">
                  {facts(venture)}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2.5">
              <span aria-hidden className="text-[12px] leading-[18px] text-[var(--ink-secondary)]">
                {venture.hidden ? 'Hidden' : 'Visible'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={!venture.hidden}
                aria-label={`Show ${venture.label}`}
                aria-busy={venture.ventureId in pending || undefined}
                data-venture-toggle={venture.ventureId}
                onClick={() =>
                  void save({
                    change: { ventureId: venture.ventureId, hidden: !venture.hidden },
                    action: `${venture.hidden ? 'show' : 'hide'} ${venture.label}`,
                  })
                }
                className={cn(
                  'relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border p-0.5 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]',
                  venture.hidden
                    ? 'border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
                    : 'border-[var(--brand)] bg-[var(--brand)]'
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'block size-4.5 rounded-full bg-[var(--surface-raised)] shadow-xs transition-transform duration-150',
                    !venture.hidden && 'translate-x-4'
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
