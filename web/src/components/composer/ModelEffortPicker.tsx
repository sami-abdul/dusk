import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Cpu, Loader2, Search, X } from 'lucide-react';
import type {
  ModelEffortSelection,
  ProviderCatalogEntry,
  ProviderCatalogModel,
  ProviderCatalogStatus,
  ProviderModelOption,
  ProviderModelOptionChoice,
} from '@/lib/pr11-types';
import { safeArea } from '@/lib/safe-area';
import { spring } from '@/lib/springs';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useFinger } from '@/hooks/useMediaQuery';
import {
  DEFAULT_MODEL_BY_PROVIDER,
  inferProviderFamily,
  MODEL_PRESETS_BY_PROVIDER,
  splitModelId,
} from '@/lib/subscriptions';
import type { SubscriptionStatus } from '@/lib/types';
import { cn } from '@/lib/utils';
import { PlanLogo } from '../logos/Logo';
import { planLogo } from '../logos/marks';
import { usePlanRooms, type PlanRooms, type PlanRoomWords } from './usePlanRooms';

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
    // Another choice of the plan, such as the size of the context, is no effort.
    for (const [key, val] of catalogOpt ? [] : Object.entries(opts)) {
      if (typeof val === 'string' && EFFORT_LABEL_MAP[val.trim().toLowerCase()]) {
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

/** What was picked, by the names in the list: "Codex Home, GPT-5.6 Mini, Medium". */
export function pickedWords(entries: ProviderCatalogEntry[], { providerId, model, effort }: ModelEffortSelection): string {
  const plan = entries.find((entry) => entry.providerId === providerId);
  const listed = plan?.models.find(({ id }) => id === model);
  const choice = effort && (extractEffortOption(listed)?.choices.find(({ value }) => value === effort)?.label ?? normalizeEffortLabel(effort));
  return [plan?.label ?? providerId, listed?.label ?? model, choice].filter(Boolean).join(', ');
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
  const entries: ProviderCatalogEntry[] = subscriptions.map((sub) => {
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
      // The id names a plan of another family too, such as `cursor`.
      provider: family === 'other' ? opts.activeProviderId : family,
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

const cannotServe = (text: string): PlanRoomWords => ({ text, tone: 'none', line: text, full: text });

/**
 * What the list says under a plan: how much is left, or what keeps it from serving. A plan nobody
 * checked says nothing. That the last check found it signed out goes first, because the line above the
 * reply box says so too. That it found the plan full counts only where T3 does not know the room, so
 * it waits for T3's answer.
 */
export function planWords({ providerId, status }: ProviderCatalogEntry, rooms: PlanRooms | null): PlanRoomWords | null {
  if (status === 'signed_out') return cannotServe('Signed out');
  return rooms && (rooms[providerId] ?? (status === 'limited' ? cannotServe('Out of room') : null));
}

/**
 * What tells a plan from the others of its company where there is little room: "Work" of "Claude Work"
 * beside "Claude Home". The logo says the rest. Words that another plan has too do not stand alone.
 */
export function shortPlanName(name: string, others: string[]): string {
  const plans = others.map((other) => other.toLowerCase());
  // An id such as "claude-slot-2" has no spaces to cut at.
  const words = name.match(/^[\w-]+$/.test(name) ? /[^_-]+[_-]*/g : /\S+\s*/g) ?? [];
  const cuts = words.slice(1).map((_, i) => [words.slice(0, i + 1), words.slice(i + 1)].map((part) => part.join(''))).reverse();
  const count = (text: string, brackets: RegExp) => text.match(brackets)?.length ?? 0;
  const endings = cuts.filter(([start, end]) => {
    const shared = start.toLowerCase().replace(/[\s_-]+$/, '');
    return /^[\p{L}\p{N}([]/u.test(end) && count(end, /[([]/g) === count(end, /[)\]]/g)
      && plans.some((plan) => plan.startsWith(shared) && !/^[\p{L}\p{N}]/u.test(plan.slice(shared.length)))
      && !plans.some((plan) => plan.includes(end.toLowerCase()));
  }).map(([, end]) => end);
  return endings.find((end) => end.length > 2) ?? endings[0] ?? name;
}

/** In a full row this chip gives way before the lane beside it, so neither slides under the send button. */
const PILL_BOX = 'inline-block min-w-11 max-w-[230px] shrink-[9999] @min-[36rem]/composer:max-w-[320px]';

const PILL_TRIGGER =
  'relative inline-flex h-7 max-w-full min-w-11 items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface)] px-2.5 @max-[22rem]/composer:px-2 pointer-coarse:h-9 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1 text-[12px] leading-[16px] text-[var(--ink-secondary)] outline-none transition-colors hover:border-[var(--hairline-strong)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-50';

const FIELD_TRIGGER =
  'flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-2.5 text-[13px] text-[var(--ink)] outline-none transition-colors hover:border-[var(--brand)]/55 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-60 pointer-coarse:text-[16px]';

/** What stands for the plan while T3 has the choice and nobody knows what it takes. */
const T3_DEFAULT = "T3's default";

export interface ModelEffortPickerProps {
  /** Dynamic catalog entries (from `GET /api/providers/catalog` or `buildFallbackProviderCatalog`). */
  entries: ProviderCatalogEntry[];
  /** The plan in use, by its ID. Empty while none is known. */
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
  /** The room in the plans, for a list of another machine or one read elsewhere. Without it the list reads this computer's. */
  rooms?: PlanRooms | null;
  /** For a new thread: a button that leaves the choice to T3. `picked` while it is left to it. The plan, the model and the effort are then those T3 would take, or empty when they are not known. */
  t3Default?: { picked: boolean; onPick: () => void };
  /** The first list is on its way. */
  reading?: boolean;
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
 * Picks a plan, one of its models and a thinking level, in three columns:
 * - Left: every plan with its logo and its name, and how much is left of it or what keeps it from serving.
 * - Middle: "Search models..." filter + selectable models with active checkmark.
 * - Right: Thinking Level / Effort list driven dynamically from `selectedModel.options[0]`.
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
  rooms: roomsRead,
  t3Default,
  reading = false,
  closeOnSelect = false,
  saving = false,
  disabled = false,
  className,
  ariaLabel = 'Pick a plan, a model and a thinking level',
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

  const ownRooms = usePlanRooms(open && roomsRead === undefined);
  const rooms = roomsRead === undefined ? ownRooms : roomsRead;
  // Nothing in the list is marked while T3 has the choice and nobody knows what it takes.
  const unknown = Boolean(t3Default?.picked) && !providerId;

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
    const margin = 8;
    const free = safeArea()?.getBoundingClientRect() ?? { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
    const first = { top: free.top + margin, left: free.left + margin };
    const last = { bottom: free.bottom - margin, right: free.right - margin };
    const width = Math.max(240, Math.min(640, last.right - first.left));
    const maxHeight = Math.max(220, Math.min(420, last.bottom - first.top));
    const measuredH = popoverRef.current?.offsetHeight || Math.min(340, maxHeight);
    const height = Math.min(measuredH, maxHeight);

    const desiredLeft = align === 'end' ? rect.right - width : rect.left;
    const left = Math.max(first.left, Math.min(desiredLeft, last.right - width));

    const spaceAbove = rect.top - first.top;
    const spaceBelow = last.bottom - rect.bottom;
    const placeAbove = side === 'top' ? spaceAbove >= Math.min(height, 220) || spaceAbove >= spaceBelow : spaceBelow < Math.min(height, 220) && spaceAbove > spaceBelow;
    const desiredTop = placeAbove ? rect.top - height - 6 : rect.bottom + 6;
    const top = Math.max(first.top, Math.min(desiredTop, last.bottom - height));
    setPopoverStyle({ top, left, maxWidth: width, maxHeight });
  }, [mode, open, align, side]);

  // A pick may bring a line to the page around the button, which moves it. The list goes along, and only then:
  // while a person looks through the plans it stays where it is, whatever height it has.
  const triggerTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const top = open ? triggerRef.current?.getBoundingClientRect().top ?? null : null;
    const moved = triggerTop.current !== null && top !== null && top !== triggerTop.current;
    triggerTop.current = top;
    if (moved) updatePopoverPosition();
  });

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

  useBackLayer(BACK.menu, useFinger() && mode === 'popover' && open, () => setOpen(false));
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
      // T3 leaves older models out of its list. An effort for one of those would set another model with it.
      return activeEntry.models.find((m) => m.id === model) ?? { id: model, label: model };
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

  const modelName = committedEntry?.models.find((m) => m.id === model)?.label || model;
  const modelParts = splitModelId(modelName);
  // "Claude · Opus 5.5": the vendor is left out where the plan's name already says it.
  const vendorSaid = Boolean(committedEntry?.label.toLowerCase().includes(modelParts.prefix.slice(0, -1).toLowerCase()));
  // Two accounts at one company: the logo alone does not say which of them is in use.
  const sameLogo = committedEntry
    ? entries.filter((entry) => entry !== committedEntry && planLogo(entry.provider) === planLogo(committedEntry.provider))
    : [];
  const sharesLogo = sameLogo.length > 0;
  const shortName = committedEntry && shortPlanName(committedEntry.label, sameLogo.map((entry) => entry.label));
  const effortBadgeLabel = effort ? normalizeEffortLabel(effort) : null;
  const openWords = activeEntry && planWords(activeEntry, rooms);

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
      {/* Column 1: the plans. On a phone they stand side by side above the models. */}
      <div
        role="tablist"
        aria-label="Plans"
        data-picker-providers
        className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-[var(--hairline)] bg-[var(--surface-subtle)] p-1.5 sm:max-h-[300px] sm:w-[188px] sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0"
      >
        {entries.length === 0 ? (
          <span className="px-1.5 py-2 text-[12px] text-[var(--ink-tertiary)]">No plans</span>
        ) : (
          entries.map((entry) => {
            const active = activeEntry?.providerId === entry.providerId;
            const committed = providerId === entry.providerId;
            const words = planWords(entry, rooms);
            return (
              <button
                key={entry.providerId}
                type="button"
                role="tab"
                aria-selected={active}
                data-picker-provider={entry.providerId}
                title={words ? `${entry.label}: ${words.full}` : entry.label}
                disabled={disabled}
                onClick={() => handleSelectProvider(entry)}
                className={cn(
                  'flex min-h-11 w-[164px] shrink-0 items-center gap-2 rounded-xl border px-2 py-1 text-left outline-none transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand)] sm:w-full',
                  active
                    ? 'border-[var(--brand)]/55 bg-[var(--selected)] text-[var(--ink)]'
                    : 'border-transparent bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
                )}
              >
                <PlanLogo driver={entry.provider} name={entry.label} size={18} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] leading-[16px]">{entry.label}</span>
                  {/* One line, so the list keeps its height when these words come. */}
                  {words && (
                    <span className={cn('block truncate text-[12px] leading-[15px]', words.tone === 'ok' ? 'text-[var(--ok-ink)]' : 'text-[var(--u-high-ink)]')}>
                      {words.line}
                    </span>
                  )}
                </span>
                {committed && (
                  <Check className="size-3.5 shrink-0 text-[var(--brand-ink)]" strokeWidth={2.4} aria-hidden />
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
              className="truncate text-[12px] leading-[16px] text-[var(--ink)]"
              style={{ fontVariationSettings: '"wght" 600' }}
            >
              {activeEntry?.label ?? 'Models'}
            </span>
            {openWords?.tone === 'none' && (
              <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--u-high-soft)] px-1.5 py-0.5 text-[12px] leading-[16px] font-medium text-[var(--u-high-ink)]">
                {openWords.text}
              </span>
            )}
          </div>
          {t3Default && (
            <button
              type="button"
              aria-pressed={t3Default.picked}
              onClick={() => {
                t3Default.onPick();
                if (closeOnSelect && mode === 'popover') setOpen(false);
              }}
              className="group flex shrink-0 items-center rounded-md outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-coarse:-my-3"
            >
              <span className={cn(
                'rounded-md px-1.5 py-0.5 text-[12px] leading-[16px] transition-colors',
                t3Default.picked
                  ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand-ink)]'
                  : 'text-[var(--ink-secondary)] group-hover:bg-[var(--hover)] group-hover:text-[var(--ink)]'
              )}>
                {T3_DEFAULT}
              </span>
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
              className="h-7 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] pr-6 pl-7 text-[12px] text-[var(--ink)] outline-none pointer-coarse:pr-11 placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)]"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear model search"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-1.5 flex size-4 -translate-y-1/2 items-center justify-center rounded text-[var(--ink-tertiary)] pointer-coarse:right-0 hover:text-[var(--ink)]"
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
              const isSelected = activeEntry?.providerId === providerId && m.id === model;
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
                    <div className={cn('truncate text-[12px] leading-[16px]', (!m.label || m.label === m.id) && 'font-mono')}>
                      {m.label || m.id}
                    </div>
                    {m.description && (
                      <div className="truncate text-[12px] leading-[15px] text-[var(--ink-tertiary)]">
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
        <div className="border-b border-[var(--hairline)] px-3 py-2 text-[12px] leading-[16px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 600' }}>
          {effortOption?.label ?? 'Thinking Level'}
        </div>
        {effortOption ? (
          <div
            role="radiogroup"
            aria-label={effortOption.label}
            className="flex flex-wrap gap-1 p-1.5 sm:flex-col sm:flex-nowrap"
          >
            {effortOption.choices.map((choice) => {
              const checked = !unknown && resolvedEffort === choice.value;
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
                      <span className="hidden truncate font-normal text-[var(--ink-tertiary)] sm:block">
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
          <div className="px-3 py-4 text-[12px] leading-[16px] text-[var(--ink-tertiary)]">
            Default reasoning for this model.
          </div>
        )}
      </div>
    </div>
  );

  if (mode === 'inline') {
    return <div className={cn('min-w-0', className)}>{panelBody}</div>;
  }

  const triggerLabel = unknown
    ? reading ? 'Reading the plans…' : T3_DEFAULT
    : modelName || committedEntry?.label || 'Choose model';
  const picked = (unknown ? [triggerLabel] : [model && committedEntry?.label, triggerLabel, effortBadgeLabel])
    .filter(Boolean)
    .join(' · ');
  const pill = triggerVariant === 'pill';

  return (
    <div ref={rootRef} className={cn('relative', pill ? PILL_BOX : 'block w-full max-w-full', className)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={picked}
        aria-label={pill ? picked : `Plan: ${picked}`}
        data-model-pill
        onClick={() => setOpen(!open)}
        className={cn(
          pill ? PILL_TRIGGER : FIELD_TRIGGER,
          open && 'border-[var(--brand)]/55 text-[var(--ink)]'
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {saving ? (
            <Loader2 size={12} className="shrink-0 motion-safe:animate-spin text-[var(--brand-ink)]" aria-hidden />
          ) : committedEntry ? (
            <PlanLogo driver={committedEntry.provider} name={committedEntry.label} size={14} />
          ) : (
            <Cpu size={12} className="shrink-0" aria-hidden />
          )}

          {unknown ? (
            <span className="min-w-0 truncate">{triggerLabel}</span>
          ) : (
            <span className="flex min-w-0">
              {committedEntry && (
                // A long name gives way here before the model does. In a narrow reply box the logo stands for it.
                <span data-pill-plan className={cn('flex min-w-7 shrink-[9999]', pill && !sharesLogo && '@max-[36rem]/composer:hidden')}>
                  {pill && shortName !== committedEntry.label ? (
                    <>
                      <span className="truncate @max-[36rem]/composer:hidden">{committedEntry.label}</span>
                      <span className="truncate @min-[36rem]/composer:hidden">{shortName}</span>
                    </>
                  ) : (
                    <span className="truncate">{committedEntry.label}</span>
                  )}
                  <span className="shrink-0 whitespace-pre"> · </span>
                </span>
              )}
              <span className="min-w-0 truncate">
                {modelParts.prefix && !(vendorSaid && (sharesLogo || !pill)) && (
                  <span className={cn(pill && '@max-[26rem]/composer:hidden', vendorSaid && '@min-[36rem]/composer:hidden')}>{modelParts.prefix}</span>
                )}
                {modelParts.name || (pill ? 'Model' : 'Pick a model')}
              </span>
            </span>
          )}

          {effortBadgeLabel && (
            <span className={cn(
              'shrink-0 rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 leading-none font-medium text-[var(--ink-tertiary)]',
              pill ? 'hidden text-[10px] sm:inline-flex' : 'inline-flex text-[12px]'
            )}>
              {effortBadgeLabel}
            </span>
          )}
        </span>
        <ChevronDown
          size={11}
          className={cn(
            'shrink-0 opacity-70 transition-transform duration-150',
            open && 'rotate-180',
            pill && sharesLogo && '@max-[26rem]/composer:hidden'
          )}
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
                    : { position: 'fixed', top: 8, left: 8, width: 'min(640px, calc(100vw - 16px))', maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)' }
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
