import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isValidProviderOrModel } from '../actions/t3-dispatch.js';
import type { RuntimeConfig, SubscriptionStatus } from '../types.js';

export interface ProviderOptionSpec {
  id: string;
  label: string;
  values: { value: string; label: string }[];
  defaultValue: string;
}

export interface ProviderModelSpec {
  id: string;
  label: string;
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
}

export interface ProviderHome {
  driver: string;
  homePath: string;
  /** null means T3 manages the executable. Do not invoke a different account by default. */
  binaryPath: string | null;
}

type Config = Pick<RuntimeConfig, 't3DataDir'>;
type Json = Record<string, unknown>;
type StatusReader = { listSubscriptions(): Pick<SubscriptionStatus, 'providerId' | 'state'>[] };

const optionSpecs = new Map<string, [string, string, string, string[]]>([
  ['claudeAgent', ['effort', 'Effort', 'medium', ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink']]],
  ['codex', ['reasoningEffort', 'Reasoning Effort', 'high', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']]],
  ['antigravity', ['thought_level', 'Thinking Level', 'medium', ['low', 'medium', 'high', 'xhigh']]],
]);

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
      values.push({ value: val, label: label(opt.label, val) });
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
  const [id, label, defaultValue, levels] = spec;
  const values = levels.map((value) => ({
    value,
    label: value === 'xhigh'
      ? driver === 'antigravity' ? 'Extra' : 'Extra high'
      : value[0].toUpperCase() + value.slice(1),
  }));
  return [{ id, label, defaultValue, values }];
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

// Never log the parse error. It can contain a fragment of the settings file.
function readJson(directory: string, filename: string): Json {
  try {
    const file = path.join(directory, filename);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return {};
    return record(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return {};
  }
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
  ['antigravity', ['gemini-4-carbon']],
]);

function modelsFor(settings: Json, manifest: Json, id: string, driver: string, instance: Json): ProviderModelSpec[] {
  const providers = record(manifest.providers);
  const spec = record(providers[driver]);
  const current = list(record(manifest.currentModels)[driver]).filter(identifier);
  const names = new Map<string, string>();
  const profilesBySlug = new Map<string, unknown>();
  const models = new Map<string, string>();
  const prefs = record(record(settings.providerModelPreferences)[id]);
  const hidden = new Set(list(prefs.hiddenModels).filter(identifier));

  function addModel(raw: unknown, target = models) {
    const item = record(raw);
    const slug = typeof raw === 'string' ? raw : item.slug ?? item.id;
    if (!identifier(slug) || item.enabled === false) return;
    if (item.profile !== undefined) profilesBySlug.set(slug, item.profile);
    target.set(slug, label(item.name ?? item.label, names.get(slug) ?? slug));
  }

  const entries = list(spec.models ?? providers[driver] ?? record(manifest.models)[driver]);
  for (const model of entries) addModel(model, names);
  if (current.length) {
    for (const slug of current) addModel(slug);
  } else {
    for (const model of entries) {
      if (!['retired', 'deprecated', 'hidden', 'legacy'].includes(String(record(model).status))) addModel(model);
    }
  }
  if (!models.size) {
    for (const raw of [settings.defaultModelSelection, settings.fallbackModelSelection]) {
      const selection = record(raw);
      if (selection.instanceId === id || selection.providerInstanceId === id) addModel(selection.model);
    }
    for (const model of fallbackModels.get(driver) ?? []) addModel(model);
  }
  for (const model of list(record(instance.config).customModels ?? instance.customModels)) addModel(model);

  const order = new Set([
    ...list(prefs.modelOrder).filter(identifier),
    record(spec.defaults).chat,
    ...models.keys(),
  ]);
  return [...order].flatMap((slug) =>
    typeof slug === 'string' && models.has(slug) && !hidden.has(slug)
      ? [{ id: slug, label: models.get(slug)!, options: manifestModelOptions(spec, profilesBySlug.get(slug), driver) }] : []
  );
}

/** Only the fields constructed here can cross the API boundary. */
export function getProviderCatalog(config: Config, store: StatusReader): ProviderCatalogEntry[] {
  const directory = dataDir(config);
  if (!directory) return [];
  const settings = readJson(directory, 'settings.json');
  const file = readJson(directory, 'model-manifest.json');
  const manifest = record(file.manifest ?? file);
  const statuses = new Map(store.listSubscriptions().map((s) => [s.providerId, s.state]));
  return instances(settings).map(([providerInstanceId, instance]) => {
    const driver = instance.driver as string;
    const displayName = label(instance.displayName, providerInstanceId);
    const state = statuses.get(providerInstanceId);
    return {
      providerInstanceId,
      driver,
      displayName,
      shortBadge: badge(displayName, driver),
      accentColor: typeof instance.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(instance.accentColor)
        ? instance.accentColor : null,
      enabled: instance.enabled === undefined || instance.enabled === true,
      status: state === 'can_serve' ? 'ok' : state === 'limited' || state === 'signed_out' ? state : 'unknown',
      models: modelsFor(settings, manifest, providerInstanceId, driver, instance),
    };
  });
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

/** Server-only. Resolve one enabled instance. A missing or unsafe profile must not select a fallback account. */
export function resolveProviderHomePath(config: Config, providerInstanceId: string): ProviderHome | null {
  const directory = dataDir(config);
  if (!directory || !identifier(providerInstanceId)) return null;
  const matches = instances(readJson(directory, 'settings.json')).filter(([id]) => id === providerInstanceId);
  if (matches.length !== 1) return null;
  const instance = matches[0][1];
  if (instance.enabled !== undefined && instance.enabled !== true) return null;
  const driver = instance.driver as string;
  const options = record(instance.config);
  const shadow = driver === 'codex' ? options.shadowHomePath : undefined;
  let home = shadow || options.homePath || instance.homePath;
  if (!home && driver === 'antigravity') {
    const instanceKey = createHash('sha256').update(providerInstanceId).digest('hex');
    home = path.join(directory, 'providers', driver, instanceKey);
  } else if (!home && providerInstanceId === driver) {
    home = driver === 'claudeAgent' ? '~/.claude' : driver === 'codex' ? '~/.codex' : undefined;
  }
  const absolute = typeof home === 'string' ? absolutePath(home) : null;
  if (!absolute) return null;
  const root = within(absolute, directory) ? directory : os.homedir();
  const realRoot = canonicalPath(root);
  const homePath = canonicalPath(absolute);
  if (!homePath || !realRoot || !within(absolute, root) || !within(homePath, realRoot)) return null;

  const binary = options.binaryPath ?? instance.binaryPath ?? '';
  if (typeof binary !== 'string') return null;
  let binaryPath: string | null = null;
  if (binary) {
    binaryPath = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(binary) ? binary : absolutePath(binary);
    if (!binaryPath) return null;
  } else if (driver === 'claudeAgent' || driver === 'codex') {
    binaryPath = driver === 'codex' ? 'codex' : 'claude';
  }
  return { driver, homePath, binaryPath };
}

const KNOWN_EFFORT_KEYS = new Set(['effort', 'reasoningEffort', 'thought_level']);
const KNOWN_EFFORT_VALUES = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultrathink', 'ultracode']);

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
  const opts = options ?? {};
  for (const [key, value] of Object.entries(opts)) {
    if (key.startsWith('-') || value.startsWith('-')) {
      return { ok: false, error: `Invalid option "${key}=${value}"` };
    }
  }
  const catalog = getProviderCatalog(config, store ?? { listSubscriptions: () => [] });
  if (catalog.length > 0 && providerId) {
    const entry = catalog.find((item) => item.providerInstanceId === providerId);
    if (!entry) {
      return { ok: false, error: `Unknown provider "${providerId}"` };
    }
    if (!entry.enabled) {
      return { ok: false, error: `Provider "${providerId}" is disabled` };
    }
    const model = modelId ? entry.models.find((m) => m.id === modelId) : undefined;
    if (modelId && entry.models.length > 0 && !model) {
      return {
        ok: false,
        error: `Model "${modelId}" is not available on provider "${providerId}"`,
      };
    }
    const allowedSpecs = model?.options?.length ? model.options : modelOptions(entry.driver);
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
