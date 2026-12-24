import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import {
  applyClusterOverrides, CONNECTOR_SEND_POLICIES, machineClusterId, resolveClusterOverrides, defaultOnboardingPreferences, findMergeCycle, HOST_CAPABILITY_NAMES,
  LIVE_EVENT_NAMES, mergePreferences, ONBOARDING_STEP_COUNT, ONBOARDING_STEP_IDS, onboardingStepNumber, ROUTE_KINDS, ROUTE_LABELS,
  type ActiveRunInfo, type AuditEntry, type AutomationRunRecord, type AutomationSettingsState, type AutomationTaskConfig,
  type CommsAbout, type CommsItem, type CommsMessage, type CommsPerson, type ContextVisibilityState, type ContextVisibilityUpdate, type DashboardSnapshot, type EnvironmentPatch, type EnvironmentRoute,
  type FoundWorkstream, type FoundWorkstreamDetail, type WorkGroup, type WorkGroupDetail, type WorkPlace, type WorkstreamsAnswer, type WorkstreamsChanged,
  type HealthCheck, type HealthResponse, type HostCapabilities, type InboxCard, type LinkedEnvironment, type NeedsOperatorItem,
  type OnboardingPreferences, type OnboardingStateDto, type OpenPullRequest, type PairRequest, type PreferenceRule, type RouteHint,
  type StateChanges, type SubscriptionStatus, type T3Coverage, type T3Environment, type T3Project, type ThreadMessageItem,
  type TimelineUpdatedEvent, type TrackerItem, type TrackerSnapshot, type WorkspaceCluster, type WorkspaceClusterOverride,
  type WorkspaceDefinition, type WorkspaceSummary, type Workstream, type WorkstreamContextUpdate,
} from '../index.js';
import * as schemas from '../schemas.js';

type Out<S extends z.ZodTypeAny> = z.output<S>;

describe('schemas and types', () => {
  // Checked by the compiler in `pnpm typecheck`: a field added on one side only fails here.
  it('describe the same fields', () => {
    expectTypeOf<Out<typeof schemas.activeRunInfoSchema>>().toEqualTypeOf<ActiveRunInfo>();
    expectTypeOf<Out<typeof schemas.auditEntrySchema>>().toEqualTypeOf<AuditEntry>();
    expectTypeOf<Out<typeof schemas.automationRunRecordSchema>>().toEqualTypeOf<AutomationRunRecord>();
    expectTypeOf<Out<typeof schemas.automationSettingsStateSchema>>().toEqualTypeOf<AutomationSettingsState>();
    expectTypeOf<Out<typeof schemas.automationTaskConfigSchema>>().toEqualTypeOf<AutomationTaskConfig>();
    expectTypeOf<Out<typeof schemas.commsAboutSchema>>().toEqualTypeOf<CommsAbout>();
    expectTypeOf<Out<typeof schemas.commsItemSchema>>().toEqualTypeOf<CommsItem>();
    expectTypeOf<Out<typeof schemas.commsMessageSchema>>().toEqualTypeOf<CommsMessage>();
    expectTypeOf<Out<typeof schemas.commsPersonSchema>>().toEqualTypeOf<CommsPerson>();
    expectTypeOf<Out<typeof schemas.contextVisibilityStateSchema>>().toEqualTypeOf<ContextVisibilityState>();
    expectTypeOf<Out<typeof schemas.contextVisibilityUpdateSchema>>().toEqualTypeOf<ContextVisibilityUpdate>();
    expectTypeOf<Out<typeof schemas.dashboardSnapshotSchema>>().toEqualTypeOf<DashboardSnapshot>();
    expectTypeOf<Out<typeof schemas.environmentPatchSchema>>().toEqualTypeOf<EnvironmentPatch>();
    expectTypeOf<Out<typeof schemas.environmentRouteSchema>>().toEqualTypeOf<EnvironmentRoute>();
    expectTypeOf<Out<typeof schemas.foundWorkstreamSchema>>().toEqualTypeOf<FoundWorkstream>();
    expectTypeOf<Out<typeof schemas.foundWorkstreamDetailSchema>>().toEqualTypeOf<FoundWorkstreamDetail>();
    expectTypeOf<Out<typeof schemas.healthCheckSchema>>().toEqualTypeOf<HealthCheck>();
    expectTypeOf<Out<typeof schemas.healthResponseSchema>>().toEqualTypeOf<HealthResponse>();
    expectTypeOf<Out<typeof schemas.hostCapabilitiesSchema>>().toEqualTypeOf<HostCapabilities>();
    expectTypeOf<Out<typeof schemas.inboxCardSchema>>().toEqualTypeOf<InboxCard>();
    expectTypeOf<Out<typeof schemas.linkedEnvironmentSchema>>().toEqualTypeOf<LinkedEnvironment>();
    expectTypeOf<Out<typeof schemas.needsOperatorItemSchema>>().toEqualTypeOf<NeedsOperatorItem>();
    expectTypeOf<Out<typeof schemas.onboardingPreferencesRecordSchema>>().toEqualTypeOf<OnboardingPreferences>();
    expectTypeOf<Out<typeof schemas.onboardingStateSchema>>().toEqualTypeOf<OnboardingStateDto>();
    expectTypeOf<Out<typeof schemas.pairRequestSchema>>().toEqualTypeOf<PairRequest>();
    expectTypeOf<Out<typeof schemas.openPullRequestSchema>>().toEqualTypeOf<OpenPullRequest>();
    expectTypeOf<Out<typeof schemas.preferenceRuleSchema>>().toEqualTypeOf<PreferenceRule>();
    expectTypeOf<Out<typeof schemas.routeHintSchema>>().toEqualTypeOf<RouteHint>();
    expectTypeOf<Out<typeof schemas.subscriptionStatusSchema>>().toEqualTypeOf<SubscriptionStatus>();
    expectTypeOf<Out<typeof schemas.t3CoverageSchema>>().toEqualTypeOf<T3Coverage>();
    expectTypeOf<Out<typeof schemas.t3EnvironmentSchema>>().toEqualTypeOf<T3Environment>();
    expectTypeOf<Out<typeof schemas.stateChangesSchema>>().toEqualTypeOf<StateChanges>();
    expectTypeOf<Out<typeof schemas.t3ProjectSchema>>().toEqualTypeOf<T3Project>();
    expectTypeOf<Out<typeof schemas.threadMessageItemSchema>>().toEqualTypeOf<ThreadMessageItem>();
    expectTypeOf<Out<typeof schemas.timelineUpdatedEventSchema>>().toEqualTypeOf<TimelineUpdatedEvent>();
    expectTypeOf<Out<typeof schemas.trackerItemSchema>>().toEqualTypeOf<TrackerItem>();
    expectTypeOf<Out<typeof schemas.trackerSnapshotSchema>>().toEqualTypeOf<TrackerSnapshot>();
    expectTypeOf<Out<typeof schemas.workGroupSchema>>().toEqualTypeOf<WorkGroup>();
    expectTypeOf<Out<typeof schemas.workGroupDetailSchema>>().toEqualTypeOf<WorkGroupDetail>();
    expectTypeOf<Out<typeof schemas.workPlaceSchema>>().toEqualTypeOf<WorkPlace>();
    expectTypeOf<Out<typeof schemas.workspaceDefinitionSchema>>().toEqualTypeOf<WorkspaceDefinition>();
    expectTypeOf<Out<typeof schemas.workspaceSummarySchema>>().toEqualTypeOf<WorkspaceSummary>();
    expectTypeOf<Out<typeof schemas.workstreamSchema>>().toEqualTypeOf<Workstream>();
    expectTypeOf<Out<typeof schemas.workstreamContextUpdateSchema>>().toEqualTypeOf<WorkstreamContextUpdate>();
    expectTypeOf<Out<typeof schemas.workstreamsAnswerSchema>>().toEqualTypeOf<WorkstreamsAnswer>();
    expectTypeOf<Out<typeof schemas.workstreamsChangedSchema>>().toEqualTypeOf<WorkstreamsChanged>();
  });

  it('cover every live event and every host capability', () => {
    expect(Object.keys(schemas.liveEventSchemas).sort()).toEqual([...LIVE_EVENT_NAMES].sort());
    expect(Object.keys(schemas.hostCapabilitiesSchema.shape).sort()).toEqual([...HOST_CAPABILITY_NAMES].sort());
  });
});

describe('found workstreams', () => {
  it.each([
    [null, true], [{ by: 'start', text: 'Billing' }, true], [{ by: 'chosen', text: null }, true],
    // Without a text, these would pick every task of the project or none.
    [{ by: 'start', text: '' }, false], [{ by: 'name', text: null }, false], [{ by: 'chosen', text: 'Billing' }, false],
  ])('knows which part of a project %j is', (part, right) => {
    const place = { id: 'place', kind: 'linear', name: 'Shop', url: null, part, shared: true };
    expect(schemas.workPlaceSchema.safeParse(place).success).toBe(right);
  });
});

const route = (patch: Partial<EnvironmentRoute> = {}): EnvironmentRoute => ({
  kind: 'lan', origin: 'http://192.168.1.20:3773', health: 'healthy', latencyMs: 4, checkedAt: null, lastSuccessAt: null,
  successes: 3, mode: 'rpc', ...patch,
});
const environment = (patch: Partial<T3Environment> = {}): T3Environment => ({
  id: 'env-a', name: 'Laptop', kind: 'desktop', enabled: true, localFallback: true, linkOut: 'app', preferredRoute: null,
  activeRoute: 'lan', addedAt: '2026-12-20T00:00:00.000Z', t3Version: null, switchedAt: 0, routes: [route()], ...patch,
});

describe('environments', () => {
  it('names every route in failover order', () => {
    expect(ROUTE_KINDS).toEqual(['local', 'tailscale', 'lan', 't3_connect']);
    expect(Object.keys(ROUTE_LABELS)).toEqual([...ROUTE_KINDS]);
  });

  it('drops a token that was attached by mistake', () => {
    const parsed = schemas.t3EnvironmentSchema.parse({
      ...environment({ routes: [{ ...route(), bearerToken: 'secret-a' } as EnvironmentRoute] }), token: 'secret-b',
    });
    expect(parsed).toEqual(environment());
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  it.each([
    'http://127.0.0.1:3000', 'https://t3.tailnet.example', 'http://[::1]:3000', 'https://t3.example:8443', null,
  ])('accepts the origin %s', (origin) => {
    expect(schemas.environmentRouteSchema.safeParse(route({ origin })).success).toBe(true);
  });

  it.each([
    'https://user:pass@t3.example', 'https://token@t3.example', 'https://t3.example/?token=abc', 'https://t3.example?token=abc',
    'https://t3.example/#pair=abc', 'https://t3.example#pair=abc', 'https://t3.example/base/path', 'https://t3.example/',
    'ftp://t3.example', 'javascript:alert(1)', 't3.example', '',
  ])('refuses the origin %s', (origin) => {
    expect(schemas.environmentRouteSchema.safeParse(route({ origin })).success).toBe(false);
  });

  it('accepts only the settings the operator may change', () => {
    expect(schemas.environmentPatchSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(schemas.environmentPatchSchema.safeParse({ preferredRoute: 'tailscale' }).success).toBe(true);
    expect(schemas.environmentPatchSchema.safeParse({}).success).toBe(false);
    expect(schemas.environmentPatchSchema.safeParse({ id: 'env-b' }).success).toBe(false);
    expect(schemas.environmentPatchSchema.safeParse({ routes: [] }).success).toBe(false);
  });

  it('keeps a linked environment to its name, status and route origins', () => {
    const linked = {
      environmentId: 'env-peer', label: 'Build box', status: 'reachable',
      routeHints: [{ kind: 'tailscale', origin: 'https://build.example.ts.net' }],
      connection: { state: 'ready', route: null, reason: null, fix: 'press' },
    };
    expect(schemas.linkedEnvironmentSchema.parse({ ...linked, access: 'operate', token: 'secret' })).toEqual(linked);
    expect(schemas.linkedEnvironmentSchema.safeParse({ ...linked, status: 'paired' }).success).toBe(false);
    expect(schemas.linkedEnvironmentSchema.safeParse({
      ...linked, routeHints: [{ kind: 'lan', origin: 'https://user:pass@box.local' }],
    }).success).toBe(false);
    expect(schemas.linkedEnvironmentSchema.safeParse({
      ...linked, routeHints: [{ kind: 'lan', origin: 'https://box.local/pair#token=abc' }],
    }).success).toBe(false);
    expect(schemas.linkedEnvironmentSchema.safeParse({ ...linked, label: 'two\nlines' }).success).toBe(false);
  });

  it('takes a pairing on this device or with a link or code, and refuses a sign-in and stray fields', () => {
    const flowId = '7f1c6a52-3c1e-4d0b-9a57-0c1f8e5b2d11';
    expect(schemas.pairRequestSchema.safeParse({ mode: 'connect', flowId, environmentId: 'env-a' }).success).toBe(false);
    expect(schemas.pairRequestSchema.safeParse({ mode: 'direct', url: 'https://t3.example', code: 'abcdef123' }).success)
      .toBe(true);
    expect(schemas.pairRequestSchema.safeParse({ mode: 'direct', link: 'x', password: 'hunter2' }).success).toBe(false);
    expect(schemas.pairRequestSchema.safeParse({ mode: 'direct', code: 'has spaces in it' }).success).toBe(false);
  });
});

const onboardingState = (patch: Partial<OnboardingStateDto> = {}): OnboardingStateDto => ({
  status: 'in_progress', installKind: 'fresh', currentStep: 1, shouldAutoStart: true, version: 1,
  createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', completedAt: null,
  preferences: defaultOnboardingPreferences(), committedPreferences: null,
  mobile: { paired: false, nudgeDismissed: false, showPill: true },
  environment: { localT3Detected: true, hostLabel: 'Laptop' }, ...patch,
});

describe('onboarding', () => {
  it('has six screens in order, with the tidying plan right after the import', () => {
    expect(ONBOARDING_STEP_IDS).toEqual(['sample', 'connect', 'import', 'tidying', 'connectors', 'alerts']);
    expect(ONBOARDING_STEP_COUNT).toBe(6);
    expect(onboardingStepNumber('tidying')).toBe(4);
  });

  it('drops a secret that was attached by mistake', () => {
    const state = onboardingState();
    const parsed = schemas.onboardingStateSchema.parse({
      ...state, pairingToken: 'secret-a', mobile: { ...state.mobile, shortCode: 'secret-b' },
    });
    expect(parsed).toEqual(state);
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  it('refuses a status or a connector it does not know', () => {
    expect(schemas.onboardingStateSchema.safeParse(onboardingState({ status: 'paid' as never })).success).toBe(false);
    const preferences = { ...defaultOnboardingPreferences(), alerts: { humanBlockingAsks: 'yes' } };
    expect(schemas.onboardingPreferencesRecordSchema.safeParse(preferences).success).toBe(false);
  });

  it('gives each caller its own defaults', () => {
    defaultOnboardingPreferences().workspaceOverrides.push({ clusterId: 'a', label: 'A' });
    expect(defaultOnboardingPreferences().workspaceOverrides).toEqual([]);
  });

  it('merges a partial edit and keeps the rest', () => {
    const merged = mergePreferences(defaultOnboardingPreferences(), { quietHours: { start: '23:00' } });
    expect(merged.quietHours).toEqual({ enabled: true, start: '23:00', end: '08:00', timezone: null });
    expect(merged.alerts).toEqual(defaultOnboardingPreferences().alerts);
  });

  it('finds a merge cycle and folds merged workspaces into their target', () => {
    expect(findMergeCycle([{ clusterId: 'a', mergeInto: 'b' }, { clusterId: 'b', mergeInto: 'a' }])).not.toBeNull();
    expect(findMergeCycle([{ clusterId: 'a', mergeInto: 'b' }])).toBeNull();
    const cluster = (id: string, threadCount: number): WorkspaceCluster => ({
      id, label: id.toUpperCase(), suggestedLabel: id.toUpperCase(), threadCount, buriedAskCount: 0, projectCount: 1,
      mergedFrom: [],
    });
    const folded = applyClusterOverrides([cluster('a', 2), cluster('b', 3)], [{ clusterId: 'a', mergeInto: 'b' }]);
    expect(folded.map((c) => [c.id, c.threadCount, c.mergedFrom])).toEqual([['b', 5, ['a']]]);
  });

  it('applies a choice saved under a machine workspace\'s old plain ID to that machine', () => {
    const cluster = (id: string, threadCount: number): WorkspaceCluster => ({
      id, label: id, suggestedLabel: id, threadCount, buriedAskCount: 0, projectCount: 0, mergedFrom: [],
    });
    const lab = machineClusterId('ws:lab');
    const build = machineClusterId('ws:build');
    // Old IDs, from before machine workspaces had their own: the rename and the merge still land.
    const old = applyClusterOverrides([cluster(lab, 2), cluster(build, 1)], [
      { clusterId: 'ws:lab', label: 'Lab' }, { clusterId: 'ws:build', mergeInto: 'ws:lab' },
    ]);
    expect(old.map((c) => [c.id, c.label, c.threadCount, c.mergedFrom])).toEqual([[lab, 'Lab', 3, [build]]]);
    // A project that now has the plain ID keeps its choice, and a choice saved under the machine's own ID wins.
    const both = applyClusterOverrides([cluster('ws:lab', 4), cluster(lab, 2)], [
      { clusterId: 'ws:lab', label: 'Lab project' }, { clusterId: 'ws:build', label: 'ignored' },
    ]);
    expect(both.map((c) => [c.id, c.label])).toEqual([['ws:lab', 'Lab project'], [lab, lab]]);
    const own = applyClusterOverrides([cluster(lab, 2)], [{ clusterId: 'ws:lab', label: 'Old' }, { clusterId: lab, label: 'New' }]);
    expect(own.map((c) => c.label)).toEqual(['New']);
  });
});

describe('saved workspace choices across upgrades', () => {
  const row = (id: string, threadCount = 1): WorkspaceCluster => ({
    id, label: id, suggestedLabel: id, threadCount, buriedAskCount: 0, projectCount: 0, mergedFrom: [],
  });
  const lab = machineClusterId('ws:lab');
  const build = machineClusterId('ws:build');

  // At f656823 a scan without the history reader named machine workspaces by their plain IDs.
  const savedAtF656823: WorkspaceClusterOverride[] = [{ clusterId: 'ws:build', mergeInto: 'ws:lab' }, { clusterId: 'ws:lab', label: 'Old' }];

  it('reads a machine choice saved under its plain ID as the machine\'s own, once', () => {
    expect(resolveClusterOverrides([row(lab), row(build)], savedAtF656823)).toEqual([
      { clusterId: build, mergeInto: lab }, { clusterId: lab, label: 'Old' },
    ]);
    // A choice under the machine's own ID wins over the old one, and a choice for a workspace this scan lacks is kept.
    expect(resolveClusterOverrides([row(lab)], [{ clusterId: 'ws:lab', label: 'Old' }, { clusterId: lab, label: 'New' }, { clusterId: 'ws:gone', label: 'Kept' }]))
      .toEqual([{ clusterId: lab, label: 'New' }, { clusterId: 'ws:gone', label: 'Kept' }]);
  });

  it('keeps a project\'s choice on the project, and a pinned machine choice on the machine when a project of that name appears', () => {
    // At 8dcd6a4 a machine named like a project was folded into it, so a choice under the plain ID was the project's.
    const savedAt8dcd6a4: WorkspaceClusterOverride[] = [{ clusterId: 'ws:lab', label: 'Lab project' }];
    const both = [row('ws:lab', 3), row(lab)];
    expect(resolveClusterOverrides(both, savedAt8dcd6a4)).toEqual(savedAt8dcd6a4);
    expect(applyClusterOverrides(both, savedAt8dcd6a4).map((c) => [c.id, c.label])).toEqual([['ws:lab', 'Lab project'], [lab, lab]]);
    // Once read with only the machine there, the choice carries the machine's ID and never moves.
    const pinned = resolveClusterOverrides([row(lab)], [{ clusterId: 'ws:lab', label: 'Old' }]);
    expect(applyClusterOverrides(both, pinned).map((c) => [c.id, c.label])).toEqual([['ws:lab', 'ws:lab'], [lab, 'Old']]);
  });

  it('drops a translated merge that would loop with one saved under the machine\'s own ID', () => {
    const saved: WorkspaceClusterOverride[] = [{ clusterId: lab, mergeInto: build }, { clusterId: 'ws:build', mergeInto: 'ws:lab' }];
    const read = resolveClusterOverrides([row(lab), row(build)], saved);
    expect(read).toEqual([{ clusterId: lab, mergeInto: build }]);
    expect(findMergeCycle(read)).toBeNull();
    expect(applyClusterOverrides([row(lab), row(build)], saved).map((c) => c.id)).toEqual([build]);
  });
});

describe('connectors', () => {
  it('has no policy that sends without a confirmation', () => {
    expect(CONNECTOR_SEND_POLICIES).toEqual(['confirm_before_send', 'read_only']);
  });
});

describe('health response', () => {
  it('accepts a server without capabilities and refuses anything but booleans', () => {
    const base = { ok: true, syncedAt: '2026-12-20T00:00:00.000Z', authRequired: false };
    expect(schemas.healthResponseSchema.parse(base)).toEqual(base);
    const capabilities = { quota: true, watch: false, vault: false, voice: true, lanes: false };
    expect(schemas.healthResponseSchema.parse({ ...base, capabilities })).toEqual({ ...base, capabilities });
    expect(schemas.healthResponseSchema.safeParse({ ...base, capabilities: { ...capabilities, vault: '/home/x/vault' } }).success)
      .toBe(false);
  });
});

describe('requests', () => {
  it('reads the older word "defer" as "hold"', () => {
    const body = schemas.cardDecideRequestSchema.parse({ decisions: [{ index: 0, choice: 'defer' }] });
    expect(body.decisions[0].choice).toBe('hold');
    expect(body.attachments).toEqual([]);
  });

  it('trims a reply and refuses an empty one', () => {
    expect(schemas.cardReplyRequestSchema.parse({ message: '  ok  ' })).toMatchObject({ message: 'ok', markDone: true });
    expect(schemas.cardReplyRequestSchema.safeParse({ message: '   ' }).success).toBe(false);
  });

  it('lets take-default omit its body', () => {
    expect(schemas.takeDefaultRequestSchema.parse(undefined)).toBeUndefined();
  });

  it('knows no message action that sends', () => {
    expect(schemas.commsActionRequestSchema.shape.action.options).toEqual(['approved_sent', 'archive', 'request_revision']);
    expect(schemas.commsActionRequestSchema.safeParse({ action: 'send' }).success).toBe(false);
  });
});
