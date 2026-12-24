import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AutomationSettingsView } from '@/components/AutomationSettingsView';
import { HealthView } from '@/components/HealthView';
import {
  ModelEffortPicker,
  reconcileSelectionWithCatalog,
} from '@/components/composer/ModelEffortPicker';
import { parseT3RuntimeRequest, SecretRequestBanner } from '@/components/inbox/SecretRequestBanner';
import { safeHttpUrl } from '@/lib/api';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import { normalizeProviderCatalogPayload } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import type { DashboardSnapshot } from '@/lib/types';
import { t3State } from './t3-state';

/** As the app shows it once the server has said how threads open. */
const inTheApp = (node: ReactNode) =>
  renderToStaticMarkup(createElement(T3State.Provider, { value: t3State() }, createElement(FluidProvider, null, node)));

function makeSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    syncedAt: overrides.syncedAt ?? '2026-12-19T12:00:00.000Z',
    hostName: overrides.hostName ?? 'test-host',
    tailscaleUrl: overrides.tailscaleUrl ?? 'https://test.example',
    workspaces: overrides.workspaces ?? [{ id: 'ws-alpha', label: 'Alpha' }],
    counts: overrides.counts ?? {
      needsYou: 0,
      urgent: 0,
      buried: 0,
      brokenHealth: 0,
      healthIssues: 0,
      pendingDrafts: 0,
      commsActionableByWorkspace: {},
      dueTrackerMe: 0,
      waitingOnOthers: 0,
    },
    cards: overrides.cards ?? [],
    workstreams: overrides.workstreams ?? [],
    projects: overrides.projects ?? [],
    comms: overrides.comms ?? [],
    health: overrides.health ?? [
      {
        id: 'connector:email',
        category: 'connector',
        name: 'Email Connector',
        state: 'ok',
        summary: 'Healthy',
        detail: null,
        repairHint: null,
        lastCheckedAt: '2026-12-19T12:00:00.000Z',
        lastSuccessAt: '2026-12-19T12:00:00.000Z',
      },
    ],
    subscriptions: overrides.subscriptions ?? [
      {
        id: 'sub-1',
        name: 'Slot Alpha',
        provider: 'antigravity',
        providerId: 'antigravity_primary',
        state: 'can_serve',
        canServe: true,
        fiveHourPct: 10,
        sevenDayPct: 20,
        fiveHourResetsAt: null,
        sevenDayResetsAt: null,
        runs24h: 3,
        failedRuns24h: 0,
        routingOrder: 1,
        isLastResort: false,
        updatedAt: '2026-12-19T12:00:00.000Z',
      },
    ],
    trackers: overrides.trackers ?? [],
    rules: overrides.rules ?? [
      {
        id: 'rule-1',
        ruleType: 'suppress',
        matchField: 'keyword',
        matchValue: 'staging-notice',
        priorityOverride: null,
        reason: 'Mute routine staging notices',
        active: true,
        createdAt: '2026-12-19T11:00:00.000Z',
      },
      {
        id: 'rule-2',
        ruleType: 'boost',
        matchField: 'sender',
        matchValue: 'Release Bot',
        priorityOverride: 'urgent',
        reason: 'Always boost release bot alerts',
        active: false,
        createdAt: '2026-12-19T11:30:00.000Z',
      },
    ],
    recentAudit: overrides.recentAudit ?? [
      {
        id: 'audit-1',
        action: 'sync',
        targetType: 'system',
        targetId: 'sync',
        summary: 'Synced live connectors',
        detail: null,
        createdAt: '2026-12-19T11:55:00.000Z',
      },
    ],
    pushStatus: overrides.pushStatus ?? {
      enabled: true,
      subscriptionCount: 2,
      vapidPublicKey: 'synthetic-vapid-key',
      quietHoursPkt: { start: 22, end: 7 },
    },
    voiceStatus: overrides.voiceStatus ?? {
      available: true,
      model: 'base.en',
      warm: true,
    },
  };
}

describe('Slice 4: Live catalog normalization & retired-model cleanup without reload', () => {
  const catalogV1: ProviderCatalogEntry[] = normalizeProviderCatalogPayload({
    providers: [
      {
        providerInstanceId: 'antigravity_primary',
        driver: 'antigravity',
        displayName: 'Slot Alpha',
        shortBadge: 'SA',
        accentColor: '#1F7A8C',
        enabled: true,
        status: 'ok',
        models: [
          {
            id: 'gemini-3.8-flash',
            label: 'Gemini 3.8 Flash',
            options: [
              {
                id: 'thought_level',
                label: 'Thinking Level',
                defaultValue: 'medium',
                values: [
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' },
                ],
              },
            ],
          },
          {
            id: 'gemini-4-neon',
            label: 'Gemini Neon',
            options: [
              {
                id: 'thought_level',
                label: 'Thinking Level',
                defaultValue: 'high',
                values: [
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' },
                  { value: 'xhigh', label: 'Extra' },
                ],
              },
            ],
          },
        ],
      },
      {
        providerInstanceId: 'disabled_slot',
        driver: 'antigravity',
        displayName: 'Disabled Slot',
        enabled: false,
        status: 'unknown',
        models: [{ id: 'retired-hidden', label: 'Retired Hidden', options: [] }],
      },
    ],
  });

  const catalogV2: ProviderCatalogEntry[] = normalizeProviderCatalogPayload({
    providers: [
      {
        providerInstanceId: 'antigravity_primary',
        driver: 'antigravity',
        displayName: 'Slot Alpha',
        shortBadge: 'SA',
        accentColor: '#1F7A8C',
        enabled: true,
        status: 'ok',
        models: [
          {
            id: 'gemini-4-neon',
            label: 'Gemini Neon',
            options: [
              {
                id: 'thought_level',
                label: 'Thinking Level',
                defaultValue: 'high',
                values: [
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High' },
                  { value: 'xhigh', label: 'Extra' },
                ],
              },
            ],
          },
          {
            id: 'gemini-helium',
            label: 'Gemini Helium',
            options: [],
          },
        ],
      },
    ],
  });

  it('drops disabled providers and immediately removes retired models from dropdowns and in-memory picker state on refresh', () => {
    expect(catalogV1.map((p) => p.providerId)).toEqual(['antigravity_primary']);
    expect(catalogV2[0].models.map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-helium']);

    // Stale in-memory picker state referencing retired model reconciles immediately to live model + valid effort
    const reconciled = reconcileSelectionWithCatalog(catalogV2, {
      providerId: 'antigravity_primary',
      model: 'gemini-3.8-flash',
      effort: 'medium',
      effortOptionId: 'thought_level',
    });
    expect(reconciled).toEqual({
      changed: true,
      providerRemoved: false,
      modelRemoved: true,
      providerId: 'antigravity_primary',
      model: 'gemini-4-neon',
      effort: 'medium',
      effortOptionId: 'thought_level',
    });

    // Switching to an optionless live model clears stale effort
    const optionless = reconcileSelectionWithCatalog(catalogV2, {
      providerId: 'antigravity_primary',
      model: 'gemini-helium',
      effort: 'xhigh',
      effortOptionId: 'thought_level',
    });
    expect(optionless).toEqual({
      changed: true,
      providerRemoved: false,
      modelRemoved: false,
      providerId: 'antigravity_primary',
      model: 'gemini-helium',
      effort: null,
      effortOptionId: null,
    });

    // Removed provider clears in-memory selection cleanly
    const removedProvider = reconcileSelectionWithCatalog(catalogV2, {
      providerId: 'old_provider',
      model: 'gemini-3.8-flash',
      effort: 'high',
      effortOptionId: 'thought_level',
    });
    expect(removedProvider).toMatchObject({
      changed: true,
      providerRemoved: true,
      modelRemoved: true,
      providerId: '',
      model: '',
      effort: null,
    });

    // Rendering ModelEffortPicker before vs after catalog refresh drops retired model from DOM immediately
    const beforeHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(ModelEffortPicker, {
          entries: catalogV1,
          providerId: 'antigravity_primary',
          model: 'gemini-3.8-flash',
          effort: 'medium',
          mode: 'inline',
          onSelect: () => undefined,
        })
      )
    );
    expect(beforeHtml).toContain('gemini-3.8-flash');

    const afterHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(ModelEffortPicker, {
          entries: catalogV2,
          providerId: 'antigravity_primary',
          model: reconciled.model,
          effort: reconciled.effort,
          mode: 'inline',
          onSelect: () => undefined,
        })
      )
    );
    expect(afterHtml).not.toContain('gemini-3.8-flash');
    expect(afterHtml).not.toContain('Gemini 3.8 Flash');
    expect(afterHtml).toContain('Gemini Neon');
    expect(afterHtml).toContain('Gemini Helium');
  });
});

describe('Slice 4: capability boundaries of what T3 asks', () => {
  it('keeps permission approvals and secret requests clearly bounded to Open in T3 without breaking safeHttpUrl', () => {
    expect(safeHttpUrl('t3-thread://v2/env-test/thread-42')).toBeNull();
    expect(safeHttpUrl('https://sso.example.test/device')).toBe('https://sso.example.test/device');

    const approval = parseT3RuntimeRequest({
      t3RuntimeRequest: {
        turnItemId: 'ti-appr',
        requestId: 'req-appr',
        type: 'approval_request',
        prompt: 'Approve shell command',
      },
    })!;
    const approvalHtml = inTheApp(createElement(SecretRequestBanner, { request: approval, threadLink: 't3-thread://v2/env-test/thread-42' }));
    expect(approvalHtml).toContain('Open in T3 to approve or deny');
    expect(approvalHtml).toContain('href="https://app.t3.codes/threads/env-test/thread-42"');

    const secret = parseT3RuntimeRequest({
      t3RuntimeRequest: {
        turnItemId: 'ti-sec',
        type: 'secret_request',
        label: 'Cloud SSO login',
        url: 'https://sso.example.test/device',
        deviceCode: 'ABCD-1234',
      },
    })!;
    const secretHtml = inTheApp(createElement(SecretRequestBanner, { request: secret, threadLink: 't3-thread://v2/env-test/thread-42' }));
    expect(secretHtml).toContain('direct action in T3');
    expect(secretHtml).toContain('Open in T3 to save securely');
    expect(secretHtml).toContain('href="https://app.t3.codes/threads/env-test/thread-42"');
  });
});

describe('Slice 4: Move alerts, spoken answers and Priority & Noise Rules from Health to Settings', () => {
  it('removes alerts, spoken answers and Priority & Noise Rules from HealthView while keeping the check of every source', () => {
    const snapshot = makeSnapshot();
    const healthHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(HealthView, {
          snapshot,
          lost: false,
          onOpenSettings: () => undefined,
          onCheckNow: () => undefined,
        })
      )
    );

    expect(healthHtml).toContain('data-health-headline');
    expect(healthHtml).toContain('Check now');
    expect(healthHtml).not.toContain('Speak your answers');
    expect(healthHtml).not.toContain('Priority &amp; Noise Rules');
    expect(healthHtml).not.toContain('Quiet hours');
    expect(healthHtml).not.toContain('Mute routine staging notices');
  });

  it('renders alerts, spoken answers and Priority & Noise Rules inside AutomationSettingsView with interactive controls', () => {
    const snapshot = makeSnapshot();
    const settingsHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(AutomationSettingsView, {
          snapshot,
          onSnapshot: () => undefined,
          onOpenHealth: () => undefined,
        })
      )
    );

    expect(settingsHtml).toContain('data-settings-view');
    expect(settingsHtml).toContain('data-settings-alerts');
    expect(settingsHtml).toContain('Alerts in this browser');
    // Which of the browsers with alerts are other ones shows once this one is checked.
    expect(settingsHtml).toContain('Checking this browser…');
    expect(settingsHtml).not.toContain('other browsers');
    expect(settingsHtml).toContain('data-settings-voice');
    expect(settingsHtml).toContain('Speak your answers');
    // This test runs without a microphone.
    expect(settingsHtml).toContain('This browser cannot record.');

    expect(settingsHtml).toContain('data-settings-rules');
    expect(settingsHtml).toContain('Priority &amp; Noise Rules (2)');
    expect(settingsHtml).toContain('Mute routine staging notices');
    expect(settingsHtml).toContain('Always boost release bot alerts');
    expect(settingsHtml).toContain('data-rule-toggle="rule-1"');
    expect(settingsHtml).toContain('aria-pressed="true"');
    expect(settingsHtml).toContain('data-rule-toggle="rule-2"');
    expect(settingsHtml).toContain('aria-pressed="false"');
    expect(settingsHtml).toContain('data-rule-delete="rule-1"');
  });
});
