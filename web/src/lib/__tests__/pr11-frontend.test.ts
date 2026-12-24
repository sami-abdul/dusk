import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ComposerEdgeBanners,
  resolveActiveSubBannerState,
} from '@/components/composer/ComposerEdgeBanners';
import {
  buildFallbackProviderCatalog,
  extractEffortOption,
  filterCatalogModels,
  ModelEffortPicker,
  normalizeEffortLabel,
  resolveValidEffort,
} from '@/components/composer/ModelEffortPicker';
import { planLogo } from '@/components/logos/marks';
import {
  formatUserInputReply,
  parseT3RuntimeRequest,
  safeT3Link,
  SecretRequestBanner,
} from '@/components/inbox/SecretRequestBanner';
import {
  computeRailBadges,
  computeViewBadges,
  getActionableHealthSummary,
} from '@/lib/badges';
import {
  buildCardToastOptions,
  cardToastRef,
  extractCardToastData,
} from '@/lib/cardToast';
import { FluidProvider } from '@/lib/fluid-provider';
import { normalizeAutomationSettings } from '@/lib/pr11-api';
import type { ProviderCatalogEntry, ProviderCatalogModel } from '@/lib/pr11-types';
import type {
  DashboardSnapshot,
  HealthCheck,
  InboxCard,
  SubscriptionStatus,
} from '@/lib/types';

function makeSub(overrides: Partial<SubscriptionStatus> = {}): SubscriptionStatus {
  return {
    id: overrides.id ?? 'sub_slot_a',
    name: overrides.name ?? 'Slot Alpha',
    provider: overrides.provider ?? 'claude',
    providerId: overrides.providerId ?? 'claude-slot-a',
    state: overrides.state ?? 'can_serve',
    canServe: overrides.canServe ?? true,
    fiveHourPct: overrides.fiveHourPct ?? 12,
    sevenDayPct: overrides.sevenDayPct ?? 24,
    fiveHourResetsAt: overrides.fiveHourResetsAt ?? null,
    sevenDayResetsAt: overrides.sevenDayResetsAt ?? null,
    runs24h: overrides.runs24h ?? 4,
    failedRuns24h: overrides.failedRuns24h ?? 0,
    routingOrder: overrides.routingOrder ?? 1,
    isLastResort: overrides.isLastResort ?? false,
    updatedAt: overrides.updatedAt ?? '2026-12-19T12:00:00.000Z',
  };
}

function makeCheck(overrides: Partial<HealthCheck> = {}): HealthCheck {
  return {
    id: overrides.id ?? 'connector:email',
    category: overrides.category ?? 'connector',
    name: overrides.name ?? 'Email Connector',
    state: overrides.state ?? 'ok',
    summary: overrides.summary ?? 'Healthy',
    detail: overrides.detail ?? null,
    repairHint: overrides.repairHint ?? null,
    lastCheckedAt: overrides.lastCheckedAt ?? '2026-12-19T12:00:00.000Z',
    lastSuccessAt: overrides.lastSuccessAt ?? '2026-12-19T12:00:00.000Z',
  };
}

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
    health: overrides.health ?? [],
    subscriptions: overrides.subscriptions ?? [],
    trackers: overrides.trackers ?? [],
    rules: overrides.rules ?? [],
    recentAudit: overrides.recentAudit ?? [],
    pushStatus: overrides.pushStatus ?? {
      enabled: false,
      subscriptionCount: 0,
      vapidPublicKey: null,
      quietHoursPkt: { start: 23, end: 7 },
    },
    voiceStatus: overrides.voiceStatus ?? {
      available: false,
      model: 'none',
    },
  };
}

// ---------------------------------------------------------------------------
// 1. ModelEffortPicker option mapping, fallback catalog & 3-column render
// ---------------------------------------------------------------------------

describe('ModelEffortPicker option mapping and catalog helpers', () => {
  it('extracts Thinking Level / Effort choices dynamically from selectedModel.options[0]', () => {
    const claudeModel: ProviderCatalogModel = {
      id: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      options: [
        {
          id: 'effort',
          label: 'Thinking Level',
          defaultValue: 'high',
          choices: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'ultrathink', label: 'Ultrathink' },
          ],
        },
      ],
    };

    const opt = extractEffortOption(claudeModel);
    expect(opt).toMatchObject({
      id: 'effort',
      label: 'Thinking Level',
      defaultValue: 'high',
    });
    expect(opt?.choices.map((c) => c.label)).toEqual(['Low', 'Medium', 'High', 'Ultrathink']);

    // Preserves valid effort; resets incompatible effort to model default
    expect(resolveValidEffort(claudeModel, 'ultrathink')).toEqual({
      effort: 'ultrathink',
      optionId: 'effort',
    });
    expect(resolveValidEffort(claudeModel, 'xhigh')).toEqual({
      effort: 'high',
      optionId: 'effort',
    });

    // Supports raw string `values` payloads from backend catalogs
    const codexRaw = {
      id: 'gpt-test-model',
      options: [{ id: 'reasoningEffort', label: 'Effort', values: ['low', 'medium', 'high', 'xhigh'], default: 'medium' }],
    } as unknown as ProviderCatalogModel;
    const codexOpt = extractEffortOption(codexRaw);
    expect(codexOpt?.choices.map((c) => [c.value, c.label])).toEqual([
      ['low', 'Low'],
      ['medium', 'Medium'],
      ['high', 'High'],
      ['xhigh', 'Extra'],
    ]);
    expect(codexOpt?.defaultValue).toBe('medium');

    // Models without options return null effort cleanly
    expect(extractEffortOption({ id: 'plain-model' })).toBeNull();
    expect(resolveValidEffort({ id: 'plain-model' }, 'high')).toEqual({
      effort: null,
      optionId: null,
    });
  });

  it('filters models, and builds a fallback catalog from subscriptions', () => {
    expect(normalizeEffortLabel('xhigh')).toBe('Extra');
    expect(normalizeEffortLabel('ultrathink')).toBe('Ultrathink');

    const subs = [
      makeSub({ name: 'Slot Alpha', provider: 'claude', providerId: 'claude-a', state: 'can_serve' }),
      makeSub({ name: 'Slot Beta', provider: 'codex', providerId: 'codex-b', state: 'limited', canServe: false }),
      makeSub({ name: 'Slot Gamma', provider: 'antigravity', providerId: 'antigravity-c', state: 'signed_out', canServe: false }),
    ];
    const catalog = buildFallbackProviderCatalog(subs, {
      activeProviderId: 'claude-a',
      activeModel: 'claude-custom-preview',
    });

    expect(catalog.map((e) => [e.providerId, e.label, e.status])).toEqual([
      ['claude-a', 'Slot Alpha', 'ok'],
      ['codex-b', 'Slot Beta', 'limited'],
      ['antigravity-c', 'Slot Gamma', 'signed_out'],
    ]);
    expect(catalog[0].models[0].id).toBe('claude-custom-preview');
    expect(extractEffortOption(catalog[0].models[0])?.choices.length).toBeGreaterThanOrEqual(4);

    const filtered = filterCatalogModels(catalog[0].models, 'sonnet');
    expect(filtered.every((m) => m.id.includes('sonnet'))).toBe(true);

    // The plan of an open thread that no subscription names still says which plan it is, for its logo.
    const [open] = buildFallbackProviderCatalog(subs, { activeProviderId: 'cursor', activeModel: 'auto' });
    expect(planLogo(open.provider)).toBe('cursor');
  });

  it('renders the 3-column inline picker with provider rail, search input, and dynamic effort choices', () => {
    const entries: ProviderCatalogEntry[] = [
      {
        providerId: 'claude-primary',
        label: 'Primary Slot',
        provider: 'claude',
        status: 'ok',
        defaultModel: 'claude-opus-5-5',
        models: [
          {
            id: 'claude-opus-5-5',
            label: 'claude-opus-5-5',
            options: [
              {
                id: 'effort',
                label: 'Thinking Level',
                defaultValue: 'high',
                choices: [
                  { value: 'low', label: 'Low' },
                  { value: 'high', label: 'High' },
                  { value: 'max', label: 'Max' },
                ],
              },
            ],
          },
        ],
      },
    ];

    const html = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(ModelEffortPicker, {
          entries,
          providerId: 'claude-primary',
          model: 'claude-opus-5-5',
          effort: 'max',
          mode: 'inline',
          onSelect: () => undefined,
        })
      )
    );
    expect(html).toContain('data-picker-providers');
    expect(html).toContain('data-picker-models');
    expect(html).toContain('data-picker-effort');
    expect(html).toContain('Search models...');
    expect(html).toContain('Thinking Level');
    expect(html).toContain('Max');
    expect(html).toContain('Primary Slot');
  });
});

// ---------------------------------------------------------------------------
// 2. Health left-rail badge parity (broken + signed_out + degraded + unknown)
// ---------------------------------------------------------------------------

describe('Health left-rail badge parity with Health view banner', () => {
  it('counts degraded and unknown connectors with amber tone and hides badge when all ok', () => {
    const healthySnap = makeSnapshot({
      health: [
        makeCheck({ id: 'connector:email', state: 'ok' }),
        makeCheck({ id: 'connector:plane', state: 'ok' }),
        makeCheck({ id: 'host:resources', category: 'host', state: 'degraded' }),
      ],
      subscriptions: [
        makeSub({ name: 'Slot A', state: 'can_serve' }),
        makeSub({ name: 'Slot B', state: 'limited', canServe: false }),
      ],
    });
    expect(getActionableHealthSummary(healthySnap)).toMatchObject({
      count: 0,
      criticalCount: 0,
      warningCount: 0,
      severity: 'ok',
    });
    expect(computeRailBadges(healthySnap, 'all').health.count).toBe(0);
    expect(computeViewBadges(healthySnap, 'all').health.count).toBe(0);

    // Degraded + unknown connectors -> amber badge with exact count 2
    const degradedSnap = makeSnapshot({
      health: [
        makeCheck({ id: 'connector:email', name: 'Email', state: 'ok' }),
        makeCheck({ id: 'connector:linear', name: 'Linear', state: 'degraded' }),
        makeCheck({ id: 'connector:plane', name: 'Plane', state: 'unknown' }),
      ],
      subscriptions: [makeSub({ name: 'Slot A', state: 'can_serve' })],
    });
    const degradedSummary = getActionableHealthSummary(degradedSnap);
    expect(degradedSummary).toMatchObject({
      count: 2,
      criticalCount: 0,
      warningCount: 2,
      severity: 'high',
      tone: 'amber',
    });
    expect(computeRailBadges(degradedSnap, 'all').health).toEqual({
      count: 2,
      tone: 'amber',
    });
  });

  it('escalates tone to crimson when any broken connector or signed-out account exists alongside degraded/unknown', () => {
    const mixedSnap = makeSnapshot({
      health: [
        makeCheck({ id: 'connector:email', name: 'Email', state: 'broken' }),
        makeCheck({ id: 'connector:linear', name: 'Linear', state: 'degraded' }),
        makeCheck({ id: 'connector:plane', name: 'Plane', state: 'unknown' }),
        makeCheck({ id: 'wattson:logins', category: 'watch', name: 'Logins', state: 'broken' }),
      ],
      subscriptions: [
        makeSub({ name: 'Slot A', state: 'can_serve' }),
        makeSub({ name: 'Slot B', state: 'signed_out', canServe: false }),
      ],
    });

    const summary = getActionableHealthSummary(mixedSnap);
    // 1 broken connector + 1 signed_out account (wattson:logins folded) + 1 degraded + 1 unknown = 4
    expect(summary).toMatchObject({
      count: 4,
      criticalCount: 2,
      warningCount: 2,
      severity: 'urgent',
      tone: 'crimson',
    });
    expect(summary.criticalLabels).toEqual(['Email', 'Slot B needs sign-in']);
    expect(computeViewBadges(mixedSnap, 'all').health).toEqual({
      count: 4,
      tone: 'crimson',
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Clickable card link metadata on notification toasts (cardToast)
// ---------------------------------------------------------------------------

describe('cardToast jump metadata builder and extractor', () => {
  it('attaches cardId and cardTitle to toast data while preserving Undo actions', () => {
    const undo = () => undefined;
    const opts = buildCardToastOptions({
      cardId: 'card-42',
      cardTitle: 'Approve release cutover',
      description: 'Marked done.',
      action: { label: 'Undo', onAction: undo },
    });

    expect(opts.description).toBe('Marked done.');
    expect(opts.action).toEqual({ label: 'Undo', onAction: undo });
    expect(extractCardToastData(opts.data)).toEqual({
      cardId: 'card-42',
      cardTitle: 'Approve release cutover',
    });
  });

  it('returns null for non-card toasts and derives ref safely from InboxCard', () => {
    expect(extractCardToastData(undefined)).toBeNull();
    expect(extractCardToastData({})).toBeNull();
    expect(extractCardToastData({ cardId: '   ' })).toBeNull();
    expect(cardToastRef({ id: 'c-9', title: '', summary: 'Follow up with team' })).toEqual({
      cardId: 'c-9',
      cardTitle: 'Follow up with team',
    });
  });

  it('names a card by its thread where the headline is a state and no name', () => {
    const title = 'Build the app for the store';
    const about = (card: Partial<InboxCard>) =>
      cardToastRef({ id: 'c', title: `${title}: x`, summary: 'Run failed', source: 't3', metadata: {}, threadTitle: title, ...card }).cardTitle;
    expect(about({ kind: 'failed_run' })).toBe(title);
    for (const state of ['Reply requested', 'Sign-in requested', 'Approval requested', 'Input requested in T3', 'Review command in T3'])
      expect(about({ kind: 'decision', summary: state, metadata: { environment: {} } })).toBe(title);
    // An agent's own words name the card as its row does, also after a run that failed.
    expect(about({ kind: 'decision', summary: 'Pick a colour' })).toBe('Pick a colour');
    expect(about({ kind: 'failed_run', summary: 'Which store do I build it for?' })).toBe('Which store do I build it for?');
    expect(about({ kind: 'failed_run', threadTitle: null })).toBe('Run failed');
  });
});

// ---------------------------------------------------------------------------
// 4. ComposerEdgeBanners, SecretRequestBanner & AutomationSettings helpers
// ---------------------------------------------------------------------------

describe('Edge banners, T3 runtime request banner, and Automation settings normalizer', () => {
  it('normalizes active subscription status from either SubscriptionStatus or ProviderCatalogEntry', () => {
    expect(
      resolveActiveSubBannerState(
        makeSub({ name: 'Slot Alpha', state: 'limited', canServe: false, fiveHourPct: 100, fiveHourResetsAt: '2026-12-19T14:00:00.000Z' })
      )
    ).toEqual({
      accountName: 'Slot Alpha',
      status: 'limited',
      resetsAt: '2026-12-19T14:00:00.000Z',
    });

    const html = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(ComposerEdgeBanners, {
          activeSub: makeSub({ name: 'Slot Alpha', state: 'limited', canServe: false, sevenDayPct: 100 }),
          onSwitchProvider: () => undefined,
        })
      )
    );
    expect(html).not.toContain('Usage limit reached');
    expect(html).not.toContain('Switch provider');
    expect(html).not.toContain('data-edge-banner');
  });

  it('keeps authentication actions visible even if the signed-out account is over quota', () => {
    const html = renderToStaticMarkup(createElement(FluidProvider, null, createElement(ComposerEdgeBanners, {
      activeSub: makeSub({ state: 'signed_out', canServe: false, fiveHourPct: 100 }),
      onSwitchProvider: () => undefined, onOpenHealth: () => undefined,
    })));
    expect(html).toContain('data-edge-banner="signed_out"');
    expect(html).toContain('Switch provider');
    expect(html).toContain('Open Health');
    expect(html).not.toContain('Usage limit reached');
  });

  it('hides quota warnings for missing, partial, serving and unknown readings', () => {
    const limited = { ...makeSub(), state: 'limited' as const, canServe: false, fiveHourPct: null, sevenDayPct: null };
    for (const activeSub of [
      { ...limited, runs24h: 1, failedRuns24h: 0 },
      { ...limited, fiveHourPct: 99, sevenDayPct: 30 },
      { ...limited, canServe: true, fiveHourPct: 100 },
      { ...limited, state: 'unknown' as const, fiveHourPct: 100 },
      { provider: 'other', label: 'Slot', providerId: 'slot', status: 'limited' as const },
    ]) {
      const html = renderToStaticMarkup(createElement(ComposerEdgeBanners, { activeSub }));
      expect(html).not.toContain('Usage limit reached');
    }
    expect(resolveActiveSubBannerState({ ...limited, quotaExhausted: true })?.status).toBe('limited');
    expect(resolveActiveSubBannerState({ ...limited, state: 'signed_out' })?.status).toBe('signed_out');
    expect(resolveActiveSubBannerState({
      provider: 'other', label: 'Slot', providerId: 'slot', status: 'limited',
      sevenDayPct: 100, fiveHourPct: 70, sevenDayResetsAt: 'later', fiveHourResetsAt: 'sooner',
    })).toEqual({ accountName: 'Slot', status: 'limited', resetsAt: 'later' });
  });

  it('parses secret_request and user_input_request safely and rejects unsafe URLs', () => {
    expect(safeT3Link('https://t3.example/thread/1')).toBe('https://t3.example/thread/1');
    expect(safeT3Link('t3-thread://v2/env/1')).toBe('t3-thread://v2/env/1');
    expect(safeT3Link('javascript:alert(1)')).toBeNull();

    const secretReq = parseT3RuntimeRequest({
      t3RuntimeRequest: {
        kind: 'secret_request',
        title: 'Cloud SSO sign-in',
        reason: 'Refresh staging session token',
        url: 'https://sso.example/device',
        deviceCode: 'ABCD-1234',
      },
    });
    expect(secretReq?.kind).toBe('secret_request');

    const secretHtml = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(SecretRequestBanner, {
          request: secretReq!,
          threadLink: 'https://t3.example/thread/9',
        })
      )
    );
    expect(secretHtml).toContain('Cloud SSO sign-in');
    expect(secretHtml).toContain('ABCD-1234');
    expect(secretHtml).toContain('Open in T3 to save securely');

    const inputReq = parseT3RuntimeRequest({
      t3RuntimeRequest: {
        kind: 'user_input_request',
        question: 'Which environment should we deploy?',
        options: ['Staging', 'Production'],
      },
    });
    expect(inputReq?.kind).toBe('user_input_request');
    if (inputReq?.kind === 'user_input_request') {
      expect(formatUserInputReply(inputReq.questions, { 'q-1': ['Staging'] }, {})).toBe('Staging');
    }
  });

  it('normalizes extensible automation tasks including future backend task ids', () => {
    const state = normalizeAutomationSettings({
      settings: {
        enabled: true,
        provider: 'claude-slot-a',
        model: 'claude-sonnet-5-5',
        effort: 'medium',
        intervalMinutes: 15,
        tasks: [
          { id: 'reconcile_cards', label: 'Clear old asks', enabled: true, lastStatus: 'ok', lastSummary: 'Cleared 2 old asks.' },
          { id: 'future_custom_sweeper', label: 'Custom Sweeper', description: 'Future task', enabled: false, lastStatus: 'idle' },
        ],
        recentRuns: [
          { id: 'r1', taskId: 'reconcile_cards', startedAt: '2026-12-19T11:45:00.000Z', status: 'ok', summary: 'Cleared 2 old asks.' },
        ],
      },
    });

    expect(state.enabled).toBe(true);
    expect(state.intervalMinutes).toBe(15);
    expect(state.tasks.map((t) => t.id)).toEqual(['reconcile_cards', 'future_custom_sweeper']);
    expect(state.tasks.map((t) => t.label)).toEqual(['Clear old asks', 'Custom Sweeper']);
    expect(state.recentRuns.map((run) => run.taskLabel)).toEqual(['Clear old asks']);
  });

  it('keeps native T3 approval requests distinct from chat sends', () => {
    const approvalReq = parseT3RuntimeRequest({
      t3RuntimeRequest: {
        kind: 'approval_request',
        title: 'Run database migration',
        command: 'pnpm db:migrate',
      },
    });
    expect(approvalReq?.kind).toBe('approval_request');
    const html = renderToStaticMarkup(
      createElement(
        FluidProvider,
        null,
        createElement(SecretRequestBanner, {
          request: approvalReq!,
          threadLink: 'https://t3.example/thread/42',
        })
      )
    );
    expect(html).toContain('Open in T3 to approve or deny');
    expect(html).toContain('Native T3 approval');
    expect(html).not.toContain('>Deny<');
  });
});
