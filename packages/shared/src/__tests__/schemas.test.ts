import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import {
  CONNECTOR_ACCESS, CONNECTOR_IDS, connectorAllows, createOnboardingState, HOST_CAPABILITY_NAMES, LIVE_EVENT_NAMES,
  ONBOARDING_STEPS,
  type ActiveRunInfo, type AuditEntry, type AutomationRunRecord, type AutomationSettingsState, type AutomationTaskConfig,
  type CommsItem, type CommsMessage, type ConnectorConnection, type DashboardSnapshot, type EnvironmentRoute,
  type HealthCheck, type HealthResponse, type HostCapabilities, type InboxCard, type NeedsOperatorItem,
  type OnboardingState, type OpenPullRequest, type PreferenceRule, type SubscriptionStatus, type T3Coverage,
  type T3Environment, type T3Project, type ThreadMessageItem, type TimelineUpdatedEvent, type TrackerItem,
  type WorkspaceDefinition, type WorkspaceSummary, type Workstream,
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
    expectTypeOf<Out<typeof schemas.commsItemSchema>>().toEqualTypeOf<CommsItem>();
    expectTypeOf<Out<typeof schemas.commsMessageSchema>>().toEqualTypeOf<CommsMessage>();
    expectTypeOf<Out<typeof schemas.connectorConnectionSchema>>().toEqualTypeOf<ConnectorConnection>();
    expectTypeOf<Out<typeof schemas.dashboardSnapshotSchema>>().toEqualTypeOf<DashboardSnapshot>();
    expectTypeOf<Out<typeof schemas.environmentRouteSchema>>().toEqualTypeOf<EnvironmentRoute>();
    expectTypeOf<Out<typeof schemas.healthCheckSchema>>().toEqualTypeOf<HealthCheck>();
    expectTypeOf<Out<typeof schemas.healthResponseSchema>>().toEqualTypeOf<HealthResponse>();
    expectTypeOf<Out<typeof schemas.hostCapabilitiesSchema>>().toEqualTypeOf<HostCapabilities>();
    expectTypeOf<Out<typeof schemas.inboxCardSchema>>().toEqualTypeOf<InboxCard>();
    expectTypeOf<Out<typeof schemas.needsOperatorItemSchema>>().toEqualTypeOf<NeedsOperatorItem>();
    expectTypeOf<Out<typeof schemas.onboardingStateSchema>>().toEqualTypeOf<OnboardingState>();
    expectTypeOf<Out<typeof schemas.openPullRequestSchema>>().toEqualTypeOf<OpenPullRequest>();
    expectTypeOf<Out<typeof schemas.preferenceRuleSchema>>().toEqualTypeOf<PreferenceRule>();
    expectTypeOf<Out<typeof schemas.subscriptionStatusSchema>>().toEqualTypeOf<SubscriptionStatus>();
    expectTypeOf<Out<typeof schemas.t3CoverageSchema>>().toEqualTypeOf<T3Coverage>();
    expectTypeOf<Out<typeof schemas.t3EnvironmentSchema>>().toEqualTypeOf<T3Environment>();
    expectTypeOf<Out<typeof schemas.t3ProjectSchema>>().toEqualTypeOf<T3Project>();
    expectTypeOf<Out<typeof schemas.threadMessageItemSchema>>().toEqualTypeOf<ThreadMessageItem>();
    expectTypeOf<Out<typeof schemas.timelineUpdatedEventSchema>>().toEqualTypeOf<TimelineUpdatedEvent>();
    expectTypeOf<Out<typeof schemas.trackerItemSchema>>().toEqualTypeOf<TrackerItem>();
    expectTypeOf<Out<typeof schemas.workspaceDefinitionSchema>>().toEqualTypeOf<WorkspaceDefinition>();
    expectTypeOf<Out<typeof schemas.workspaceSummarySchema>>().toEqualTypeOf<WorkspaceSummary>();
    expectTypeOf<Out<typeof schemas.workstreamSchema>>().toEqualTypeOf<Workstream>();
  });

  it('cover every live event and every host capability', () => {
    expect(Object.keys(schemas.liveEventSchemas).sort()).toEqual([...LIVE_EVENT_NAMES].sort());
    expect(Object.keys(schemas.hostCapabilitiesSchema.shape).sort()).toEqual([...HOST_CAPABILITY_NAMES].sort());
  });
});

const route = (patch: Partial<EnvironmentRoute> = {}): EnvironmentRoute => ({
  id: 'r1', kind: 'local', url: 'http://127.0.0.1:3000', priority: 0, state: 'healthy', latencyMs: 4,
  consecutiveSuccesses: 3, lastCheckedAt: null, lastSuccessAt: null, problem: null, ...patch,
});
const environment = (patch: Partial<T3Environment> = {}): T3Environment => ({
  id: 'env', label: 'Laptop', authState: 'connected', authMethod: 'local', activeRouteId: 'r1', routes: [route()],
  t3Version: null, addedAt: '2026-12-20T00:00:00.000Z', lastSyncedAt: null, ...patch,
});

describe('environments', () => {
  it('drops a token that was attached by mistake', () => {
    const parsed = schemas.t3EnvironmentSchema.parse({
      ...environment({ routes: [{ ...route(), bearerToken: 'secret-a' } as EnvironmentRoute] }), token: 'secret-b',
    });
    expect(parsed).toEqual(environment());
    expect(JSON.stringify(parsed)).not.toContain('secret');
  });

  it.each([
    'http://127.0.0.1:3000', 'https://t3.tailnet.example', 'https://t3.example/base/path', 'http://[::1]:3000/',
  ])('accepts the address %s', (url) => {
    expect(schemas.environmentRouteSchema.safeParse(route({ url })).success).toBe(true);
  });

  it.each([
    'https://user:pass@t3.example', 'https://token@t3.example', 'https://t3.example/?token=abc', 'https://t3.example?token=abc',
    'https://t3.example/#pair=abc', 'https://t3.example#pair=abc', 'ftp://t3.example', 'javascript:alert(1)', 't3.example', '',
  ])('refuses the address %s', (url) => {
    expect(schemas.environmentRouteSchema.safeParse(route({ url })).success).toBe(false);
  });

  it('requires the active route to exist and route ids to be unique', () => {
    expect(schemas.t3EnvironmentSchema.safeParse(environment({ activeRouteId: 'gone' })).success).toBe(false);
    expect(schemas.t3EnvironmentSchema.safeParse(environment({ activeRouteId: null })).success).toBe(true);
    expect(schemas.t3EnvironmentSchema.safeParse(environment({ routes: [route(), route()] })).success).toBe(false);
  });
});

describe('onboarding', () => {
  it('starts on the first of five screens and passes its own schema', () => {
    const state = createOnboardingState();
    expect(ONBOARDING_STEPS).toHaveLength(5);
    expect(state.currentStep).toBe('sample_inbox');
    expect(schemas.onboardingStateSchema.parse({ ...state, pairingToken: 'secret' })).toEqual(state);
  });

  it('gives each caller its own lists', () => {
    createOnboardingState().completedSteps.push('connectors');
    expect(createOnboardingState().completedSteps).toEqual([]);
  });

  it('refuses a screen it does not know', () => {
    expect(schemas.onboardingStateSchema.safeParse({ ...createOnboardingState(), currentStep: 'payment' }).success).toBe(false);
  });
});

describe('connectors', () => {
  const connection = (patch: Partial<ConnectorConnection> = {}): ConnectorConnection => ({
    connectorId: 'gmail', state: 'connected', source: 'oauth', consentedAt: '2026-12-20T00:00:00.000Z',
    grantedActions: ['read', 'save_draft'], accountLabel: 'Work', lastSyncAt: null, problem: null, ...patch,
  });

  it('limits each connector to its approved access', () => {
    expect(CONNECTOR_ACCESS).toEqual({
      linear: ['read', 'triage'], plane: ['read', 'triage'], github: ['read'], gmail: ['read', 'save_draft'],
      missive: ['read', 'send_confirmed'], whatsapp: ['read', 'send_confirmed'],
    });
    expect(connectorAllows('gmail', 'send_confirmed')).toBe(false);
    expect(connectorAllows('github', 'triage')).toBe(false);
  });

  it('has no way to send without a confirmation', () => {
    const actions = new Set(CONNECTOR_IDS.flatMap((id) => CONNECTOR_ACCESS[id]));
    expect([...actions].filter((action) => action.includes('send'))).toEqual(['send_confirmed']);
  });

  it('refuses a connection that was granted more than its connector allows', () => {
    expect(schemas.connectorConnectionSchema.safeParse(connection()).success).toBe(true);
    expect(schemas.connectorConnectionSchema.safeParse(connection({ grantedActions: ['send_confirmed'] })).success).toBe(false);
  });

  it('refuses a live connection without consent', () => {
    expect(schemas.connectorConnectionSchema.safeParse(connection({ consentedAt: null })).success).toBe(false);
    const idle = connection({ consentedAt: null, state: 'not_connected', source: null, grantedActions: [] });
    expect(schemas.connectorConnectionSchema.safeParse(idle).success).toBe(true);
  });

  it('drops a token that was attached by mistake', () => {
    const parsed = schemas.connectorConnectionSchema.parse({ ...connection(), accessToken: 'secret' });
    expect(parsed).toEqual(connection());
  });
});

describe('health response', () => {
  it('accepts a server without capabilities and refuses anything but booleans', () => {
    const base = { ok: true, syncedAt: '2026-12-20T00:00:00.000Z', authRequired: false };
    expect(schemas.healthResponseSchema.parse(base)).toEqual(base);
    const capabilities = { quota: true, watch: false, vault: false, voice: true };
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
