import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AutomationSettingsView } from '@/components/AutomationSettingsView';
import { HealthView } from '@/components/HealthView';
import {
  ModelEffortPicker,
  reconcileSelectionWithCatalog,
} from '@/components/composer/ModelEffortPicker';
import {
  buildUserInputAnswers,
  parseT3RuntimeRequest,
  safeT3Link,
  SecretRequestBanner,
} from '@/components/inbox/SecretRequestBanner';
import { safeHttpUrl } from '@/lib/api';
import { clearScopedDraft, scopedDraftKey, writeScopedDraft } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import { normalizeProviderCatalogPayload } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
import type { DashboardSnapshot } from '@/lib/types';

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

describe('Slice 4: Native T3 user-input UI & capability boundaries', () => {
  it('shows a submitted question as read-only and resets immediately on hash rotation under the same ID', () => {
    const requestId = 'prompt-a';
    const key = scopedDraftKey('card-a', 't3-user-input', requestId);
    const render = (questionsHash: string) => renderToStaticMarkup(
      createElement(FluidProvider, null, createElement(SecretRequestBanner, {
        scopeKey: 'card-a', threadLink: 't3-thread://v2/example/thread-1',
        request: { kind: 'user_input_request', requestId, questionsHash,
          questions: [{ id: 'target', question: 'Which target?', allowCustom: true, options: [] }] },
        onSubmitAnswers: async () => ({ resolved: false, stillPending: true }),
      }))
    );
    const first = 'a'.repeat(64);
    writeScopedDraft(key, JSON.stringify({ custom: { target: 'Blue' }, stillPending: true }), first);
    try {
      const waiting = render(first);
      expect(waiting).toContain('data-user-input-still-pending');
      expect(waiting).toContain('waiting for T3');
      expect(waiting).toContain('data-open-t3-input');
      expect(waiting).not.toContain('data-submit-user-input');
      expect(waiting).toMatch(/<input[^>]*\sdisabled=/);
      const next = render('b'.repeat(64));
      expect(next).toContain('data-submit-user-input');
      expect(next).not.toMatch(/data-user-input-still-pending|data-user-input-error|Blue|Answer submitted/);
      expect(next).not.toMatch(/<input[^>]*\sdisabled=/);
    } finally {
      clearScopedDraft(key);
    }
  });

  it('parses requestId, questionsHash, headers, option descriptions, and builds structured answers map', () => {
    const hash = 'a'.repeat(64);
    const req = parseT3RuntimeRequest({
      t3RuntimeRequest: {
        turnItemId: 'turn-item-99',
        requestId: 'runtime-req-99',
        type: 'user_input_request',
        questionsHash: hash,
        questions: [
          {
            id: 'target_env',
            header: 'Environment',
            question: 'Where should we deploy?',
            multiSelect: false,
            options: [
              { label: 'Staging', description: 'Safe pre-prod cluster' },
              { label: 'Canary', description: '10% traffic slice' },
            ],
          },
          {
            id: 'notify_channels',
            header: 'Alerts',
            question: 'Which channels should be notified?',
            multiSelect: true,
            options: [{ label: 'Email' }, { label: 'Chat' }],
          },
        ],
      },
    });
    expect(req?.kind).toBe('user_input_request');
    if (req?.kind !== 'user_input_request') return;
    expect(req.requestId).toBe('runtime-req-99');
    expect(req.questionsHash).toBe(hash);
    expect(req.questions[0].header).toBe('Environment');
    expect(req.questions[0].options[0].description).toBe('Safe pre-prod cluster');

    expect(
      buildUserInputAnswers(
        req.questions,
        { target_env: ['Staging'], notify_channels: ['Email', 'Chat'] },
        { target_env: '', notify_channels: 'Ops' }
      )
    ).toEqual({
      target_env: 'Staging',
      notify_channels: 'Email, Chat, Ops',
    });

    const html = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(SecretRequestBanner, {
          request: req,
          threadLink: 't3-thread://v2/env-test/thread-1',
          onSubmitAnswers: async () => ({ resolved: true, stillPending: false }),
        })
      )
    );
    expect(html).toContain('data-submit-user-input');
    expect(html).toContain(`data-questions-hash="${hash}"`);
    expect(html).toContain('Safe pre-prod cluster');
    expect(html).toContain('Submit answers');
    expect(html).toContain('href="t3-thread://v2/env-test/thread-1"');
  });

  it('keeps permission approvals and secret requests clearly bounded to Open in T3 without breaking safeHttpUrl', () => {
    expect(safeT3Link('t3-thread://v2/env-test/thread-42')).toBe('t3-thread://v2/env-test/thread-42');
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
    const approvalHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(SecretRequestBanner, {
          request: approval,
          threadLink: 't3-thread://v2/env-test/thread-42',
        })
      )
    );
    expect(approvalHtml).toContain('Open in T3 to approve or deny');
    expect(approvalHtml).toContain('href="t3-thread://v2/env-test/thread-42"');
    expect(approvalHtml).not.toContain('data-submit-user-input');

    const secret = parseT3RuntimeRequest({
      t3RuntimeRequest: {
        turnItemId: 'ti-sec',
        type: 'secret_request',
        label: 'Cloud SSO login',
        url: 'https://sso.example.test/device',
        deviceCode: 'ABCD-1234',
      },
    })!;
    const secretHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(SecretRequestBanner, {
          request: secret,
          threadLink: 't3-thread://v2/env-test/thread-42',
        })
      )
    );
    expect(secretHtml).toContain('direct action in T3');
    expect(secretHtml).toContain('Open in T3 to save securely');
    expect(secretHtml).toContain('href="t3-thread://v2/env-test/thread-42"');
    expect(secretHtml).not.toContain('data-submit-user-input');
  });
});

describe('Slice 4: Move alerts, spoken answers and Priority & Noise Rules from Health to Settings', () => {
  it('removes alerts, spoken answers and Priority & Noise Rules from HealthView while keeping connector, auth, sync, and activity controls', () => {
    const snapshot = makeSnapshot();
    const healthHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(HealthView, {
          snapshot,
          workspaceFilter: 'all',
          onSnapshot: () => undefined,
          onOpenSettings: () => undefined,
          onSyncNow: () => undefined,
          onOpenActivity: () => undefined,
        })
      )
    );

    expect(healthHtml).toContain('All connectors healthy');
    expect(healthHtml).toContain('1 account signed in');
    expect(healthHtml).toContain('Sync now');
    expect(healthHtml).toContain('Recent activity (1)');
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
    expect(settingsHtml).toContain('Ready');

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
