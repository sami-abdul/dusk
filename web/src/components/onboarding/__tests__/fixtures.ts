import type { MachineConnection, SetupMap, SetupMapMachine } from '@dusk/shared';
import {
  defaultOnboardingPreferences,
  type MaintenanceModelCandidate,
  type MaintenanceModelConfig,
  type MobilePairSession,
  type OnboardingStateDto,
  type ScanPreviewResult,
} from '../onboarding-types';

const low = { value: 'low', label: 'Low' };
const medium = { value: 'medium', label: 'Medium' };
const high = { value: 'high', label: 'High' };

/** Two plans in the order the server ranks them: plenty of room, then little. */
export const candidates: MaintenanceModelCandidate[] = [
  {
    providerInstanceId: 'codex-main',
    displayName: 'Codex',
    shortBadge: 'CX',
    accentColor: '#3F5F9A',
    driver: 'codex',
    status: 'ok',
    quota: { headroomPct: 82, fiveHourUsedPct: 18, sevenDayUsedPct: 10, exhausted: false, healthy: true, source: 't3', note: null },
    models: [
      { id: 'model-mini', label: 'Model Mini', efforts: [low, medium], recommendedEffort: 'low' },
      { id: 'model-large', label: 'Model Large', efforts: [medium, high], recommendedEffort: 'medium' },
    ],
    recommendedModel: 'model-mini',
    effortOptionId: 'reasoningEffort',
    effortChoices: [low, medium],
    recommendedEffort: 'low',
  },
  {
    providerInstanceId: 'claude-side',
    displayName: 'Claude',
    shortBadge: 'CL',
    accentColor: '#6B5BB5',
    driver: 'claudeAgent',
    status: 'ok',
    // Low on room still serves; it only ranks lower.
    quota: { headroomPct: 12, fiveHourUsedPct: 88, sevenDayUsedPct: 40, exhausted: false, healthy: true, source: 't3', note: null },
    models: [{ id: 'small-model', label: 'Small Model', efforts: [], recommendedEffort: null }],
    recommendedModel: 'small-model',
    effortOptionId: null,
    effortChoices: [],
    recommendedEffort: null,
  },
];

/** What picking each card stands for. */
export const codexPick: MaintenanceModelConfig = { providerInstanceId: 'codex-main', model: 'model-mini', effort: 'low' };
export const claudePick: MaintenanceModelConfig = { providerInstanceId: 'claude-side', model: 'small-model', effort: null };

/** A plan as it lists when T3 says something about it, such as being signed out. */
export function planWith(
  quota: Partial<MaintenanceModelCandidate['quota']>,
  plan: Partial<MaintenanceModelCandidate> = {}
): MaintenanceModelCandidate {
  return { ...candidates[0], ...plan, quota: { ...candidates[0].quota, ...quota } };
}

export function scanResult(overrides: Partial<ScanPreviewResult> = {}): ScanPreviewResult {
  return {
    source: 'live',
    readOnly: true,
    scannedAt: '2026-12-20T10:00:00.000Z',
    t3Connected: true,
    machines: [{ id: 'env-A', name: 'build-host', thisDevice: true, threads: 15, state: 'read' }],
    totals: { userThreads: 15, buriedAsks: 4, excluded: { subagents: 38, settled: 5, archived: 2, filtered: 1, total: 46 } },
    clusters: [
      { id: 'ws:payments-api', label: 'Payments API', suggestedLabel: 'Payments API', threadCount: 6, buriedAskCount: 2, projectCount: 1, mergedFrom: [] },
      { id: 'ws:mobile-checkout', label: 'Mobile Checkout', suggestedLabel: 'Mobile Checkout', threadCount: 5, buriedAskCount: 1, projectCount: 1, mergedFrom: [] },
      { id: 'ws:design-system', label: 'Design System', suggestedLabel: 'Design System', threadCount: 4, buriedAskCount: 1, projectCount: 1, mergedFrom: [] },
    ],
    maintenance: { candidates, inUse: null, profile: 'env-A', notes: [] },
    notes: [],
    ...overrides,
  };
}

export function stateDto(overrides: Partial<OnboardingStateDto> = {}): OnboardingStateDto {
  return {
    status: 'not_started',
    installKind: 'fresh',
    currentStep: 1,
    shouldAutoStart: true,
    version: 1,
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T09:00:00.000Z',
    completedAt: null,
    preferences: defaultOnboardingPreferences(),
    committedPreferences: null,
    mobile: { paired: false, nudgeDismissed: false, showPill: false },
    environment: { localT3Detected: true, hostLabel: 'build-host' },
    ...overrides,
  };
}

/** A 21-module code is enough to check drawing; the encoder itself is tested on the server. */
export function pairSession(expiresInMs: number, now = Date.now()): MobilePairSession {
  const modules = Array.from({ length: 21 }, (_, y) =>
    Array.from({ length: 21 }, (_, x) => ((x + y) % 3 === 0 ? '1' : '0')).join('')
  );
  return {
    shortCode: 'ABCD-EF23',
    expiresAt: new Date(now + expiresInMs).toISOString(),
    ttlSeconds: Math.round(expiresInMs / 1000),
    payload: 'dusk://pair?v=1&host=&code=secret',
    qr: { version: 1, size: 21, modules, svgDataUri: 'data:image/svg+xml;base64,' },
    install: { appStore: null, testFlight: 'https://example.test/beta', android: null },
  };
}

/** A machine as the server lists it: this device, connected, unless told otherwise. */
export function machine(over: Partial<Omit<SetupMapMachine, 'connection'>> & { connection?: Partial<MachineConnection> } = {}): SetupMapMachine {
  const { connection, ...rest } = over;
  return {
    environmentId: 'env-here', label: 'Laptop', source: 'this_device', paired: true, routes: [{ kind: 'local', origin: null }],
    ...rest,
    connection: { state: 'connected', route: 'local', reason: null, fix: null, ...connection },
  };
}

/** A machine this device's T3 links to, ready to be connected with one press. */
export function linkedMachine(label: string, connection: Partial<MachineConnection> = {}): SetupMapMachine {
  return machine({
    environmentId: `env-${label.toLowerCase().replaceAll(' ', '-')}`, label, source: 'linked', paired: false,
    routes: [{ kind: 'tailscale', origin: 'https://build.example.ts.net' }],
    connection: { state: 'ready', route: null, fix: 'press', ...connection },
  });
}

/** `GET /api/environments/setup-map`: this device connected and nothing else, unless told otherwise. */
export const setupMap = (machines: SetupMapMachine[] = [machine()], looking = false): SetupMap => ({ machines, scannedAt: null, looking });
