import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Compass,
  Cpu,
  KeyRound,
  Loader2,
  Search,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type {
  ModelEffortSelection,
  ProviderCatalogEntry,
  ProviderCatalogModel,
  ProviderCatalogStatus,
  ProviderModelOption,
  ProviderModelOptionChoice,
} from '@/lib/pr11-types';
import { spring } from '@/lib/springs';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import {
  DEFAULT_MODEL_BY_PROVIDER,
  inferProviderFamily,
  MODEL_PRESETS_BY_PROVIDER,
  splitModelId,
} from '@/lib/subscriptions';
import type { SubscriptionStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

const ACCENT_PALETTE = [
  '#3F5F9A',
  '#1F7A8C',
  '#6B5BB5',
  '#2E8540',
  '#D97706',
  '#B62F3C',
] as const;

const EFFORT_LABEL_MAP: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  med: 'Medium',
  high: 'High',
  xhigh: 'Extra',
  extra: 'Extra',
  max: 'Max',
  ultrathink: 'Ultrathink',
  default: 'Default',
  minimal: 'Minimal',
};

const DEFAULT_OPTIONS_BY_FAMILY: Record<string, ProviderModelOption> = {
  claude: {
    id: 'effort',
    label: 'Thinking Level',
    defaultValue: 'high',
    choices: [
      { value: 'low', label: 'Low', description: 'Fast, light reasoning' },
      { value: 'medium', label: 'Medium', description: 'Balanced speed and depth' },
      { value: 'high', label: 'High', description: 'Deep multi-step reasoning' },
      { value: 'max', label: 'Max', description: 'Maximum reasoning budget' },
    ],
  },
  codex: {
    id: 'reasoningEffort',
    label: 'Effort',
    defaultValue: 'high',
    choices: [
      { value: 'low', label: 'Low', description: 'Quick edits and lookups' },
      { value: 'medium', label: 'Medium', description: 'Everyday engineering work' },
      { value: 'high', label: 'High', description: 'Thorough analysis and refactors' },
      { value: 'xhigh', label: 'Extra', description: 'Extended reasoning pass' },
    ],
  },
  antigravity: {
    id: 'thought_level',
    label: 'Thinking Level',
    defaultValue: 'high',
    choices: [
      { value: 'low', label: 'Low', description: 'Concise, fast pass' },
      { value: 'medium', label: 'Medium', description: 'Standard thinking depth' },
      { value: 'high', label: 'High', description: 'Deep planning and checks' },
      { value: 'xhigh', label: 'Extra', description: 'Maximum thinking depth' },
    ],
  },
};

/** Derives a crisp 2-letter uppercase short badge from a provider label or id. */
export function deriveShortCode(label: string, fallback = 'AI'): string {
  const cleaned = label.replace(/[^A-Za-z0-9\s_-]/g, ' ').trim();
  const words = cleaned
    .split(/[\s_-]+/)
    .map((w) => w.trim())
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1 && words[0].length >= 2) {
    return words[0].slice(0, 2).toUpperCase();
  }
  if (words.length === 1 && words[0].length === 1) {
    return `${words[0]}1`.toUpperCase();
  }
  return fallback.slice(0, 2).toUpperCase();
}

/** Human-readable effort label from raw option value. */
export function normalizeEffortLabel(value: string): string {
  const key = value.trim().toLowerCase();
  if (!key) return '';
  if (EFFORT_LABEL_MAP[key]) return EFFORT_LABEL_MAP[key];
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/**
 * Extracts the active effort value and provider-specific option ID from a workstream's
 * `activeOptions` map (e.g. `{ reasoningEffort: 'low' }`, `{ effort: 'max' }`, `{ thought_level: 'xhigh' }`)
 * or `activeEffort` fallback.
 */
export function resolveWorkstreamEffort(
  workstream: {
    activeProvider?: string | null;
    activeModel?: string | null;
    activeEffort?: string | null;
    activeOptions?: Record<string, string> | null;
  } | null | undefined,
  entries: ProviderCatalogEntry[] = []
): { effort: string | null; effortOptionId: string | null } {
  if (!workstream) return { effort: null, effortOptionId: null };
  const entry = entries.find((e) => e.providerId === workstream.activeProvider);
  const modelObj = entry?.models.find((m) => m.id === workstream.activeModel);
  const catalogOpt = extractEffortOption(modelObj);
  const family = inferProviderFamily(entry?.provider || workstream.activeProvider || '');
  const fallbackOptId = catalogOpt?.id ?? DEFAULT_OPTIONS_BY_FAMILY[family]?.id ?? null;

  const opts = workstream.activeOptions;
  if (opts && typeof opts === 'object') {
    const candidateKeys = [
      ...(catalogOpt?.id ? [catalogOpt.id] : []),
      'reasoningEffort',
      'effort',
      'thought_level',
      'thinkingLevel',
    ];
    for (const key of candidateKeys) {
      const val = opts[key];
      if (typeof val === 'string' && val.trim()) {
        return { effort: val.trim(), effortOptionId: key };
      }
    }
    for (const [key, val] of Object.entries(opts)) {
      if (typeof val === 'string' && val.trim()) {
        return { effort: val.trim(), effortOptionId: key };
      }
    }
  }

  if (typeof workstream.activeEffort === 'string' && workstream.activeEffort.trim()) {
    return { effort: workstream.activeEffort.trim(), effortOptionId: fallbackOptId };
  }
  return { effort: null, effortOptionId: fallbackOptId };
}

/**
 * Extracts the primary dynamic Thinking Level / Effort option from `selectedModel.options[0]`.
 * Accepts both `{ choices: [...] }` and `{ values: [...] }` shapes (with either objects or raw strings).
 */
export function extractEffortOption(
  model: ProviderCatalogModel | null | undefined
): ProviderModelOption | null {
  if (!model || !Array.isArray(model.options) || model.options.length === 0) return null;
  const raw = model.options[0] as unknown as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return null;

  const rawList = Array.isArray(raw.choices)
    ? raw.choices
    : Array.isArray(raw.values)
      ? raw.values
      : [];
  const choices: ProviderModelOptionChoice[] = [];
  for (const item of rawList) {
    if (typeof item === 'string' && item.trim()) {
      const v = item.trim();
      choices.push({ value: v, label: normalizeEffortLabel(v) });
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const value = typeof obj.value === 'string' && obj.value.trim() ? obj.value.trim() : null;
      if (!value) continue;
      const label =
        typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim()
          : normalizeEffortLabel(value);
      const description =
        typeof obj.description === 'string' && obj.description.trim()
          ? obj.description.trim()
          : undefined;
      choices.push({ value, label, description });
    }
  }
  if (choices.length === 0) return null;

  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : 'effort';
  const label =
    typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : 'Thinking Level';
  const rawDefault =
    typeof raw.defaultValue === 'string'
      ? raw.defaultValue
      : typeof raw.default === 'string'
        ? raw.default
        : undefined;
  const defaultValue =
    rawDefault && choices.some((c) => c.value === rawDefault)
      ? rawDefault
      : choices[0]?.value;

  return { id, label, defaultValue, choices };
}

/**
 * Resolves a valid effort value for `model`: preserves `currentEffort` if it exists in
 * `model.options[0]`, otherwise falls back to the option's default (or first choice).
 */
export function resolveValidEffort(
  model: ProviderCatalogModel | null | undefined,
  currentEffort: string | null | undefined
): { effort: string | null; optionId: string | null } {
  const option = extractEffortOption(model);
  if (!option) return { effort: null, optionId: null };
  if (currentEffort && option.choices.some((c) => c.value === currentEffort)) {
    return { effort: currentEffort, optionId: option.id };
  }
  return {
    effort: option.defaultValue ?? option.choices[0]?.value ?? null,
    optionId: option.id,
  };
}

/**
 * Reconciles an in-memory picker selection against a refreshed live catalog so retired
 * providers, retired models, or dropped effort values are evicted immediately without reload.
 */
export function reconcileSelectionWithCatalog(
  entries: ProviderCatalogEntry[],
  selection: {
    providerId: string;
    model: string;
    effort: string | null;
    effortOptionId?: string | null;
  }
): {
  changed: boolean;
  providerRemoved: boolean;
  modelRemoved: boolean;
  providerId: string;
  model: string;
  effort: string | null;
  effortOptionId: string | null;
} {
  const curEffort = selection.effort ?? null;
  const curOptId = selection.effortOptionId ?? null;
  if (entries.length === 0 || !selection.providerId) {
    return {
      changed: false,
      providerRemoved: false,
      modelRemoved: false,
      providerId: selection.providerId,
      model: selection.model,
      effort: curEffort,
      effortOptionId: curOptId,
    };
  }
  const entry = entries.find((e) => e.providerId === selection.providerId);
  if (!entry) {
    return {
      changed: true,
      providerRemoved: true,
      modelRemoved: Boolean(selection.model),
      providerId: '',
      model: '',
      effort: null,
      effortOptionId: null,
    };
  }
  const exactModel = selection.model ? entry.models.find((m) => m.id === selection.model) : undefined;
  if (!exactModel) {
    const replacement =
      (entry.defaultModel ? entry.models.find((m) => m.id === entry.defaultModel) : undefined) ??
      entry.models[0] ??
      null;
    if (!replacement) {
      return {
        changed: Boolean(selection.model || curEffort || curOptId),
        providerRemoved: false,
        modelRemoved: Boolean(selection.model),
        providerId: entry.providerId,
        model: '',
        effort: null,
        effortOptionId: null,
      };
    }
    const nextEff = resolveValidEffort(replacement, curEffort);
    return {
      changed: true,
      providerRemoved: false,
      modelRemoved: Boolean(selection.model),
      providerId: entry.providerId,
      model: replacement.id,
      effort: nextEff.effort,
      effortOptionId: nextEff.optionId,
    };
  }
  const nextEff = resolveValidEffort(exactModel, curEffort);
  const effortChanged =
    nextEff.effort !== curEffort ||
    (nextEff.optionId ?? null) !== curOptId;
  return {
    changed: effortChanged,
    providerRemoved: false,
    modelRemoved: false,
    providerId: entry.providerId,
    model: exactModel.id,
    effort: nextEff.effort,
    effortOptionId: nextEff.optionId,
  };
}

/** Filters models in the middle pane by id, label, or description. */
export function filterCatalogModels(
  models: ProviderCatalogModel[],
  query: string
): ProviderCatalogModel[] {
  const q = query.trim().toLowerCase();
  if (!q) return models;
  return models.filter((m) => {
    const hay = `${m.id} ${m.label ?? ''} ${m.description ?? ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function stableAccentColor(seed: string, index: number): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return ACCENT_PALETTE[(hash + index) % ACCENT_PALETTE.length];
}

function mapSubscriptionState(state: SubscriptionStatus['state']): ProviderCatalogStatus {
  if (state === 'can_serve') return 'ok';
  if (state === 'limited') return 'limited';
  if (state === 'signed_out') return 'signed_out';
  return 'unknown';
}

/**
 * Builds a T3-parity `ProviderCatalogEntry[]` fallback directly from `snapshot.subscriptions`
 * when `/api/providers/catalog` is not yet loaded or unavailable (e.g. offline/synthetic fixtures).
 */
export function buildFallbackProviderCatalog(
  subscriptions: SubscriptionStatus[],
  opts: { activeProviderId?: string | null; activeModel?: string | null } = {}
): ProviderCatalogEntry[] {
  const entries: ProviderCatalogEntry[] = subscriptions.map((sub, idx) => {
    const family = inferProviderFamily(sub.provider || sub.providerId);
    const presets = MODEL_PRESETS_BY_PROVIDER[family] ?? [];
    const modelIds =
      opts.activeProviderId === sub.providerId &&
      opts.activeModel &&
      opts.activeModel !== 'unknown' &&
      !presets.includes(opts.activeModel)
        ? [opts.activeModel, ...presets]
        : presets;
    const defaultOpt = DEFAULT_OPTIONS_BY_FAMILY[family];
    return {
      providerId: sub.providerId,
      label: sub.name,
      provider: sub.provider || family,
      shortCode: deriveShortCode(sub.name, family),
      accentColor: stableAccentColor(sub.providerId, idx),
      status: mapSubscriptionState(sub.state),
      defaultModel: DEFAULT_MODEL_BY_PROVIDER[family] ?? modelIds[0] ?? null,
      fiveHourPct: sub.fiveHourPct,
      sevenDayPct: sub.sevenDayPct,
      fiveHourResetsAt: sub.fiveHourResetsAt,
      sevenDayResetsAt: sub.sevenDayResetsAt,
      models: modelIds.map((id) => ({
        id,
        label: id,
        options: defaultOpt ? [defaultOpt] : undefined,
      })),
    };
  });

  // Ensure an active thread provider not yet present in subscriptions is still selectable.
  if (
    opts.activeProviderId &&
    !entries.some((e) => e.providerId === opts.activeProviderId)
  ) {
    const family = inferProviderFamily(opts.activeProviderId);
    const presets = MODEL_PRESETS_BY_PROVIDER[family] ?? [];
    const modelIds =
      opts.activeModel && opts.activeModel !== 'unknown' && !presets.includes(opts.activeModel)
        ? [opts.activeModel, ...presets]
        : presets.length > 0
          ? presets
          : opts.activeModel
            ? [opts.activeModel]
            : [];
    const defaultOpt = DEFAULT_OPTIONS_BY_FAMILY[family];
    entries.unshift({
      providerId: opts.activeProviderId,
      label: opts.activeProviderId,
      provider: family,
      shortCode: deriveShortCode(opts.activeProviderId, family),
      accentColor: stableAccentColor(opts.activeProviderId, 0),
      status: 'unknown',
      defaultModel: modelIds[0] ?? null,
      models: modelIds.map((id) => ({
        id,
        label: id,
        options: defaultOpt ? [defaultOpt] : undefined,
      })),
    });
  }

  return entries;
}

function ProviderGlyph({ provider, className }: { provider: string; className?: string }) {
  const family = inferProviderFamily(provider);
  if (family === 'claude') return <Sparkles className={className} aria-hidden />;
  if (family === 'codex') return <Terminal className={className} aria-hidden />;
  if (family === 'antigravity') return <Compass className={className} aria-hidden />;
  return <Cpu className={className} aria-hidden />;
}

const STATUS_DOT: Record<
  ProviderCatalogStatus,
  { className: string; label: string }
> = {
  ok: { className: 'bg-[var(--ok)]', label: 'Available' },
  limited: { className: 'bg-[var(--u-high)]', label: 'Usage limit reached' },
  signed_out: { className: 'bg-[var(--u-urgent-strong)]', label: 'Signed out' },
  unknown: { className: 'bg-[var(--u-low)]', label: 'Status unchecked' },
};

const PILL_TRIGGER =
  'inline-flex h-7 max-w-[230px] min-w-11 shrink items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface)] px-2.5 text-[12px] leading-[16px] text-[var(--ink-secondary)] outline-none transition-colors hover:border-[var(--hairline-strong)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-50';

const FIELD_TRIGGER =
  'flex h-9 w-full items-center justify-between gap-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-3 text-[12.5px] text-[var(--ink)] outline-none transition-colors hover:border-[var(--brand)]/55 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-50';

export interface ModelEffortPickerProps {
  /** Dynamic catalog entries (from `GET /api/providers/catalog` or `buildFallbackProviderCatalog`). */
  entries: ProviderCatalogEntry[];
  /** Currently selected provider/subscription id (empty string or `'default'` if using project default). */
  providerId: string;
  /** Currently selected model id. */
  model: string;
  /** Currently selected effort / thinking level value (or null). */
  effort?: string | null;
  /** Fired whenever provider, model, or effort changes. */
  onSelect: (selection: ModelEffortSelection) => void;
  /** Render as a trigger + popover (`'popover'`) or an always-visible 3-column panel (`'inline'`). */
  mode?: 'popover' | 'inline';
  /** Trigger style in popover mode: compact composer pill or full-width settings field. */
  triggerVariant?: 'pill' | 'field';
  /** Popover placement relative to trigger. */
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  /** Controlled popover open state (e.g. opened from ComposerEdgeBanners 1-click switch). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Optional hook to trigger a fresh `/api/providers/catalog` check when the picker opens. */
  onRefreshCatalog?: () => void;
  /** Optional "Project default" option for NewWorkstreamModal. */
  allowProjectDefault?: boolean;
  projectDefaultSelected?: boolean;
  onSelectProjectDefault?: () => void;
  /** Close popover automatically once a model or effort is clicked (defaults to false so user can pick both). */
  closeOnSelect?: boolean;
  /** Shows a subtle spinner on the trigger while applying a change. */
  saving?: boolean;
  disabled?: boolean;
  /** Extra classes for the wrapper. */
  className?: string;
  /** Accessible label for the picker dialog/group. */
  ariaLabel?: string;
}

/**
 * T3-Parity 3-Column Provider / Model / Effort Picker:
 * - Left rail: provider/subscription squircle buttons with glyph, 2-letter color-coded short badge,
 *   and status dot (green ok, amber limited, red signed_out).
 * - Middle pane: "Search models..." filter + selectable models with active checkmark.
 * - Right pane: Thinking Level / Effort list driven dynamically from `selectedModel.options[0]`.
 *
 * Stacks cleanly on narrow mobile viewports with zero horizontal overflow.
 */
export function ModelEffortPicker({
  entries,
  providerId,
  model,
  effort = null,
  onSelect,
  mode = 'popover',
  triggerVariant = 'pill',
  side = 'top',
  align = 'start',
  open: openProp,
  onOpenChange,
  onRefreshCatalog,
  allowProjectDefault = false,
  projectDefaultSelected = false,
  onSelectProjectDefault,
  closeOnSelect = false,
  saving = false,
  disabled = false,
  className,
  ariaLabel = 'Select provider, model, and thinking level',
}: ModelEffortPickerProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = openProp !== undefined;
  const open = mode === 'inline' ? true : isControlled ? openProp : uncontrolledOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange]
  );

  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const [popoverStyle, setPopoverStyle] = useState<{
    top: number;
    left: number;
    maxWidth: number;
    maxHeight: number;
  } | null>(null);

  // Active provider in the left rail (can browse another provider before clicking a model).
  const [browsingProviderId, setBrowsingProviderId] = useState<string>(() => {
    if (providerId && entries.some((e) => e.providerId === providerId)) return providerId;
    return entries.find((e) => e.status === 'ok')?.providerId ?? entries[0]?.providerId ?? '';
  });
  const [searchQuery, setSearchQuery] = useState('');

  // Keep left rail aligned with external provider changes when opened (do not reset on snapshot ticks while browsing).
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const onRefreshCatalogRef = useRef(onRefreshCatalog);
  onRefreshCatalogRef.current = onRefreshCatalog;
  useEffect(() => {
    if (!open) return;
    if (mode === 'popover') {
      onRefreshCatalogRef.current?.();
    }
    const currentEntries = entriesRef.current;
    if (providerId && currentEntries.some((e) => e.providerId === providerId)) {
      setBrowsingProviderId(providerId);
    } else {
      setBrowsingProviderId((prev) =>
        currentEntries.some((e) => e.providerId === prev)
          ? prev
          : currentEntries.find((e) => e.status === 'ok')?.providerId ?? currentEntries[0]?.providerId ?? ''
      );
    }
    setSearchQuery('');
  }, [open, mode, providerId]);

  // Immediately drop stale in-memory browsingProviderId if a catalog refresh removes that provider.
  useEffect(() => {
    if (entries.length === 0) return;
    setBrowsingProviderId((prev) => {
      if (prev && entries.some((e) => e.providerId === prev)) return prev;
      if (providerId && entries.some((e) => e.providerId === providerId)) return providerId;
      return entries.find((e) => e.status === 'ok')?.providerId ?? entries[0]?.providerId ?? '';
    });
  }, [entries, providerId]);

  // Trap Tab / Shift+Tab inside the portaled popover dialog (yields above any parent modal focus trap)
  // so pressing Enter on the trigger then Tab moves directly into the provider rail instead of behind it.
  useFocusTrap(mode === 'popover' && open, popoverRef, { autoFocus: false });

  // Compute viewport-clamped fixed coordinates so the popover never clips inside scroll containers
  // or narrow viewports (e.g. 1200x900, 1024x650, 768x560, 320x568).
  const updatePopoverPosition = useCallback(() => {
    if (mode !== 'popover' || !open || !triggerRef.current || typeof window === 'undefined') return;
    const rect = triggerRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const width = Math.max(240, Math.min(580, vw - margin * 2));
    const maxHeight = Math.max(220, Math.min(420, vh - margin * 2));
    const measuredH = popoverRef.current?.offsetHeight || Math.min(340, maxHeight);
    const height = Math.min(measuredH, maxHeight);

    const desiredLeft = align === 'end' ? rect.right - width : rect.left;
    const left = Math.max(margin, Math.min(desiredLeft, vw - width - margin));

    const spaceAbove = rect.top - margin;
    const spaceBelow = vh - rect.bottom - margin;
    const placeAbove = side === 'top' ? spaceAbove >= Math.min(height, 220) || spaceAbove >= spaceBelow : spaceBelow < Math.min(height, 220) && spaceAbove > spaceBelow;
    const desiredTop = placeAbove ? rect.top - height - 6 : rect.bottom + 6;
    const top = Math.max(margin, Math.min(desiredTop, vh - height - margin));
    setPopoverStyle({ top, left, maxWidth: width, maxHeight });
  }, [mode, open, align, side]);

  useLayoutEffect(() => {
    if (mode !== 'popover' || !open) return;
    updatePopoverPosition();
    const raf = window.requestAnimationFrame(updatePopoverPosition);
    const onResizeOrScroll = () => updatePopoverPosition();
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [mode, open, updatePopoverPosition]);

  // Outside click and Escape dismiss in popover mode (checking both trigger wrapper and portal).
  useEffect(() => {
    if (mode !== 'popover' || !open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      const inRoot = Boolean(rootRef.current?.contains(event.target));
      const inPortal = Boolean(popoverRef.current?.contains(event.target));
      if (!inRoot && !inPortal) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [mode, open, setOpen]);

  const committedEntry = useMemo(
    () => entries.find((e) => e.providerId === providerId) ?? null,
    [entries, providerId]
  );

  const activeEntry = useMemo(
    () =>
      entries.find((e) => e.providerId === browsingProviderId) ??
      committedEntry ??
      entries[0] ??
      null,
    [entries, browsingProviderId, committedEntry]
  );

  const visibleModels = useMemo(
    () => filterCatalogModels(activeEntry?.models ?? [], searchQuery),
    [activeEntry, searchQuery]
  );

  const selectedModelObj = useMemo(() => {
    if (!activeEntry) return null;
    if (activeEntry.providerId === providerId && model) {
      const exact = activeEntry.models.find((m) => m.id === model);
      if (exact) return exact;
    }
    const def = activeEntry.defaultModel
      ? activeEntry.models.find((m) => m.id === activeEntry.defaultModel)
      : undefined;
    return def ?? activeEntry.models[0] ?? null;
  }, [activeEntry, providerId, model]);

  const effortOption = useMemo(
    () => extractEffortOption(selectedModelObj),
    [selectedModelObj]
  );

  const resolvedEffort = useMemo(() => {
    if (!effortOption) return null;
    if (
      activeEntry?.providerId === providerId &&
      effort &&
      effortOption.choices.some((c) => c.value === effort)
    ) {
      return effort;
    }
    return effortOption.defaultValue ?? effortOption.choices[0]?.value ?? null;
  }, [effortOption, activeEntry?.providerId, providerId, effort]);

  const handleSelectProvider = (entry: ProviderCatalogEntry) => {
    setBrowsingProviderId(entry.providerId);
    setSearchQuery('');
    // In popover mode (e.g. composer), clicking a provider lets the operator browse its models
    // without firing an immediate thread-reconfigure mutation until they choose a model or effort.
    if (mode === 'popover') return;
    const targetModelObj =
      (entry.defaultModel ? entry.models.find((m) => m.id === entry.defaultModel) : undefined) ??
      entry.models[0] ??
      null;
    if (!targetModelObj) return;
    const nextEffort = resolveValidEffort(targetModelObj, effort);
    onSelect({
      providerId: entry.providerId,
      model: targetModelObj.id,
      effort: nextEffort.effort,
      effortOptionId: nextEffort.optionId,
    });
  };

  const handleSelectModel = (modelObj: ProviderCatalogModel) => {
    if (!activeEntry) return;
    const nextEffort = resolveValidEffort(modelObj, effort);
    onSelect({
      providerId: activeEntry.providerId,
      model: modelObj.id,
      effort: nextEffort.effort,
      effortOptionId: nextEffort.optionId,
    });
    if (closeOnSelect && mode === 'popover') setOpen(false);
  };

  const handleSelectEffort = (choice: ProviderModelOptionChoice) => {
    if (!activeEntry || !selectedModelObj || !effortOption) return;
    onSelect({
      providerId: activeEntry.providerId,
      model: selectedModelObj.id,
      effort: choice.value,
      effortOptionId: effortOption.id,
    });
    if (closeOnSelect && mode === 'popover') setOpen(false);
  };

  const committedShort = committedEntry
    ? committedEntry.shortCode || deriveShortCode(committedEntry.label, committedEntry.provider)
    : null;
  const committedAccent = committedEntry?.accentColor ?? '#3F5F9A';
  const committedModelParts = splitModelId(model);
  const effortBadgeLabel = effort ? normalizeEffortLabel(effort) : null;

  const panelBody = (
    <div
      id={panelId}
      role={mode === 'popover' ? 'dialog' : 'group'}
      aria-label={ariaLabel}
      data-model-effort-picker
      className={cn(
        'flex flex-col overflow-hidden rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] text-[var(--ink)] sm:flex-row',
        mode === 'popover'
          ? 'w-full max-w-full shadow-[0_18px_48px_-18px_rgba(17,25,48,0.35)]'
          : 'w-full'
      )}
    >
      {/* Column 1: Left Provider / Subscription Rail */}
      <div
        role="tablist"
        aria-label="Providers and subscriptions"
        data-picker-providers
        className="flex shrink-0 flex-row gap-1.5 overflow-x-auto border-b border-[var(--hairline)] bg-[var(--surface-subtle)] p-2 sm:w-[72px] sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0 sm:max-h-[300px]"
      >
        {entries.length === 0 ? (
          <span className="px-1.5 py-2 text-[11px] text-[var(--ink-tertiary)]">None</span>
        ) : (
          entries.map((entry) => {
            const active = activeEntry?.providerId === entry.providerId && !projectDefaultSelected;
            const committed = providerId === entry.providerId && !projectDefaultSelected;
            const code = entry.shortCode || deriveShortCode(entry.label, entry.provider);
            const dot = STATUS_DOT[entry.status] ?? STATUS_DOT.unknown;
            return (
              <button
                key={entry.providerId}
                type="button"
                role="tab"
                aria-selected={active}
                data-picker-provider={entry.providerId}
                title={`${entry.label} (${entry.provider}) · ${dot.label}`}
                disabled={disabled}
                onClick={() => handleSelectProvider(entry)}
                className={cn(
                  'relative flex h-12 w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl border outline-none transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand)] sm:w-full',
                  active
                    ? 'border-[var(--brand)]/55 bg-[var(--selected)] text-[var(--ink)]'
                    : 'border-transparent bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
                )}
              >
                <span
                  aria-hidden
                  className="inline-flex size-5 items-center justify-center rounded-lg"
                  style={{
                    backgroundColor: `color-mix(in oklab, ${entry.accentColor} 16%, transparent)`,
                    color: entry.accentColor,
                  }}
                >
                  <ProviderGlyph provider={entry.provider} className="size-3.5" />
                </span>
                <span
                  className="rounded px-1 font-mono text-[9.5px] leading-[13px] font-semibold tracking-wider uppercase"
                  style={{
                    backgroundColor: `color-mix(in oklab, ${entry.accentColor} 14%, transparent)`,
                    color: 'var(--ink)',
                  }}
                >
                  {code}
                </span>
                <span
                  aria-label={dot.label}
                  className={cn(
                    'absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-[var(--surface-subtle)]',
                    dot.className
                  )}
                />
                {committed && (
                  <span
                    aria-hidden
                    className="absolute bottom-1 left-1 size-1.5 rounded-full bg-[var(--brand)]"
                  />
                )}
              </button>
            );
          })
        )}
      </div>

      {/* Column 2: Searchable Models Pane */}
      <div
        data-picker-models
        className="flex min-w-0 flex-1 flex-col border-b border-[var(--hairline)] sm:border-r sm:border-b-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="truncate text-[12px] text-[var(--ink)]"
              style={{ fontVariationSettings: '"wght" 600' }}
            >
              {activeEntry?.label ?? 'Models'}
            </span>
            {activeEntry?.status === 'limited' && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--u-high-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--u-high-ink)]">
                <AlertTriangle className="size-2.5" aria-hidden />
                Limited
              </span>
            )}
            {activeEntry?.status === 'signed_out' && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--u-urgent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--u-urgent-ink)]">
                <KeyRound className="size-2.5" aria-hidden />
                Signed out
              </span>
            )}
          </div>
          {allowProjectDefault && onSelectProjectDefault && (
            <button
              type="button"
              onClick={() => {
                onSelectProjectDefault();
                if (closeOnSelect && mode === 'popover') setOpen(false);
              }}
              className={cn(
                'shrink-0 rounded-md px-1.5 py-0.5 text-[11px] transition-colors',
                projectDefaultSelected
                  ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand-ink)]'
                  : 'text-[var(--ink-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
              )}
            >
              Project default
            </button>
          )}
        </div>

        <div className="border-b border-[var(--hairline)] px-2.5 py-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]"
              aria-hidden
            />
            <input
              ref={searchRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search models..."
              aria-label="Search models"
              className="h-7 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] pr-6 pl-7 text-[12px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)]"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear model search"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-1.5 flex size-4 -translate-y-1/2 items-center justify-center rounded text-[var(--ink-tertiary)] hover:text-[var(--ink)]"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        </div>

        <div
          role="listbox"
          aria-label="Models"
          className="max-h-[208px] flex-1 space-y-0.5 overflow-y-auto p-1.5"
        >
          {visibleModels.length === 0 ? (
            <p className="px-2.5 py-5 text-center text-[12px] text-[var(--ink-tertiary)]">
              No matching models
            </p>
          ) : (
            visibleModels.map((m) => {
              const isSelected =
                !projectDefaultSelected &&
                activeEntry?.providerId === providerId &&
                m.id === model;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-picker-model={m.id}
                  disabled={disabled}
                  onClick={() => handleSelectModel(m)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
                    isSelected
                      ? 'bg-[var(--selected)] text-[var(--ink)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[12px] leading-[16px]">
                      {m.label && m.label !== m.id ? m.label : m.id}
                    </div>
                    {m.description && (
                      <div className="truncate text-[11px] leading-[15px] text-[var(--ink-tertiary)]">
                        {m.description}
                      </div>
                    )}
                  </div>
                  {isSelected && (
                    <Check
                      className="size-3.5 shrink-0 text-[var(--brand-ink)]"
                      strokeWidth={2.4}
                      aria-hidden
                    />
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Column 3: Dynamic Thinking Level / Effort Pane */}
      <div
        data-picker-effort
        className="flex shrink-0 flex-col bg-[var(--surface)] sm:w-[158px]"
      >
        <div className="border-b border-[var(--hairline)] px-3 py-2 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 600' }}>
          {effortOption?.label ?? 'Thinking Level'}
        </div>
        {effortOption ? (
          <div
            role="radiogroup"
            aria-label={effortOption.label}
            className="flex flex-wrap gap-1 p-1.5 sm:flex-col sm:flex-nowrap"
          >
            {effortOption.choices.map((choice) => {
              const checked = !projectDefaultSelected && resolvedEffort === choice.value;
              return (
                <button
                  key={choice.value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-picker-effort-choice={choice.value}
                  disabled={disabled}
                  onClick={() => handleSelectEffort(choice)}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] leading-[16px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand)] sm:w-full',
                    checked
                      ? 'bg-[var(--selected)] font-medium text-[var(--ink)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
                  )}
                >
                  <span className="min-w-0 truncate">
                    <span className="block truncate">{choice.label}</span>
                    {choice.description && (
                      <span className="hidden truncate text-[10.5px] font-normal text-[var(--ink-tertiary)] sm:block">
                        {choice.description}
                      </span>
                    )}
                  </span>
                  {checked && (
                    <Check
                      className="size-3.5 shrink-0 text-[var(--brand-ink)]"
                      strokeWidth={2.4}
                      aria-hidden
                    />
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="px-3 py-4 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
            Default reasoning for this model.
          </div>
        )}
      </div>
    </div>
  );

  if (mode === 'inline') {
    return <div className={cn('min-w-0', className)}>{panelBody}</div>;
  }

  const triggerLabel = projectDefaultSelected
    ? 'Project default'
    : model || committedEntry?.label || 'Choose model';

  return (
    <div ref={rootRef} className={cn('relative inline-block max-w-full', triggerVariant === 'field' && 'block w-full', className)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={`Model: ${triggerLabel}${effortBadgeLabel ? `, ${effortBadgeLabel}` : ''}`}
        data-model-pill
        onClick={() => setOpen(!open)}
        className={cn(
          triggerVariant === 'field' ? FIELD_TRIGGER : PILL_TRIGGER,
          open && 'border-[var(--brand)]/55 text-[var(--ink)]'
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {saving ? (
            <Loader2 size={12} className="shrink-0 motion-safe:animate-spin text-[var(--brand-ink)]" aria-hidden />
          ) : committedShort && !projectDefaultSelected ? (
            <span
              aria-hidden="true"
              className="inline-flex h-4 shrink-0 items-center rounded px-1 font-mono text-[9.5px] leading-none font-semibold uppercase"
              style={{
                backgroundColor: `color-mix(in oklab, ${committedAccent} 16%, transparent)`,
                color: 'var(--ink)',
              }}
            >
              {committedShort}
            </span>
          ) : (
            <Cpu size={12} className="shrink-0" aria-hidden />
          )}

          <span className="min-w-0 truncate">
            {projectDefaultSelected ? (
              'Project default'
            ) : triggerVariant === 'pill' ? (
              <>
                {committedModelParts.prefix && (
                  <span className="@max-[26rem]/composer:hidden">{committedModelParts.prefix}</span>
                )}
                {committedModelParts.name || 'Model'}
              </>
            ) : (
              <span className="font-mono text-[12px]">
                {committedEntry ? `${committedEntry.label} · ${model || 'Select model'}` : triggerLabel}
              </span>
            )}
          </span>

          {effortBadgeLabel && !projectDefaultSelected && (
            <span className="hidden shrink-0 rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] leading-none font-medium text-[var(--ink-tertiary)] sm:inline-flex">
              {effortBadgeLabel}
            </span>
          )}
        </span>
        <ChevronDown
          size={11}
          className={cn('shrink-0 opacity-70 transition-transform duration-150', open && 'rotate-180')}
          aria-hidden
        />
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={popoverRef}
                key="model-effort-popover"
                initial={{ opacity: 0, y: side === 'top' ? 6 : -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: side === 'top' ? 4 : -4, scale: 0.98, transition: spring.fast.exit }}
                transition={spring.fast}
                style={
                  popoverStyle
                    ? {
                        position: 'fixed',
                        top: popoverStyle.top,
                        left: popoverStyle.left,
                        width: popoverStyle.maxWidth,
                        maxWidth: popoverStyle.maxWidth,
                        maxHeight: popoverStyle.maxHeight,
                      }
                    : { position: 'fixed', top: 8, left: 8, width: 'min(580px, calc(100vw - 16px))', maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)' }
                }
                className="z-[var(--z-popover,80)] overflow-auto rounded-2xl"
              >
                {panelBody}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
