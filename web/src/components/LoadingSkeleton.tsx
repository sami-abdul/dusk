import { useCallback, useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { Loader2, RefreshCw } from 'lucide-react';
import { isInsideT3 } from '@/lib/inside-t3';
import { cn } from '@/lib/utils';
import { PANEL_COLUMN, keptPanelWidth } from '@/lib/work-panel-width';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const PENDING_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getPendingFocusables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(PENDING_FOCUSABLE_SELECTOR)).filter(
    (el) => {
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
      if (el.closest('[hidden], [inert]')) return false;
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return true;
    }
  );
}

export interface PendingModalOverlayProps {
  view: 'overlay' | 'modal' | 'drawer';
  label?: string;
  onCancel: () => void;
  className?: string;
  dialogClassName?: string;
  children: ReactNode | ((ctx: { cancel: () => void }) => ReactNode);
}

/**
 * Interactive focus-trapping loading modal for lazy overlay/drawer/modal `<Suspense>` fallbacks.
 * Captures DOM focus synchronously in `useLayoutEffect` so typing or pressing `Enter` while a
 * chunk downloads can never leak into a background composer, and intercepts `Escape` (capture
 * phase), Cancel clicks, and backdrop clicks to abort opening and restore focus cleanly.
 */
export function PendingModalOverlay({
  view,
  label,
  onCancel,
  className,
  dialogClassName,
  children,
}: PendingModalOverlayProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const cancelledRef = useRef(false);
  const dialogLabel = `Loading ${label ?? VIEW_LABELS[view]}`;

  const triggerCancel = useCallback(() => {
    if (cancelledRef.current) return;
    cancelledRef.current = true;
    const target = previouslyFocusedRef.current;
    onCancelRef.current();
    if (
      target &&
      typeof document !== 'undefined' &&
      document.contains(target) &&
      !target.closest('[inert]')
    ) {
      target.focus();
    }
  }, []);

  useIsoLayoutEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const dialog = dialogRef.current;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement &&
      (!dialog || !dialog.contains(active))
    ) {
      previouslyFocusedRef.current = active;
    }
    cancelledRef.current = false;
    dialog?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      const container = dialogRef.current;
      if (!container) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') {
          event.stopImmediatePropagation();
        }
        triggerCancel();
        return;
      }

      if (event.key === 'Tab') {
        const focusables = getPendingFocusables(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (event.shiftKey) {
          if (!current || !container.contains(current) || current === first || current === container) {
            event.preventDefault();
            last.focus();
          }
        } else if (!current || !container.contains(current) || current === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }

      const targetNode = event.target instanceof Node ? event.target : null;
      const insideDialog = Boolean(targetNode && container.contains(targetNode));
      if (!insideDialog) {
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') {
          event.stopImmediatePropagation();
        }
        container.focus({ preventScroll: true });
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (cancelledRef.current) {
        const target = previouslyFocusedRef.current;
        if (target && document.contains(target) && !target.closest('[inert]')) {
          target.focus();
        }
      }
    };
  }, [triggerCancel]);

  return (
    <div
      data-loading-skeleton={`view-${view}`}
      data-pending-dialog={view}
      onClick={(event) => {
        if (event.target === event.currentTarget) triggerCancel();
      }}
      className={className}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy="true"
        aria-label={dialogLabel}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className={cn('outline-none', dialogClassName)}
      >
        <span role="status" aria-live="polite" className="sr-only">
          {dialogLabel}
        </span>
        {typeof children === 'function' ? children({ cancel: triggerCancel }) : children}
      </div>
    </div>
  );
}

export function SkeletonBone({
  className,
  style,
}: {
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden="true"
      data-skeleton-bone
      style={style}
      className={cn('ci-skeleton block rounded-md', className)}
    />
  );
}

const SPINNER_SIZES = {
  xs: 'size-3',
  sm: 'size-3.5',
  md: 'size-4',
  lg: 'size-5',
} as const;

const SPINNER_TONES = {
  muted: 'text-[var(--ink-tertiary)]',
  brand: 'text-[var(--brand-ink)]',
  inherit: 'text-current',
} as const;

export interface LoadingSpinnerProps {
  size?: keyof typeof SPINNER_SIZES;
  tone?: keyof typeof SPINNER_TONES;
  /** Optional visible text beside the spinner. */
  label?: string;
  /** Screen-reader status when `label` is omitted. */
  srLabel?: string;
  /** Centers the spinner inside its container. */
  centered?: boolean;
  className?: string;
}

/**
 * Accessible inline or centered loading indicator.
 * Respects `prefers-reduced-motion` via `motion-safe:animate-spin`.
 */
export function LoadingSpinner({
  size = 'sm',
  tone = 'muted',
  label,
  srLabel = 'Loading',
  centered = false,
  className,
}: LoadingSpinnerProps) {
  return (
    <span
      role="status"
      aria-live="polite"
      data-loading-spinner
      className={cn(
        centered
          ? 'flex w-full items-center justify-center gap-2 py-4 text-[12.5px] text-[var(--ink-tertiary)]'
          : 'inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-tertiary)]',
        className
      )}
    >
      <Loader2
        aria-hidden="true"
        className={cn('shrink-0 motion-safe:animate-spin', SPINNER_SIZES[size], SPINNER_TONES[tone])}
      />
      {label ? (
        <span>{label}</span>
      ) : (
        <span className="sr-only">{srLabel}</span>
      )}
    </span>
  );
}

function QueueRowSkeleton({ index }: { index: number }) {
  const titleWidths = ['78%', '64%', '86%', '70%', '82%'];
  const sourceWidths = ['38%', '46%', '32%', '52%', '40%'];
  return (
    <div
      data-skeleton-row
      className={cn(
        'flex gap-2.5 rounded-xl px-2.5 py-2.5',
        index === 0 && 'bg-[var(--surface-subtle)]/75 ring-1 ring-inset ring-[var(--hairline)]'
      )}
    >
      <div className="flex h-[19px] w-4 shrink-0 items-end justify-center gap-[2px] pb-0.5">
        <SkeletonBone className="h-1.5 w-[2.5px] rounded-full" />
        <SkeletonBone className="h-2.5 w-[2.5px] rounded-full" />
        <SkeletonBone className="h-3 w-[2.5px] rounded-full" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <SkeletonBone className="h-3" style={{ width: sourceWidths[index % sourceWidths.length] }} />
          <SkeletonBone className="h-2.5 w-8 shrink-0" />
        </div>
        <SkeletonBone className="h-3.5" style={{ width: titleWidths[index % titleWidths.length] }} />
        <div className="mt-0.5 flex items-center gap-1.5">
          <SkeletonBone className="h-4 w-14 rounded-full" />
          {index % 2 === 0 && <SkeletonBone className="h-4 w-20 rounded-full" />}
        </div>
      </div>
    </div>
  );
}

/** A row of the Workstreams list before it comes, wide or narrow like the row itself. */
export function WorkRowBones() {
  return (
    <div className="flex h-[53px] gap-3 px-3 pt-3 @max-[600px]/work-list:h-[79px] @max-[600px]/work-list:gap-2.5 @max-[600px]/work-list:px-2.5">
      <SkeletonBone className="size-[15px] shrink-0 rounded-full" />
      <div className="flex min-w-0 flex-1 gap-3 pt-0.5 @max-[880px]/work-list:flex-col @max-[880px]/work-list:gap-2.5">
        <div className="w-[178px] shrink-0"><SkeletonBone className="h-3 w-3/5" /></div>
        <div className="min-w-0 flex-1 space-y-2">
          <SkeletonBone className="h-3 w-3/5 @max-[600px]/work-list:w-5/6" />
          <SkeletonBone className="h-2.5 w-2/5 @max-[880px]/work-list:hidden @max-[600px]/work-list:block" />
        </div>
      </div>
      {/* When it needs the person next */}
      <div className="w-[176px] shrink-0 space-y-2 pt-0.5 @max-[600px]/work-list:hidden">
        <SkeletonBone className="h-3 w-3/5" />
        <SkeletonBone className="h-2.5 w-4/5" />
      </div>
    </div>
  );
}

function SplitDetailSkeleton() {
  return (
    <section
      data-skeleton-detail
      className="hidden min-h-0 min-w-0 flex-1 flex-col lg:flex"
    >
      {/* 48px card header */}
      <div
        data-skeleton-header
        className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--hairline)] px-5"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <SkeletonBone className="h-3.5 w-52 max-w-[60%]" />
          <SkeletonBone className="h-2.5 w-36 max-w-[45%]" />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SkeletonBone className="h-7 w-16 rounded-lg" />
          <SkeletonBone className="h-7 w-16 rounded-lg" />
          <SkeletonBone className="h-7 w-16 rounded-lg" />
        </div>
      </div>

      {/* Conversation body */}
      <div className="min-h-0 flex-1 overflow-hidden px-5 py-4">
        <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3">
          <div className="flex justify-center py-1">
            <SkeletonBone className="h-5 w-20 rounded-full" />
          </div>
          {/* Ask card skeleton */}
          <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface-raised)] p-4">
            <div className="mb-2.5 flex items-center gap-2">
              <SkeletonBone className="h-4 w-16 rounded-full" />
              <SkeletonBone className="h-3 w-28" />
            </div>
            <div className="space-y-2">
              <SkeletonBone className="h-3.5 w-[92%]" />
              <SkeletonBone className="h-3.5 w-[78%]" />
              <SkeletonBone className="h-3.5 w-[56%]" />
            </div>
          </div>
          <TimelineBubbles count={2} />
        </div>
      </div>

      {/* Docked reply composer skeleton */}
      <div className="shrink-0 border-t border-[var(--hairline)] bg-[var(--surface)] px-5 py-3">
        <div className="mx-auto w-full max-w-[820px] rounded-2xl border border-[var(--hairline)] bg-[var(--surface-subtle)] p-3">
          <SkeletonBone className="h-4 w-48" />
          <div className="mt-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <SkeletonBone className="h-7 w-7 rounded-full" />
              <SkeletonBone className="h-7 w-24 rounded-full" />
              <SkeletonBone className="h-7 w-20 rounded-full" />
            </div>
            <SkeletonBone className="h-7 w-16 rounded-lg" />
          </div>
        </div>
      </div>
    </section>
  );
}

export interface AppBootSkeletonProps {
  className?: string;
  stalled?: boolean;
  onRetry?: () => void;
}

/**
 * Full-canvas skeleton for initial app bootstrap while the first live snapshot loads.
 * Renders queue/rail placeholders alongside a structured header, conversation card, and composer dock.
 * When initial bootstrap stalls past the bounded timeout, surfaces a calm notice and Retry button
 * while continuing to listen for a valid HTTP or SSE snapshot.
 */
export function AppBootSkeleton({ className, stalled = false, onRetry }: AppBootSkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-loading-skeleton="app-boot"
      data-boot-stalled={stalled ? 'true' : undefined}
      className={cn('flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--surface)]', className)}
    >
      <span className="sr-only">
        {stalled
          ? `Still connecting to ${BRAND.name}. You can retry the connection.`
          : `Loading ${BRAND.name}`}
      </span>

      {stalled && (
        <div
          data-boot-stall-banner
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] bg-[var(--surface-subtle)] px-4 py-2.5 text-[12.5px] text-[var(--ink-secondary)]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Loader2
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin"
            />
            <span>{`Still connecting to ${BRAND.name}. This is taking longer than usual.`}</span>
          </div>
          {onRetry && (
            <button
              type="button"
              data-retry-connection
              onClick={onRetry}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface)] px-3 py-1 text-xs font-medium text-[var(--ink)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              Retry connection
            </button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left queue rail placeholder */}
        <div
          data-skeleton-rail
          className="flex min-h-0 w-full shrink-0 flex-col border-r border-[var(--hairline)] lg:w-[348px]"
        >
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--hairline)] px-3.5">
            <div className="flex items-center gap-1.5">
              <SkeletonBone className="h-6 w-14 rounded-lg" />
              <SkeletonBone className="h-6 w-14 rounded-lg" />
              <SkeletonBone className="h-6 w-14 rounded-lg" />
            </div>
            <SkeletonBone className="h-6 w-12 rounded-lg" />
          </div>
          <div className="px-3 pt-2.5 pb-1.5">
            <SkeletonBone className="h-8 w-full rounded-lg" />
          </div>
          <div data-skeleton-list className="flex-1 space-y-1.5 overflow-hidden px-2.5 py-2">
            <SkeletonBone className="mx-1.5 mb-2 h-3 w-20" />
            {[0, 1, 2, 3, 4].map((i) => (
              <QueueRowSkeleton key={i} index={i} />
            ))}
          </div>
        </div>

        <SplitDetailSkeleton />
      </div>
    </div>
  );
}

function TimelineBubbles({
  count = 3,
  compact = false,
}: {
  count?: number;
  compact?: boolean;
}) {
  const items = Array.from({ length: count }, (_, i) => i);
  return (
    <div className={cn('flex flex-col', compact ? 'gap-2' : 'gap-2.5')}>
      {items.map((i) => {
        const isOut = i % 2 === 1;
        return (
          <div
            key={i}
            data-skeleton-bubble={isOut ? 'out' : 'in'}
            className={cn(
              'flex items-end gap-2',
              isOut ? 'justify-end pl-8' : 'justify-start pr-8'
            )}
          >
            {!isOut && (
              <SkeletonBone className={cn('shrink-0 rounded-full', compact ? 'size-5' : 'size-6')} />
            )}
            <div
              style={{
                borderRadius: isOut ? '18px 18px 5px 18px' : '18px 18px 18px 5px',
              }}
              className={cn(
                'min-w-0 border',
                compact ? 'px-3 py-2' : 'px-3.5 py-2.5',
                isOut
                  ? 'w-[min(100%,300px)] border-[var(--bubble-out-edge)] bg-[var(--bubble-out)]'
                  : 'w-[min(100%,420px)] border-transparent bg-[var(--bubble-in)]'
              )}
            >
              <div className="space-y-1.5">
                <SkeletonBone className={cn(compact ? 'h-2.5' : 'h-3', isOut ? 'w-[86%]' : 'w-[92%]')} />
                <SkeletonBone className={cn(compact ? 'h-2.5' : 'h-3', isOut ? 'w-[58%]' : 'w-[74%]')} />
                {!isOut && !compact && <SkeletonBone className="h-3 w-[48%]" />}
              </div>
              <div className="mt-2 flex justify-end">
                <SkeletonBone className="h-2 w-10 rounded-full" />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface TimelineSkeletonProps {
  count?: number;
  compact?: boolean;
  label?: string;
  className?: string;
}

/**
 * Animated alternating incoming/outgoing chat-bubble skeleton for thread history loading.
 */
export function TimelineSkeleton({
  count = 3,
  compact = false,
  label = 'Loading conversation history',
  className,
}: TimelineSkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-loading-skeleton="timeline"
      className={cn(compact ? 'py-2' : 'px-1 py-2', className)}
    >
      <span className="sr-only">{label}</span>
      <TimelineBubbles count={count} compact={compact} />
    </div>
  );
}

export interface SettingsSkeletonProps {
  includeBottomCards?: boolean;
  className?: string;
}

/**
 * Structured settings card skeletons matching AutomationSettingsView.
 */
export function SettingsSkeleton({
  includeBottomCards = false,
  className,
}: SettingsSkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-loading-skeleton="settings"
      className={cn('space-y-6', className)}
    >
      <span className="sr-only">Loading settings</span>

      {/* Master controls card */}
      <section className="divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
        <div className="flex items-center justify-between gap-4 px-5 py-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center gap-2">
              <SkeletonBone className="h-4 w-40" />
              <SkeletonBone className="h-4 w-14 rounded-full" />
            </div>
            <SkeletonBone className="h-3 w-72 max-w-[85%]" />
          </div>
          <SkeletonBone className="h-6 w-11 shrink-0 rounded-full" />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="min-w-0 flex-1 space-y-2">
            <SkeletonBone className="h-3.5 w-36" />
            <SkeletonBone className="h-3 w-64 max-w-[85%]" />
          </div>
          <SkeletonBone className="h-9 w-56 max-w-full rounded-xl" />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="min-w-0 flex-1 space-y-2">
            <SkeletonBone className="h-3.5 w-32" />
            <SkeletonBone className="h-3 w-52 max-w-[80%]" />
          </div>
          <div className="flex items-center gap-1.5">
            <SkeletonBone className="h-7 w-14 rounded-lg" />
            <SkeletonBone className="h-7 w-14 rounded-lg" />
            <SkeletonBone className="h-7 w-14 rounded-lg" />
          </div>
        </div>
      </section>

      {/* What tidying does */}
      <section className="divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
        <div className="flex items-center justify-between px-5 py-3.5">
          <SkeletonBone className="h-3.5 w-36" />
          <SkeletonBone className="h-4 w-20 rounded-full" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center justify-between gap-4 px-5 py-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2">
                <SkeletonBone className="h-3.5 w-44" />
                <SkeletonBone className="h-4 w-16 rounded-full" />
              </div>
              <SkeletonBone className="h-3 w-80 max-w-[90%]" />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <SkeletonBone className="h-7 w-16 rounded-lg" />
              <SkeletonBone className="h-6 w-11 rounded-full" />
            </div>
          </div>
        ))}
      </section>

      {includeBottomCards && (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="space-y-3 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-4"
            >
              <div className="flex items-center gap-2">
                <SkeletonBone className="size-4 rounded" />
                <SkeletonBone className="h-4 w-36" />
              </div>
              <SkeletonBone className="h-3 w-[88%]" />
              <SkeletonBone className="h-3 w-[68%]" />
              <div className="flex items-center gap-2 pt-1">
                <SkeletonBone className="h-8 w-28 rounded-xl" />
                <SkeletonBone className="h-8 w-24 rounded-xl" />
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

export type SkeletonView =
  | 'inbox'
  | 'workstreams'
  | 'comms'
  | 'health'
  | 'settings'
  | 'overlay'
  | 'modal'
  | 'drawer';

const VIEW_LABELS: Record<SkeletonView, string> = {
  inbox: 'Needs you',
  workstreams: 'Workstreams',
  comms: 'Comms',
  health: 'Health',
  settings: 'Settings',
  overlay: 'Dialog',
  modal: 'Dialog',
  drawer: 'Activity drawer',
};

/**
 * Layout-matched skeleton for lazy view and overlay `<Suspense>` transitions.
 */
export function ViewSkeleton({
  view,
  label,
  onCancel,
  className,
}: {
  view: SkeletonView;
  label?: string;
  onCancel?: () => void;
  className?: string;
}) {
  const srText = `Loading ${label ?? VIEW_LABELS[view]}`;

  if (view === 'inbox') {
    return <AppBootSkeleton className={className} />;
  }

  if (view === 'comms') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="view-comms"
        className={cn('flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--surface)]', className)}
      >
        <span className="sr-only">{srText}</span>
        <div className="flex h-[84px] shrink-0 flex-col justify-center gap-2.5 px-4 lg:h-[52px] lg:flex-row lg:items-center lg:justify-start lg:gap-5 lg:border-b lg:border-[var(--hairline)] lg:px-5">
          <SkeletonBone className="h-4 w-16" />
          <div className="flex items-center gap-1.5">
            <SkeletonBone className="h-7 w-28 rounded-lg" />
            <SkeletonBone className="h-7 w-16 rounded-lg" />
            <SkeletonBone className="h-7 w-12 rounded-lg" />
          </div>
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 w-full shrink-0 flex-col lg:w-[clamp(276px,25%,340px)] lg:border-r lg:border-[var(--hairline)]">
            <div className="px-3 pt-3">
              <SkeletonBone className="h-8 w-full rounded-lg max-md:h-11 pointer-coarse:h-11" />
              <div className="flex h-10 items-center justify-between px-1 max-md:h-11 pointer-coarse:h-11">
                <SkeletonBone className="h-3.5 w-14" />
                <SkeletonBone className="h-3.5 w-16" />
              </div>
            </div>
            <div className="flex-1 overflow-hidden px-2">
              {[132, 96, 148, 112, 84, 124, 104].map((width, i) => (
                <div key={i} className="flex h-[54px] items-center gap-2.5 pr-2.5 pl-2">
                  <SkeletonBone className="size-8 shrink-0 rounded-full" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <SkeletonBone className="h-3.5" style={{ width }} />
                      <SkeletonBone className="h-2.5 w-14" />
                    </div>
                    <SkeletonBone className="h-3 w-[88%]" />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <SplitDetailSkeleton />
          <div className={cn('hidden w-[clamp(272px,26%,340px)] shrink-0 flex-col gap-5 border-l border-[var(--hairline)] px-5 pt-5', isInsideT3() ? 'xl:flex' : 'min-[1280px]:flex')}>
            <div className="space-y-2">
              <SkeletonBone className="h-4 w-32" />
              <SkeletonBone className="h-3 w-[80%]" />
            </div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="space-y-2">
                <SkeletonBone className="h-3 w-24" />
                <SkeletonBone className="h-3.5 w-[92%]" />
                <SkeletonBone className="h-3.5 w-[64%]" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (view === 'workstreams') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="view-workstreams"
        className={cn('flex h-full flex-col overflow-hidden', className)}
      >
        <span className="sr-only">{srText}</span>
        <div className="flex shrink-0 flex-col gap-2 px-4 pt-3 pb-1 lg:h-[52px] lg:flex-row lg:items-center lg:gap-4 lg:border-b lg:border-[var(--hairline)] lg:px-5 lg:py-0">
          <div className="flex h-7 items-center justify-between lg:contents">
            <SkeletonBone className="h-4 w-28" />
            <SkeletonBone className="h-3.5 w-24 lg:order-3" />
          </div>
          <div className="flex gap-2 max-lg:h-9 max-lg:items-center lg:flex-1">
            {['w-12', 'w-24', 'w-20', 'w-20'].map((width, i) => <SkeletonBone key={i} className={cn('h-7 rounded-lg', width)} />)}
          </div>
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="@container/work-list min-w-0 flex-1 px-2.5 max-md:px-1.5">
            <SkeletonBone className="mt-2.5 h-9 rounded-[10px] max-md:mx-0.5 max-md:h-[56px]" />
            {[4, 3, 3].map((rows, group) => (
              <div key={group} className="pt-3.5">
                <div className="flex h-[30px] items-center px-3"><SkeletonBone className="h-3 w-24" /></div>
                {Array.from({ length: rows }, (_, i) => <WorkRowBones key={i} />)}
              </div>
            ))}
          </div>
          <div className={cn('hidden shrink-0 space-y-3 border-l border-[var(--hairline)] px-5 pt-4', isInsideT3() ? 'xl:block' : 'min-[1280px]:block', PANEL_COLUMN)} style={{ width: keptPanelWidth() ?? undefined }}>
            <SkeletonBone className="h-4 w-32" />
            <SkeletonBone className="h-3 w-4/5" />
            <SkeletonBone className="h-14 w-full rounded-xl" />
            {[0, 1, 2, 3].map((i) => <SkeletonBone key={i} className="h-3" style={{ width: `${78 - i * 9}%` }} />)}
          </div>
        </div>
      </div>
    );
  }

  if (view === 'health') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="view-health"
        className={cn('h-full overflow-hidden px-5 py-6 sm:px-8', className)}
      >
        <span className="sr-only">{srText}</span>
        <div className="mx-auto max-w-4xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] pb-4">
            <div className="space-y-1.5">
              <SkeletonBone className="h-7 w-24" />
              <SkeletonBone className="h-3 w-36" />
            </div>
            <div className="flex items-center gap-2">
              <SkeletonBone className="h-7 w-20 rounded-lg" />
              <SkeletonBone className="h-7 w-16 rounded-lg" />
              <SkeletonBone className="h-7 w-16 rounded-lg" />
            </div>
          </div>

          <div className="flex items-center gap-3.5 rounded-2xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-5 py-4">
            <SkeletonBone className="size-5 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <SkeletonBone className="h-4 w-44" />
              <SkeletonBone className="h-3 w-72 max-w-[90%]" />
            </div>
          </div>

          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="flex items-center justify-between rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] px-4 py-3.5"
              >
                <div className="flex items-center gap-2.5">
                  <SkeletonBone className="size-4 rounded" />
                  <SkeletonBone className="h-4 w-48" />
                </div>
                <SkeletonBone className="size-4 rounded" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (view === 'settings') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="view-settings"
        className={cn('h-full overflow-hidden px-5 py-6 sm:px-8', className)}
      >
        <span className="sr-only">{srText}</span>
        <div className="mx-auto max-w-4xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hairline)] pb-4">
            <div className="space-y-1.5">
              <SkeletonBone className="h-7 w-28" />
              <SkeletonBone className="h-3 w-80 max-w-[90%]" />
            </div>
            <div className="flex items-center gap-2">
              <SkeletonBone className="h-7 w-24 rounded-lg" />
              <SkeletonBone className="h-7 w-24 rounded-lg" />
            </div>
          </div>
          <SettingsSkeleton includeBottomCards />
        </div>
      </div>
    );
  }

  if (view === 'drawer') {
    const renderDrawerContent = (cancel?: () => void) => (
      <>
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] px-5 py-4">
          <div className="flex items-center gap-2">
            <Loader2
              aria-hidden="true"
              className="size-4 text-[var(--brand-ink)] motion-safe:animate-spin"
            />
            <SkeletonBone className="h-5 w-32" />
          </div>
          {cancel ? (
            <button
              type="button"
              data-pending-dialog-cancel
              onClick={cancel}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
            >
              Cancel
            </button>
          ) : (
            <SkeletonBone className="size-7 rounded-lg" />
          )}
        </div>
        <div className="space-y-3 p-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="flex items-start gap-3 rounded-xl border border-[var(--hairline)] px-4 py-3"
            >
              <SkeletonBone className="mt-0.5 size-7 shrink-0 rounded-lg" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <SkeletonBone className="h-3.5 w-[78%]" />
                <SkeletonBone className="h-3 w-[56%]" />
              </div>
            </div>
          ))}
        </div>
      </>
    );

    if (onCancel) {
      return (
        <PendingModalOverlay
          view="drawer"
          label={label}
          onCancel={onCancel}
          className={cn(
            'fixed inset-0 z-50 flex justify-end bg-black/20 backdrop-blur-[1.5px]',
            className
          )}
          dialogClassName="flex h-full w-full max-w-md flex-col border-l border-[var(--hairline-strong)] bg-[var(--surface)] pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] shadow-2xl"
        >
          {({ cancel }) => renderDrawerContent(cancel)}
        </PendingModalOverlay>
      );
    }

    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="view-drawer"
        className={cn(
          'fixed inset-0 z-50 flex justify-end bg-black/20 backdrop-blur-[1.5px]',
          className
        )}
      >
        <span className="sr-only">{srText}</span>
        <div className="flex h-full w-full max-w-md flex-col border-l border-[var(--hairline-strong)] bg-[var(--surface)] pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] shadow-2xl">
          {renderDrawerContent()}
        </div>
      </div>
    );
  }

  // 'overlay' | 'modal'
  const renderModalContent = (cancel?: () => void) => (
    <>
      <div className="flex items-center justify-between gap-2.5 border-b border-[var(--hairline)] px-4 py-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Loader2
            aria-hidden="true"
            className="size-4 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin"
          />
          <SkeletonBone className="h-4 w-52 max-w-[70%]" />
        </div>
        {cancel && (
          <button
            type="button"
            data-pending-dialog-cancel
            onClick={cancel}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
          >
            Cancel
          </button>
        )}
      </div>
      <div className="space-y-2.5 p-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-3 rounded-lg px-2 py-2">
            <SkeletonBone className="size-4 shrink-0 rounded" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <SkeletonBone className="h-3.5 w-[64%]" />
              <SkeletonBone className="h-2.5 w-[44%]" />
            </div>
            <SkeletonBone className="h-3 w-12 shrink-0" />
          </div>
        ))}
      </div>
    </>
  );

  if (onCancel) {
    return (
      <PendingModalOverlay
        view={view}
        label={label}
        onCancel={onCancel}
        className={cn(
          'fixed inset-0 z-50 flex items-start justify-center bg-black/25 px-4 pt-[14vh] backdrop-blur-[2px]',
          className
        )}
        dialogClassName="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl"
      >
        {({ cancel }) => renderModalContent(cancel)}
      </PendingModalOverlay>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-loading-skeleton={`view-${view}`}
      className={cn(
        'fixed inset-0 z-50 flex items-start justify-center bg-black/25 px-4 pt-[14vh] backdrop-blur-[2px]',
        className
      )}
    >
      <span className="sr-only">{srText}</span>
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl">
        {renderModalContent()}
      </div>
    </div>
  );
}

export type InlineMediaVariant = 'image' | 'table' | 'html' | 'message' | 'lightbox';

export interface InlineMediaSkeletonProps {
  variant?: InlineMediaVariant;
  label?: string;
  className?: string;
}

/**
 * Animated skeleton + spinner for image cards, CSV tables, HTML previews,
 * lightbox loading, and inline full-message fetches.
 */
export function InlineMediaSkeleton({
  variant = 'image',
  label,
  className,
}: InlineMediaSkeletonProps) {
  if (variant === 'message') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="media-message"
        className={cn('space-y-1.5 py-1.5', className)}
      >
        <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-tertiary)]">
          <Loader2
            aria-hidden="true"
            className="size-3 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin"
          />
          <span>{label ?? 'Loading full message'}</span>
        </div>
        <div className="space-y-1.5 pt-0.5">
          <SkeletonBone className="h-2.5 w-[88%]" />
          <SkeletonBone className="h-2.5 w-[72%]" />
        </div>
      </div>
    );
  }

  if (variant === 'lightbox') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="media-lightbox"
        className={cn(
          'flex flex-col items-center justify-center gap-3 p-6 text-[var(--ink-secondary)]',
          className
        )}
      >
        <div className="flex size-12 items-center justify-center rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)]/85 shadow-lg">
          <Loader2
            aria-hidden="true"
            className="size-5 text-[var(--brand-ink)] motion-safe:animate-spin"
          />
        </div>
        <span className="sr-only">{label ? `Loading ${label}` : 'Loading image'}</span>
      </div>
    );
  }

  if (variant === 'table') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="media-table"
        className={cn('w-full', className)}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--surface-subtle)]/70 px-3 py-1.5">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-[var(--ink-tertiary)]">
            <Loader2
              aria-hidden="true"
              className="size-3 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin"
            />
            <span className="truncate">{label ?? 'Table'}</span>
          </span>
          <div className="flex items-center gap-1.5">
            <SkeletonBone className="h-5 w-16 rounded-md" />
            <SkeletonBone className="h-5 w-12 rounded-md" />
          </div>
        </div>
        <div className="space-y-2 p-3">
          <div className="grid grid-cols-4 gap-2 border-b border-[var(--hairline)] pb-2">
            {[70, 55, 65, 50].map((w, idx) => (
              <SkeletonBone key={idx} className="h-3" style={{ width: `${w}%` }} />
            ))}
          </div>
          {[
            [82, 68, 76, 54],
            [64, 88, 60, 72],
            [74, 58, 84, 62],
          ].map((row, rIdx) => (
            <div key={rIdx} className="grid grid-cols-4 gap-2 py-0.5">
              {row.map((w, cIdx) => (
                <SkeletonBone key={cIdx} className="h-2.5" style={{ width: `${w}%` }} />
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (variant === 'html') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-loading-skeleton="media-html"
        className={cn('w-full', className)}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--surface-subtle)]/70 px-3 py-1.5">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-[var(--ink-tertiary)]">
            <Loader2
              aria-hidden="true"
              className="size-3 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin"
            />
            <span className="truncate">{label ?? 'HTML preview'}</span>
          </span>
          <div className="flex items-center gap-1">
            <SkeletonBone className="h-5 w-12 rounded-md" />
            <SkeletonBone className="h-5 w-14 rounded-md" />
          </div>
        </div>
        <div className="space-y-2.5 p-3">
          <SkeletonBone className="h-4 w-40" />
          <SkeletonBone className="h-20 w-full rounded-lg" />
          <div className="flex gap-2">
            <SkeletonBone className="h-3 w-28" />
            <SkeletonBone className="h-3 w-20" />
          </div>
        </div>
      </div>
    );
  }

  // 'image'
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-loading-skeleton="media-image"
      className={cn(
        'pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden bg-[var(--surface-subtle)]/70',
        className
      )}
    >
      <SkeletonBone className="absolute inset-0 rounded-none opacity-65" />
      <span className="relative z-10 inline-flex size-8 items-center justify-center rounded-full border border-[var(--hairline)] bg-[var(--surface-raised)]/90 shadow-sm">
        <Loader2
          aria-hidden="true"
          className="size-3.5 text-[var(--brand-ink)] motion-safe:animate-spin"
        />
      </span>
      <span className="sr-only">{label ? `Loading ${label}` : 'Loading image'}</span>
    </div>
  );
}
