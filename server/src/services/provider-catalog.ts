import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlanProblem } from '@dusk/shared/types';
import { isValidProviderOrModel } from '../actions/t3-dispatch.js';
import { readEnvironmentId, t3ProfileProblem } from '../config.js';
import type { T3ProviderLimits } from '../t3-host/provider-limits.js';
import type { RuntimeConfig, SubscriptionStatus } from '../types.js';
import { takenOut } from './antigravity.js';
import type { T3McpClient } from './t3-mcp.js';

export interface ProviderOptionSpec {
  id: string;
  label: string;
  values: { value: string; label: string }[];
  defaultValue: string;
}

export interface ProviderModelSpec {
  id: string;
  label: string;
  /** T3 starts a new thread on this one, unless the person picked another. */
  isDefault?: true;
  options: ProviderOptionSpec[];
}

export interface ProviderCatalogEntry {
  providerInstanceId: string;
  driver: string;
  displayName: string;
  shortBadge: string;
  accentColor: string | null;
  enabled: boolean;
  status: 'ok' | 'limited' | 'signed_out' | 'unknown';
  models: ProviderModelSpec[];
  /** The T3 profile this entry was read under, which a pick from it must name back. */
  profile?: string;
  /** T3 has this one by itself and cannot find its program, so nobody uses it here. */
  unused?: true;
}

export interface ProviderHome {
  driver: string;
  /** Where the folder really is, with every link followed. Its files are read from here. */
  homePath: string;
  /**
   * The folder word for word as T3's settings name it, or null when they name none. A program is started
   * with this or with no folder at all, as T3 starts it: on a Mac, Claude Code finds its sign-in by it.
   */
  namedHome: string | null;
  /** Null when T3's settings name none and T3 looks for it itself, as it does for Antigravity. */
  binaryPath: string | null;
  /** The variables T3 starts the program with, without those it keeps secret. */
  variables: Record<string, string>;
}

type Config = Pick<RuntimeConfig, 't3DataDir'> & Partial<Pick<RuntimeConfig, 't3BoundEnvironmentId'>>;
type Json = Record<string, unknown>;
type StatusReader = { listSubscriptions(): Pick<SubscriptionStatus, 'providerId' | 'state'>[] };

const optionSpecs = new Map<string, [string, string, string, string[]]>([
  ['claudeAgent', ['effort', 'Effort', 'medium', ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink']]],
  ['codex', ['reasoningEffort', 'Reasoning Effort', 'high', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']]],
  ['antigravity', ['thought_level', 'Thinking Level', 'medium', ['low', 'medium', 'high', 'xhigh']]],
]);

const RETIRED_STATUSES = new Set(['retired', 'deprecated', 'hidden', 'legacy']);

export function formatOptionValueLabel(driver: string, value: string): string {
  if (value === 'xhigh') {
    return driver === 'antigravity' ? 'Extra' : 'Extra high';
  }
  return value[0].toUpperCase() + value.slice(1);
}

function manifestModelOptions(spec: Json, profileName: unknown, driver: string): ProviderOptionSpec[] {
  const fallback = modelOptions(driver);
  if (typeof profileName !== 'string' || !profileName) return fallback;
  const profiles = record(spec.profiles);
  const profile = record(profiles[profileName]);
  const descriptors = list(record(profile.capabilities).optionDescriptors);
  if (!descriptors.length) return fallback;
  const primaryId = optionSpecs.get(driver)?.[0];
  const parsed: ProviderOptionSpec[] = [];
  for (const rawDesc of descriptors) {
    const desc = record(rawDesc);
    if (desc.type !== 'select' || typeof desc.id !== 'string' || !identifier(desc.id)) continue;
    if (primaryId && desc.id !== primaryId && !KNOWN_EFFORT_KEYS.has(desc.id)) continue;
    const rawOpts = list(desc.options);
    const values: { value: string; label: string }[] = [];
    let defaultValue = '';
    for (const rawOpt of rawOpts) {
      const opt = record(rawOpt);
      const val = typeof opt.id === 'string' ? opt.id : typeof opt.value === 'string' ? opt.value : '';
      if (!val || !identifier(val)) continue;
      values.push({ value: val, label: label(opt.label, formatOptionValueLabel(driver, val)) });
      if (opt.isDefault === true) defaultValue = val;
    }
    if (values.length > 0) {
      parsed.push({
        id: desc.id,
        label: label(desc.label, optionSpecs.get(driver)?.[1] ?? desc.id),
        defaultValue: defaultValue || values[0].value,
        values,
      });
    }
  }
  return parsed.length > 0 ? parsed : fallback;
}

function modelOptions(driver: string): ProviderOptionSpec[] {
  const spec = optionSpecs.get(driver);
  if (!spec) return [];
  const [id, optionLabel, defaultValue, levels] = spec;
  const values = levels.map((value) => ({
    value,
    label: formatOptionValueLabel(driver, value),
  }));
  return [{ id, label: optionLabel, defaultValue, values }];
}

function liveModelOptions(rawOptions: unknown, driver: string): ProviderOptionSpec[] {
  const items = list(rawOptions);
  if (!items.length) return [];
  const primaryId = optionSpecs.get(driver)?.[0];
  const parsed: ProviderOptionSpec[] = [];
  for (const rawOpt of items) {
    const desc = record(rawOpt);
    const optId = typeof desc.id === 'string' ? desc.id : '';
    if (!optId || !identifier(optId)) continue;
    if (primaryId && optId !== primaryId && !KNOWN_EFFORT_KEYS.has(optId)) continue;
    if (!primaryId && !KNOWN_EFFORT_KEYS.has(optId)) continue;

    const rawValues = list(desc.values ?? desc.options ?? desc.choices);
    const values: { value: string; label: string }[] = [];
    let explicitDefault = '';
    for (const rawVal of rawValues) {
      if (typeof rawVal === 'string') {
        if (!identifier(rawVal)) continue;
        values.push({ value: rawVal, label: formatOptionValueLabel(driver, rawVal) });
      } else {
        const opt = record(rawVal);
        const val =
          typeof opt.value === 'string'
            ? opt.value
            : typeof opt.id === 'string'
              ? opt.id
              : '';
        if (!val || !identifier(val)) continue;
        values.push({ value: val, label: label(opt.label, formatOptionValueLabel(driver, val)) });
        if (opt.isDefault === true) explicitDefault = val;
      }
    }
    if (values.length === 0) continue;
    const rawDefault =
      typeof desc.defaultValue === 'string'
        ? desc.defaultValue
        : typeof desc.default === 'string'
          ? desc.default
          : explicitDefault;
    const defaultValue = values.some((v) => v.value === rawDefault)
      ? rawDefault
      : values[0].value;
    parsed.push({
      id: optId,
      label: label(desc.label, optionSpecs.get(driver)?.[1] ?? optId),
      defaultValue,
      values,
    });
  }
  return parsed;
}

function record(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && isValidProviderOrModel(value) &&
    !value.includes('..') && !Object.hasOwn(Object.prototype, value);
}

function label(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
    ? value.trim().slice(0, 120) : fallback;
}

function badge(name: string, driver: string): string {
  const parts = name.toUpperCase().match(/\p{L}+/gu) ?? [];
  const initials = parts.length > 1 ? parts.map((part) => part[0]).join('') : parts[0] ?? '';
  return Array.from(initials + driver.toUpperCase().replace(/[^A-Z]/g, '') + 'XX').slice(0, 2).join('');
}

function absolutePath(raw: string): string | null {
  if (!raw || /[\u0000-\u001f\u007f\\]/.test(raw) || raw.split('/').includes('..')) return null;
  const expanded = raw === '~' || raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(1)) : raw;
  return path.isAbsolute(expanded) ? path.normalize(expanded) : null;
}

function dataDir(config: Config): string | null {
  const raw = config.t3DataDir ?? '~/.t3/userdata';
  return typeof raw === 'string' ? absolutePath(raw) : null;
}

// `{}` when there is no such file, and null when it is there and cannot be read.
// Never log the parse error. It can contain a fragment of the settings file.
function readJsonFile(directory: string, filename: string): Json | null {
  try {
    const file = path.join(directory, filename);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return {};
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
    return record(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

function readJson(directory: string, filename: string): Json {
  return readJsonFile(directory, filename) ?? {};
}

/** Whether T3's settings file is there and cannot be read. No plan resolves then, whatever T3 lists. */
export function t3SettingsUnread(config: Config): boolean {
  const directory = dataDir(config);
  return directory !== null && readJsonFile(directory, 'settings.json') === null;
}

function instances(settings: Json): [string, Json][] {
  const source = settings.providerInstances;
  const entries: [unknown, unknown][] = Array.isArray(source)
    ? source.map((item) => [record(item).providerInstanceId ?? record(item).id, item])
    : Object.entries(record(source));
  return entries.flatMap(([id, item]): [string, Json][] => {
    const entry = record(item);
    return identifier(id) && identifier(entry.driver) && !id.includes('/') && !entry.driver.includes('/')
      ? [[id, entry]] : [];
  });
}

const fallbackModels = new Map<string, string[]>([
  ['claudeAgent', ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']],
  ['codex', ['gpt-6.2-sol']],
  ['antigravity', ['gemini-4-neon', 'gemini-4-carbon']],
]);

/**
 * Unwraps `~/.t3/userdata/model-manifest.json`, which T3 wraps in
 * `{ fetchedAtMs, manifest: { providers, currentModels, ... } }`, while
 * still tolerating direct unwrapped `{ providers, currentModels }` payloads.
 */
export function unwrapModelManifest(raw: unknown): Json {
  const outer = record(raw);
  if (outer.manifest && typeof outer.manifest === 'object' && !Array.isArray(outer.manifest)) {
    return outer.manifest as Json;
  }
  return outer;
}

function manifestModels(manifest: Json, driver: string) {
  const providers = record(manifest.providers);
  const spec = record(providers[driver]);
  const entries = list(spec.models ?? providers[driver] ?? record(manifest.models)[driver]);
  const current = list(record(manifest.currentModels)[driver]);
  return { spec, entries, current };
}

function retiredModelIds(models: unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const model of models) {
    const item = record(model);
    const status = String(item.status ?? '').trim().toLowerCase();
    if (item.enabled === false || item.retired === true || item.deprecated === true ||
        item.hidden === true || RETIRED_STATUSES.has(status)) {
      for (const id of [item.slug, item.id]) if (identifier(id)) ids.add(id);
    }
  }
  return ids;
}

function modelsFor(settings: Json, manifest: Json, id: string, driver: string, instance: Json): ProviderModelSpec[] {
  const { spec, entries, current } = manifestModels(manifest, driver);
  const custom = list(record(instance.config).customModels ?? instance.customModels);
  const names = new Map<string, string>();
  const profilesBySlug = new Map<string, unknown>();
  const retiredSlugs = retiredModelIds([...entries, ...current, ...custom]);
  const models = new Map<string, string>();
  const prefs = record(record(settings.providerModelPreferences)[id]);
  const hidden = new Set(list(prefs.hiddenModels).filter(identifier));

  function addModel(raw: unknown, target = models) {
    const item = record(raw);
    const slug = typeof raw === 'string' ? raw : item.slug ?? item.id;
    if (!identifier(slug) || retiredSlugs.has(slug)) return;
    if (item.profile !== undefined) profilesBySlug.set(slug, item.profile);
    target.set(slug, label(item.name ?? item.label, names.get(slug) ?? slug));
  }

  for (const model of entries) addModel(model, names);
  for (const model of current.length ? current : entries) addModel(model);
  // An explicitly retired catalog is authoritative, even when no models remain.
  if (!entries.length && !current.length) {
    for (const raw of [settings.defaultModelSelection, settings.fallbackModelSelection]) {
      const selection = record(raw);
      if (selection.instanceId === id || selection.providerInstanceId === id) {
        if (!retiredModelIds([selection.model]).size) addModel(selection.model);
      }
    }
    for (const model of fallbackModels.get(driver) ?? []) addModel(model);
  }
  for (const model of custom) addModel(model);

  const order = new Set([
    ...list(prefs.modelOrder).filter(identifier),
    record(spec.defaults).chat,
    ...models.keys(),
  ]);
  return [...order].flatMap((slug) =>
    typeof slug === 'string' && models.has(slug) && !hidden.has(slug)
      ? [{
          id: slug, label: models.get(slug)!, ...(slug === record(spec.defaults).chat ? { isDefault: true as const } : {}),
          options: manifestModelOptions(spec, profilesBySlug.get(slug), driver),
        }] : []
  );
}

interface ParsedLiveProvider {
  providerInstanceId: string;
  driver: string;
  displayName: string;
  disabled: boolean;
  /** T3 looked for its program and did not find it. */
  missing: boolean;
  retired: Set<string>;
  models: ProviderModelSpec[];
}

export function parseOrchestratorCapabilities(
  payload: unknown,
  manifest: Json = {}
): Map<string, ParsedLiveProvider> {
  const root = record(payload);
  const rawProviders = list(root.providers);
  const out = new Map<string, ParsedLiveProvider>();
  for (const raw of rawProviders) {
    const item = record(raw);
    const id = item.providerInstanceId ?? item.id;
    const driver = item.driverKind ?? item.driver;
    if (!identifier(id) || !identifier(driver) || id.includes('/') || driver.includes('/')) continue;
    const constraints = list(item.constraints).filter((c): c is string => typeof c === 'string');
    const disabled =
      item.enabled === false ||
      constraints.some((c) => /\bdisabled\b/i.test(c));
    // Before T3 has looked, it says the same and nothing more. A finding brings its reason with it.
    const missing = item.installed === false ||
      (constraints.length > 1 && constraints.some((c) => /\bexecutable is not installed\b/i.test(c)));
    const { entries, current } = manifestModels(manifest, driver);
    const liveModels = list(item.models);
    const retired = retiredModelIds([...entries, ...current, ...liveModels]);
    const manifestLabels = new Map<string, string>();
    for (const rawModel of entries) {
      const model = record(rawModel);
      const slug = model.slug ?? model.id;
      if (identifier(slug) && !retired.has(slug)) manifestLabels.set(slug, label(model.name ?? model.label, slug));
    }
    const models: ProviderModelSpec[] = [];
    const seenModels = new Set<string>();
    for (const rawModel of liveModels) {
      const m = record(rawModel);
      const slug = typeof rawModel === 'string' ? rawModel : m.id ?? m.slug;
      if (!identifier(slug) || retired.has(slug) || seenModels.has(slug)) continue;
      seenModels.add(slug);
      models.push({
        id: slug,
        label: label(m.label ?? m.name, manifestLabels.get(slug) ?? slug),
        ...(m.isDefault === true ? { isDefault: true as const } : {}),
        options: liveModelOptions(m.options, driver),
      });
    }
    out.set(id, {
      providerInstanceId: id,
      driver,
      displayName: label(item.displayName, id),
      disabled,
      missing,
      retired,
      models,
    });
  }
  return out;
}

function mergeCatalogEntries(
  settings: Json,
  manifest: Json,
  store: StatusReader,
  liveProviders?: ReadonlyMap<string, ParsedLiveProvider> | null
): ProviderCatalogEntry[] {
  const statuses = new Map(store.listSubscriptions().map((s) => [s.providerId, s.state]));
  const settingsEntries = instances(settings);
  const settingsMap = new Map(settingsEntries);
  const orderedIds: string[] = settingsEntries.map(([id]) => id);
  if (liveProviders) {
    for (const id of liveProviders.keys()) {
      if (!settingsMap.has(id)) orderedIds.push(id);
    }
  }

  const out: ProviderCatalogEntry[] = [];
  for (const providerInstanceId of orderedIds) {
    const instance = settingsMap.get(providerInstanceId) ?? {};
    const live = liveProviders?.get(providerInstanceId);
    const driver = (live?.driver ?? instance.driver) as string | undefined;
    if (!driver || !identifier(driver)) continue;

    const displayName = label(instance.displayName ?? live?.displayName, providerInstanceId);
    const state = statuses.get(providerInstanceId);
    const enabled =
      instance.enabled === false || live?.disabled === true
        ? false
        : instance.enabled === undefined || instance.enabled === true;

    let models: ProviderModelSpec[];
    if (live) {
      // Live orchestrator_capabilities ALWAYS takes precedence so stale/retired manifest models
      // never leak back in when T3 reports live models for this provider instance.
      const prefs = record(record(settings.providerModelPreferences)[providerInstanceId]);
      const hidden = new Set(list(prefs.hiddenModels).filter(identifier));
      const byId = new Map<string, ProviderModelSpec>(live.models.map((m) => [m.id, m]));
      const custom = list(record(instance.config).customModels ?? instance.customModels);
      const retiredCustom = retiredModelIds(custom);
      for (const rawCustom of custom) {
        const item = record(rawCustom);
        const slug = typeof rawCustom === 'string' ? rawCustom : item.slug ?? item.id;
        if (!identifier(slug) || live.retired.has(slug) || retiredCustom.has(slug) || byId.has(slug)) continue;
        byId.set(slug, {
          id: slug,
          label: label(item.name ?? item.label, slug),
          options: modelOptions(driver),
        });
      }
      const order = new Set<string>([
        ...list(prefs.modelOrder).filter(identifier),
        ...byId.keys(),
      ]);
      models = [...order].flatMap((slug) => {
        const m = byId.get(slug);
        return m && !hidden.has(slug) ? [m] : [];
      });
    } else {
      models = modelsFor(settings, manifest, providerInstanceId, driver, instance);
    }

    out.push({
      providerInstanceId,
      driver,
      displayName,
      shortBadge: badge(displayName, driver),
      accentColor:
        typeof instance.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(instance.accentColor)
          ? instance.accentColor
          : null,
      enabled,
      status:
        state === 'can_serve'
          ? 'ok'
          : state === 'limited' || state === 'signed_out'
            ? state
            : 'unknown',
      models,
      ...(live?.missing && !settingsMap.has(providerInstanceId) ? { unused: true as const } : {}),
    });
  }
  return out;
}

/** The providers T3 sent over a paired connection, in the shape of its other list. */
function namedBy(t3: readonly T3ProviderLimits[], manifest: Json = {}) {
  return parseOrchestratorCapabilities({
    providers: t3.map((p) => ({
      providerInstanceId: p.instanceId, driver: p.driver, displayName: p.displayName, models: p.models,
      installed: p.installed, enabled: p.enabled,
    })),
  }, manifest);
}

/** The plans of another machine, as its T3 names them. No file and no check on this computer is about those. */
export function machineCatalog(t3: readonly T3ProviderLimits[]): ProviderCatalogEntry[] {
  const signedOut = t3.filter(({ auth }) => auth === 'unauthenticated').map(({ instanceId }) => ({ providerId: instanceId, state: 'signed_out' as const }));
  return mergeCatalogEntries({}, {}, { listSubscriptions: () => signedOut }, namedBy(t3));
}

/** Only the fields constructed here can cross the API boundary. */
export function getProviderCatalog(config: Config, store: StatusReader): ProviderCatalogEntry[] {
  const directory = dataDir(config);
  if (!directory) return [];
  const settings = readJson(directory, 'settings.json');
  const manifest = unwrapModelManifest(readJson(directory, 'model-manifest.json'));
  return mergeCatalogEntries(settings, manifest, store, null);
}

const DEFAULT_LIVE_CATALOG_TTL_MS = 30_000;

export class ProviderCatalogService {
  private livePayload: unknown = null;
  private liveFetchedAtMs = 0;
  /** The T3 profile the live answer was read under: another profile's answer is never reused. */
  private liveProfile: string | null = null;
  /** Counts the reads of T3, and names the one whose answer is kept: an older one never replaces it. */
  private asked = 0;
  private liveAsked = 0;
  private inFlightProfile: string | null = null;
  private lastCatalogHash: string | null = null;
  private inFlight: Promise<unknown | null> | null = null;

  /**
   * `live` says whether the catalog may ask T3 itself. Asking runs the `t3` command and opens a
   * session in T3, so a new install reads only T3's files until the operator finishes setup.
   */
  constructor(
    private readonly config: Config,
    private readonly mcpClient: T3McpClient | null,
    private readonly ttlMs = DEFAULT_LIVE_CATALOG_TTL_MS,
    private readonly live: () => boolean = () => true,
    /** The plans as T3 names them over its paired connection. It knows names of models that are in no file. */
    private readonly fromConnection: () => readonly T3ProviderLimits[] = () => []
  ) {}

  invalidate(): void {
    this.liveFetchedAtMs = 0;
  }

  private buildFromCache(store: StatusReader, livePayload: unknown | null): ProviderCatalogEntry[] {
    const directory = dataDir(this.config);
    const settings = directory ? readJson(directory, 'settings.json') : {};
    const manifest = directory ? unwrapModelManifest(readJson(directory, 'model-manifest.json')) : {};
    const liveProviders = livePayload ? parseOrchestratorCapabilities(livePayload, manifest) : null;
    if (!directory && (!liveProviders || liveProviders.size === 0)) return [];
    const named = namedBy(this.fromConnection());
    const entries = mergeCatalogEntries(settings, manifest, store, liveProviders && liveProviders.size > 0 ? liveProviders : null).map((entry) => {
      const names = new Map(named.get(entry.providerInstanceId)?.models.map(({ id, label: name }) => [id, name]));
      return { ...entry, models: entry.models.map((model) => (model.label === model.id ? { ...model, label: names.get(model.id) ?? model.id } : model)) };
    });
    const profile = this.profileNow();
    return profile ? entries.map((entry) => ({ ...entry, profile })) : entries;
  }

  private async fetchLivePayload(forceRefresh: boolean): Promise<unknown | null> {
    if (!this.mcpClient || !this.live()) return null;
    const now = Date.now();
    const profile = this.profileNow();
    if (!forceRefresh && this.livePayload !== null && this.liveProfile === profile && now - this.liveFetchedAtMs < this.ttlMs) {
      return this.livePayload;
    }
    // "Check again" wants T3 as it is now, so it never joins a read that started before it.
    if (this.inFlight && this.inFlightProfile === profile && !forceRefresh) return this.inFlight;
    this.inFlightProfile = profile;
    const asked = ++this.asked;

    const request: Promise<unknown | null> = this.mcpClient
      .callTool<unknown>('orchestrator_capabilities', {}, { timeoutMs: 7_000 })
      .then((res) => {
        if (res.ok && res.data && typeof res.data === 'object') {
          const parsed = parseOrchestratorCapabilities(res.data);
          // An answer that lands after the folder moved to another profile is not kept, so it never
          // replaces the newer profile's own answer.
          if (parsed.size > 0 && this.profileNow() === profile) {
            if (asked < this.liveAsked) return this.livePayload;
            this.livePayload = res.data;
            this.liveFetchedAtMs = Date.now();
            this.liveProfile = profile;
            this.liveAsked = asked;
            return this.livePayload;
          }
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        // A read for another profile may have started since: leave that one in place.
        if (this.inFlight === request) this.inFlight = null;
      });
    this.inFlight = request;
    return request;
  }

  /** The T3 profile the folder on disk names now, or null with no folder. */
  private profileNow(): string | null {
    const directory = dataDir(this.config);
    return directory ? readEnvironmentId(directory) : null;
  }

  /** The last live answer, only while the folder names the profile it was read under. */
  private livePayloadForProfile(): unknown | null {
    return this.livePayload !== null && this.liveProfile === this.profileNow() ? this.livePayload : null;
  }

  async getCatalog(
    store: StatusReader,
    opts?: { forceRefresh?: boolean }
  ): Promise<{ providers: ProviderCatalogEntry[]; source: 'live' | 'fallback'; changed: boolean }> {
    const asked = this.profileNow();
    const answer = await this.fetchLivePayload(opts?.forceRefresh === true);
    // An answer read under a profile the folder no longer names is dropped, and a failed refresh
    // falls back to the last answer only when it is this profile's own.
    const live = answer !== null && this.profileNow() === asked ? answer : null;
    const providers = this.buildFromCache(store, live ?? this.livePayloadForProfile());
    const hash = createHash('sha256').update(JSON.stringify(providers)).digest('hex');
    const changed = this.lastCatalogHash !== null && this.lastCatalogHash !== hash;
    this.lastCatalogHash = hash;
    return {
      providers,
      source: live ? 'live' : 'fallback',
      changed,
    };
  }

  /**
   * The providers as T3 lists them over its paired connection. That list has the plans T3 has without
   * any settings too, and it may be read during a first setup, when `getCatalog` reads only files. T3
   * names no models for a plan that is signed out: its card still needs one, so the files give it.
   */
  fromT3(store: StatusReader, t3: readonly T3ProviderLimits[]): ProviderCatalogEntry[] {
    const directory = dataDir(this.config);
    const settings = directory ? readJson(directory, 'settings.json') : {};
    const manifest = directory ? unwrapModelManifest(readJson(directory, 'model-manifest.json')) : {};
    const named = new Map(instances(settings));
    return mergeCatalogEntries(settings, manifest, store, namedBy(t3, manifest)).map((entry) => entry.models.length ? entry : {
      ...entry,
      models: modelsFor(settings, manifest, entry.providerInstanceId, entry.driver, named.get(entry.providerInstanceId) ?? {}),
    });
  }

  getCachedCatalog(store: StatusReader): ProviderCatalogEntry[] {
    return this.buildFromCache(store, this.livePayloadForProfile());
  }

  async validateOptions(
    store: StatusReader | undefined,
    providerId: string | undefined,
    modelId: string | undefined,
    options: Record<string, string> | undefined
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const reader = store ?? { listSubscriptions: () => [] };
    // Refresh expired capabilities before accepting a locally valid model.
    // A transient outage must not undo the last known live exclusions.
    if (providerId && this.mcpClient && (this.livePayload !== null || this.getCachedCatalog(reader).length)) {
      await this.fetchLivePayload(false);
    }
    return validateOptionsAgainstCatalog(this.getCachedCatalog(reader), providerId, modelId, options);
  }
}

// Resolve existing parents too. A new directory under a symlink must stay inside a trusted root.
function canonicalPath(file: string): string | null {
  let current = file;
  while (true) {
    try {
      if (fs.lstatSync(current, { throwIfNoEntry: false })) {
        return path.join(fs.realpathSync(current), path.relative(current, file));
      }
    } catch {
      return null;
    }
    if (current === path.dirname(current)) return null;
    current = path.dirname(current);
  }
}

function within(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

/** The plans T3 has without any settings, each named after its driver, with the program's own folder. */
export const T3_OWN_PLANS = new Set(['codex', 'claudeAgent']);

/**
 * One provider as T3's settings name it, or as T3 has it by itself when they do not. Null when neither
 * holds, or when that cannot be told: the settings are there and cannot be read, or still name the
 * provider in a way this does not read, such as the layout T3 rewrites when it starts.
 */
function t3Instance(directory: string, id: string): Json | null {
  const settings = readJsonFile(directory, 'settings.json');
  if (!settings) return null;
  const matches = instances(settings).filter(([name]) => name === id);
  if (matches.length) return matches.length === 1 ? matches[0][1] : null;
  const unclear = Array.isArray(settings.providerInstances) ||
    [settings.providerInstances, settings.providers].some((named) => Object.hasOwn(record(named), id));
  // Only a folder T3 has started in says anything about T3.
  return T3_OWN_PLANS.has(id) && !unclear && readEnvironmentId(directory) !== 'local' ? { driver: id } : null;
}

/** Names of variables that say where the requests of any program go, or which home folder it signs in from. */
const ANY_PROGRAM = /^(?:HOME|(?:HTTPS?|ALL|NO)_PROXY)$/i;
/** Those of the clouds that Claude Code can sign in through. Its own files may tell it to. */
const CLOUDS =
  /^(?:AWS_|GOOGLE_(?:APPLICATION|CLOUD)_|GCLOUD_|CLOUDSDK_|CLOUD_ML_|VERTEX_|AZURE_(?:CLIENT|TENANT|AUTHORITY|FEDERATED|USERNAME|PASSWORD))/i;
/** Whether a variable with this name says who signs in or where requests go. */
type Names = (name: string) => boolean;
const named = (...patterns: RegExp[]): Names => (name) => patterns.some((pattern) => pattern.test(name));
/**
 * The folder each program uses while nothing names another one, the variable that names one, and the names of
 * variables that say who signs in or where requests go. A run has no tools, so what is for a tool or for another
 * program does not count.
 */
const CLAUDE = ['.claude', 'CLAUDE_CONFIG_DIR', named(ANY_PROGRAM, CLOUDS, /ANTHROPIC|CLAUDE/i)] as const;
const PROGRAMS: Readonly<Record<string, readonly [folder: string, variable: string, account: Names]>> = {
  claudeAgent: CLAUDE, claude: CLAUDE, codex: ['.codex', 'CODEX_HOME', named(ANY_PROGRAM, /OPENAI|CODEX|CHATGPT/i)],
};
/** Those of Antigravity. T3 gives each of its plans a folder, and takes some variables away before it starts one. */
const GOOGLE = named(ANY_PROGRAM, /^(?:AGY|ANTIGRAVITY|JETSKI|B?AICODE|GEMINI|GOOGLE|GCLOUD|CLOUDSDK|CLOUD_CODE)_|_(?:ENDPOINT|OVERRIDE)_URL$/i);
const ANTIGRAVITY: Names = (name) => GOOGLE(name) && !takenOut(name);
/** Launch arguments that do the same. */
const OWN_ROUTE =
  /(?:^|\s)(?:--(?:settings|setting-sources|bare|profile|oss|local-provider)(?![\w-])|-p)|\bprofiles?\s*[.=]|model_provider|_base_url|credentials_store/;

/** Why tidying cannot use a plan that T3 has, and what to do. No value of a setting is in here, only the name of a variable. */
export const OTHER_AGENT: PlanProblem = { reason: 'Tidying runs on Claude, Codex and Antigravity plans only.', advice: null };
export const TURNED_OFF: PlanProblem = { reason: 'It is turned off in T3.', advice: 'Turn it on there.' };
export const UNCLEAR: PlanProblem = { reason: "T3's settings do not say how it starts.", advice: 'Restart T3, then check again.' };
const UNREAD: PlanProblem = {
  reason: "T3's settings file could not be read.", advice: 'If settings.json is a link, put the file itself in its place.',
};
const FOLDER: PlanProblem = { reason: 'Its folder has to be inside your home folder.', advice: 'Enter the full path of one there in T3.' };
const PROGRAM: PlanProblem = { reason: 'Its Binary path in T3 is no full path.', advice: 'Enter the full path there.' };
const OWN_ARGUMENTS: PlanProblem = {
  reason: 'Tidying cannot use its launch arguments from T3.', advice: 'A plan without them can tidy.',
};
/** A key costs money for each use. That of a company needs a project as well, and no run on one was tried. */
const OTHER_SIGN_IN: PlanProblem = {
  reason: 'Its sign-in method in T3 is not "Google account".', advice: 'An Antigravity plan that has it can tidy.',
};
const secretOf = (variable: string): PlanProblem => ({
  reason: `Only T3 can read its secret variable ${variable}.`, advice: 'A plan that signs in without it can tidy.',
});
/** T3 holds this sign-in, in a place of its own that nothing here reads. */
const signInOf = (id: string): PlanProblem => ({
  reason: 'T3 keeps this sign-in to itself.',
  advice: id === 'codex'
    ? 'To use this account, add Codex once more in T3, under Settings, Providers, and sign in there.'
    : 'To use this account, sign in to Codex itself. In T3 that is under Settings, Providers, Codex.',
});

/** The variables T3 gives a plan, and the name of a secret one, by `account`, without which a run could use another account. */
function variablesOf(instance: Json, account: Names): { variables: Record<string, string>; secret: string | null } {
  const variables: Record<string, string> = {};
  let secret: string | null = null;
  for (const item of list(instance.environment).map(record)) {
    const { name, value } = item;
    if (typeof name !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(name)) continue;
    if (item.sensitive || item.valueRedacted || item.secret !== undefined) {
      if (account(name)) secret ??= name;
    } else {
      variables[name] = typeof value === 'string' ? value : '';
    }
  }
  return { variables, secret };
}

/**
 * Server-only. How T3 starts one plan's own program, or why tidying cannot start it the same way. A missing or
 * unsafe profile must not select a fallback account, and nothing resolves while the T3 data folder is another
 * profile than the one this inbox is bound to, so one profile's conversations never run through another
 * profile's account.
 */
export function resolveProviderHomePath(config: Config, providerInstanceId: string): ProviderHome | PlanProblem {
  const refused = t3ProfileProblem(config);
  if (refused) return { reason: refused, advice: null };
  const directory = dataDir(config);
  const instance = directory && identifier(providerInstanceId) ? t3Instance(directory, providerInstanceId) : null;
  if (!directory || !instance) return t3SettingsUnread(config) ? UNREAD : UNCLEAR;
  if (instance.enabled !== undefined && instance.enabled !== true) return TURNED_OFF;
  const driver = instance.driver as string;
  const usual = Object.hasOwn(PROGRAMS, driver) ? PROGRAMS[driver] : null;
  if (!usual && driver !== 'antigravity') return OTHER_AGENT;
  const options = record(instance.config);
  if (driver === 'codex' && options.setupMode === 'managed') return signInOf(providerInstanceId);
  if (driver === 'antigravity' && (options.authMethod || 'oauth-personal') !== 'oauth-personal') return OTHER_SIGN_IN;
  const { variables, secret } = variablesOf(instance, usual ? usual[2] : ANTIGRAVITY);
  if (secret) return secretOf(secret);
  if (typeof options.launchArgs === 'string' && OWN_ROUTE.test(options.launchArgs)) return OWN_ARGUMENTS;

  // T3's own order. It passes the folder of a variable on as it stands there, but for the ~ of the home folder.
  const typed = (value: unknown) => (typeof value === 'string' ? value.trim() : value);
  const shadow = driver === 'codex' ? typed(options.shadowHomePath) : undefined;
  const set = shadow || typed(options.homePath) || typed(instance.homePath);
  const fromVariable = set || !usual ? '' : variables[usual[1]] ?? '';
  // HOME is passed on as it stands, with any ~ in it, so only a full path names a folder that can be checked.
  const own = variables.HOME ?? os.homedir();
  const home = set || fromVariable || (usual
    ? path.isAbsolute(own) && path.join(own, usual[0])
    : path.join(directory, 'providers', driver, createHash('sha256').update(providerInstanceId).digest('hex')));
  const absolute = typeof home === 'string' ? absolutePath(home) : null;
  if (!absolute) return FOLDER;
  const root = within(absolute, directory) ? directory : os.homedir();
  const realRoot = canonicalPath(root);
  const homePath = canonicalPath(absolute);
  if (!homePath || !realRoot || !within(absolute, root) || !within(homePath, realRoot)) return FOLDER;

  const binary = options.binaryPath ?? instance.binaryPath ?? '';
  let binaryPath: string | null = null;
  if (binary) {
    if (typeof binary === 'string') binaryPath = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(binary) ? binary : absolutePath(binary);
    if (!binaryPath) return PROGRAM;
  } else if (usual) {
    binaryPath = driver === 'codex' ? 'codex' : 'claude';
  }
  const namedHome = set ? path.resolve(absolute) : fromVariable ? fromVariable.replace(/^~(?=\/|$)/, () => os.homedir()) : null;
  return { driver, homePath, namedHome, binaryPath, variables };
}

const KNOWN_EFFORT_KEYS = new Set(['effort', 'reasoningEffort', 'thought_level']);
/** Whether a choice of a model is its effort. */
export const isEffort = (id: string): boolean => KNOWN_EFFORT_KEYS.has(id);
const KNOWN_EFFORT_VALUES = new Set([
  'auto',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'ultrathink',
  'ultracode',
  'persistent',
]);

export function validateOptionsAgainstCatalog(
  catalog: readonly ProviderCatalogEntry[],
  providerId: string | undefined,
  modelId: string | undefined,
  options: Record<string, string> | undefined
): { ok: true } | { ok: false; error: string } {
  const opts = options ?? {};
  for (const [key, value] of Object.entries(opts)) {
    if (key.startsWith('-') || value.startsWith('-')) {
      return { ok: false, error: `Invalid option "${key}=${value}"` };
    }
  }
  if (catalog.length > 0 && providerId) {
    const entry = catalog.find((item) => item.providerInstanceId === providerId);
    if (!entry) {
      return { ok: false, error: `Unknown provider "${providerId}"` };
    }
    if (!entry.enabled) {
      return { ok: false, error: `Provider "${providerId}" is disabled` };
    }
    const model = modelId ? entry.models.find((m) => m.id === modelId) : undefined;
    if (modelId && !model) {
      return {
        ok: false,
        error: `Model "${modelId}" is not available on provider "${providerId}"`,
      };
    }
    const allowedSpecs = model ? model.options : modelOptions(entry.driver);
    const byId = new Map(allowedSpecs.map((spec) => [spec.id, new Set(spec.values.map((v) => v.value))]));
    for (const [key, value] of Object.entries(opts)) {
      const allowedValues = byId.get(key);
      if (!allowedValues) {
        return { ok: false, error: `Option "${key}" is not supported by provider "${providerId}"` };
      }
      if (!allowedValues.has(value)) {
        return {
          ok: false,
          error: `Unsupported value "${value}" for option "${key}" on provider "${providerId}"`,
        };
      }
    }
    return { ok: true };
  }
  for (const [key, value] of Object.entries(opts)) {
    if (!KNOWN_EFFORT_KEYS.has(key)) {
      return { ok: false, error: `Unsupported option "${key}"` };
    }
    if (!KNOWN_EFFORT_VALUES.has(value)) {
      return { ok: false, error: `Unsupported effort value "${value}" for option "${key}"` };
    }
  }
  return { ok: true };
}

/**
 * Validates requested thread model options against the discovered provider catalog.
 * When a provider exists in the catalog, only options and values explicitly supported by
 * that provider/model are allowed. Even for uncataloged test providers, rejects leading
 * hyphens and unsupported values on known effort keys.
 */
export function validateProviderModelOptions(
  config: Config,
  store: StatusReader | undefined,
  providerId: string | undefined,
  modelId: string | undefined,
  options: Record<string, string> | undefined
): { ok: true } | { ok: false; error: string } {
  const catalog = getProviderCatalog(config, store ?? { listSubscriptions: () => [] });
  return validateOptionsAgainstCatalog(catalog, providerId, modelId, options);
}
