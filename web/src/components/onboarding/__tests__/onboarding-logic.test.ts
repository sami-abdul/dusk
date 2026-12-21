import { describe, expect, it } from 'vitest';
import { chosenCount, monogram, NO_CONNECTORS, OAUTH_CONNECTORS, toggleOAuth, toggleReuse } from '../connectors';
import {
  chooseRoute,
  emptyMapSelection,
  liveCount,
  localEnvironment,
  mapEnvironments,
  mapLines,
  routeFor,
  SAMPLE_ENVIRONMENTS,
  toggleEnvironment,
} from '../environments';
import {
  clampStep,
  flowKeyIntent,
  flowReducer,
  initialFlowState,
  newerChoices,
  preferencesPatch,
  rebasePatch,
  startStep,
  withTimeZone,
} from '../flow-state';
import {
  candidateChoice,
  cleanClusterLabel,
  clusterSummary,
  leaveRulesOnly,
  mergeCluster,
  MODEL_ROWS,
  quotaBadge,
  rankCandidates,
  renameCluster,
  sameChoice,
  splitCluster,
  visibleCandidates,
  withEffort,
  withModel,
} from '../import-plan';
import { clockValue, formatCountdown, qrPath } from '../mobile-pair';
import { isOnboardingState } from '../onboarding-api';
import {
  applyClusterOverrides,
  combinePatches,
  defaultOnboardingPreferences,
  mergePreferences,
  type OnboardingStatePatch,
  type WorkspaceClusterOverride,
} from '../onboarding-types';
import { initialMode, previewRequested, withoutPreviewParam } from '../useOnboardingController';
import { candidates, scanResult, stateDto } from './fixtures';

const clusters = scanResult().clusters;

describe('workspace renames and merges', () => {
  it('cleans a name the way the server stores it', () => {
    expect(cleanClusterLabel('  Payments   Core ')).toBe('Payments Core');
    expect(cleanClusterLabel('ﬁnance')).toBe('finance');
    expect(cleanClusterLabel('   ')).toBeNull();
    expect(cleanClusterLabel('x'.repeat(60))).toHaveLength(40);
    expect(cleanClusterLabel('bad\u0007name')).toBeNull();
  });

  it('renames, and drops the rename when the name goes back or goes blank', () => {
    const renamed = renameCluster([], clusters[0], 'Payments');
    expect(renamed).toEqual([{ clusterId: 'ws:payments-api', label: 'Payments' }]);
    expect(renameCluster(renamed, clusters[0], 'Payments API')).toEqual([]);
    expect(renameCluster(renamed, clusters[0], '  ')).toEqual([]);
  });

  it('keeps a merge when renaming, and a rename when merging', () => {
    const merged = mergeCluster([], 'ws:design-system', 'ws:payments-api');
    const both = renameCluster(merged, clusters[2], 'Design');
    expect(both).toEqual([{ clusterId: 'ws:design-system', label: 'Design', mergeInto: 'ws:payments-api' }]);
    expect(mergeCluster(renameCluster([], clusters[0], 'Pay'), 'ws:payments-api', 'ws:mobile-checkout')).toEqual([
      { clusterId: 'ws:payments-api', label: 'Pay', mergeInto: 'ws:mobile-checkout' },
    ]);
  });

  it('refuses a merge into itself or one that would loop', () => {
    expect(mergeCluster([], 'ws:payments-api', 'ws:payments-api')).toEqual([]);
    const chain: WorkspaceClusterOverride[] = [
      { clusterId: 'ws:mobile-checkout', mergeInto: 'ws:design-system' },
      { clusterId: 'ws:design-system', mergeInto: 'ws:payments-api' },
    ];
    expect(mergeCluster(chain, 'ws:payments-api', 'ws:mobile-checkout')).toEqual(chain);
  });

  it('splits every merge that ends in a workspace and keeps renames', () => {
    const overrides: WorkspaceClusterOverride[] = [
      { clusterId: 'ws:mobile-checkout', mergeInto: 'ws:design-system', label: 'Checkout' },
      { clusterId: 'ws:design-system', mergeInto: 'ws:payments-api' },
    ];
    expect(splitCluster(overrides, 'ws:payments-api')).toEqual([{ clusterId: 'ws:mobile-checkout', label: 'Checkout' }]);
    expect(splitCluster(overrides, 'ws:mobile-checkout')).toEqual(overrides);
  });

  it('applies overrides like the server: chains, sums, sorting and stale targets', () => {
    const shown = applyClusterOverrides(clusters, [
      { clusterId: 'ws:design-system', mergeInto: 'ws:mobile-checkout' },
      { clusterId: 'ws:mobile-checkout', label: 'Checkout' },
      { clusterId: 'ws:payments-api', mergeInto: 'ws:gone' },
    ]);
    expect(shown.map((c) => [c.id, c.label, c.threadCount, c.buriedAskCount, c.mergedFrom])).toEqual([
      ['ws:mobile-checkout', 'Checkout', 9, 2, ['ws:design-system']],
      ['ws:payments-api', 'Payments API', 6, 2, []],
    ]);
  });

  it('summarises workspace names for the tile', () => {
    expect(clusterSummary(clusters)).toBe('Payments API +2');
    expect(clusterSummary(clusters.slice(0, 1))).toBe('Payments API');
    expect(clusterSummary([])).toBe('None yet');
  });
});

describe('maintenance model choice', () => {
  it('builds a choice from a candidate and compares choices', () => {
    const choice = candidateChoice(candidates[0]);
    expect(choice).toEqual({ rulesOnly: false, providerInstanceId: 'codex-main', model: 'model-mini', effort: 'low' });
    expect(sameChoice(choice, { ...choice })).toBe(true);
    expect(sameChoice(choice, withEffort(choice, 'medium'))).toBe(false);
    expect(sameChoice({ rulesOnly: true }, { rulesOnly: true })).toBe(true);
    expect(sameChoice(null, null)).toBe(true);
    expect(sameChoice(choice, null)).toBe(false);
    expect(withModel({ rulesOnly: true }, 'x')).toEqual({ rulesOnly: true });
    expect(withModel(choice, 'model-large')).toMatchObject({ model: 'model-large' });
  });

  it('labels quota headroom for each subscription', () => {
    expect(quotaBadge(candidates[0])).toEqual({ tone: 'ok', text: 'Healthy · 82%' });
    expect(quotaBadge(candidates[1])).toEqual({ tone: 'high', text: 'Low · 12%' });
    const out = { ...candidates[1], quota: { ...candidates[1].quota, exhausted: true } };
    expect(quotaBadge(out)).toEqual({ tone: 'urgent', text: 'Out of quota' });
    const unknown = { ...candidates[0], quota: { ...candidates[0].quota, headroomPct: null, healthy: false } };
    expect(quotaBadge(unknown).text).toBe('Quota unknown');
  });

  it('leaves rules-only for the remembered model, then the smart default, then the healthiest', () => {
    const smart = scanResult().maintenance.smartDefault;
    const remembered = candidateChoice(candidates[1]);
    expect(leaveRulesOnly(remembered, smart, candidates)).toBe(remembered);
    expect(leaveRulesOnly(null, smart, candidates)).toBe(smart);
    expect(leaveRulesOnly(null, { rulesOnly: true }, candidates)).toEqual(candidateChoice(candidates[0]));
    expect(leaveRulesOnly(null, { rulesOnly: true }, [])).toEqual({ rulesOnly: true });
    // A remembered subscription that has gone falls through to the default.
    expect(leaveRulesOnly({ rulesOnly: false, providerInstanceId: 'gone', model: 'small-model', effort: null }, smart, candidates)).toBe(smart);
  });

  it('ranks the smart default first, then healthy subscriptions by quota left', () => {
    const make = (id: string, headroomPct: number | null, healthy: boolean) => ({
      ...candidates[0],
      providerInstanceId: id,
      quota: { ...candidates[0].quota, headroomPct, healthy },
    });
    const list = [make('low', 10, false), make('unknown', null, false), make('mid', 50, true), make('top', 90, true), make('pick', 20, true)];
    const ids = (xs: { providerInstanceId: string }[]) => xs.map((c) => c.providerInstanceId);
    const pick = { rulesOnly: false as const, providerInstanceId: 'pick', model: 'model-mini', effort: null };
    expect(ids(rankCandidates(list, pick))).toEqual(['pick', 'top', 'mid', 'low', 'unknown']);
    expect(ids(rankCandidates(list, { rulesOnly: true }))).toEqual(['top', 'mid', 'pick', 'low', 'unknown']);
    // The input keeps T3's order.
    expect(ids(list)).toEqual(['low', 'unknown', 'mid', 'top', 'pick']);

    const ranked = rankCandidates(list, { rulesOnly: true });
    expect(MODEL_ROWS).toBe(3);
    expect(ids(visibleCandidates(ranked, null, false))).toEqual(['top', 'mid', 'pick']);
    expect(ids(visibleCandidates(ranked, ranked[4], false))).toEqual(['top', 'mid', 'pick', 'unknown']);
    expect(visibleCandidates(ranked, null, true)).toHaveLength(5);
  });
});

describe('environments map', () => {
  const local = localEnvironment({ localT3Detected: true, hostLabel: 'build-host' });

  it('always starts with this device and adds samples only to a replay', () => {
    expect(mapEnvironments(local, undefined, 'first-run').map((e) => e.id)).toEqual(['local']);
    expect(mapEnvironments(local, undefined, 'preview').map((e) => e.id)).toEqual(['local', ...SAMPLE_ENVIRONMENTS.map((e) => e.id)]);
    const supplied = Array.from({ length: 6 }, (_, i) => ({ ...SAMPLE_ENVIRONMENTS[0], id: `m${i}` }));
    expect(mapEnvironments(local, supplied, 'first-run')).toHaveLength(4);
    expect(localEnvironment({ localT3Detected: false, hostLabel: 'x' })).toMatchObject({ online: false, detail: 'No T3 server found' });
    // Found is not live: T3 may be stopped, and only a pairing says this device answers.
    expect(local).toMatchObject({ online: false, detail: 'build-host' });
    expect(localEnvironment({ localT3Detected: true, hostLabel: 'build-host' }, { name: 'build-host', status: 'online' }).online).toBe(true);
    expect(localEnvironment({ localT3Detected: true, hostLabel: 'build-host' }, { name: 'build-host', status: 'degraded' }).online).toBe(false);
  });

  it('picks routes a machine offers and never leaves this device out', () => {
    const build = SAMPLE_ENVIRONMENTS[0];
    expect(routeFor(emptyMapSelection, build)).toBe('tailscale');
    const lan = chooseRoute(emptyMapSelection, build, 'lan');
    expect(routeFor(lan, build)).toBe('lan');
    expect(chooseRoute(lan, build, 'local')).toBe(lan);
    expect(toggleEnvironment(emptyMapSelection, 'local')).toBe(emptyMapSelection);
    const out = toggleEnvironment(emptyMapSelection, build.id);
    expect(out.excluded).toEqual([build.id]);
    expect(toggleEnvironment(out, build.id).excluded).toEqual([]);
    expect(liveCount([local, build], emptyMapSelection)).toBe(1);
    expect(liveCount([local, build], out)).toBe(0);
  });

  it('draws one line per machine from the hub', () => {
    expect(mapLines(1).paths).toHaveLength(1);
    const three = mapLines(3);
    expect(three.paths).toHaveLength(3);
    expect(three.height).toBe(3 * 47 - 7);
  });
});

describe('connectors', () => {
  it('toggles intents without touching the others', () => {
    let intents = { ...NO_CONNECTORS };
    intents = { ...intents, ...toggleOAuth(intents, 'github') };
    intents = { ...intents, ...toggleReuse(intents, 'tracker') };
    expect(intents).toEqual({ reuseT3: ['tracker'], oauth: ['github'], mcpFileImportRequested: false });
    expect(chosenCount({ ...intents, mcpFileImportRequested: true })).toBe(3);
    expect(toggleOAuth(intents, 'github')).toEqual({ oauth: [] });
  });

  it('offers GitHub, Linear, Gmail and Slack with read-only or draft-only scopes', () => {
    expect(OAUTH_CONNECTORS.map((c) => [c.id, c.scope])).toEqual([
      ['github', 'Read-only'],
      ['linear', 'Read-only'],
      ['gmail', 'Draft-only'],
      ['slack', 'Draft-only'],
    ]);
    expect(monogram('Issue tracker')).toBe('IT');
    expect(monogram('docs')).toBe('Do');
  });
});

describe('pairing helpers', () => {
  it('draws runs of dark modules inside the quiet zone', () => {
    expect(qrPath(['0110', '1000'])).toBe('M5 4h2v1h-2zM4 5h1v1h-1z');
    expect(qrPath(['000'])).toBe('');
  });

  it('formats the countdown and reads time inputs', () => {
    expect(formatCountdown(600_000)).toBe('10:00');
    expect(formatCountdown(61_001)).toBe('1:02');
    expect(formatCountdown(-5)).toBe('0:00');
    expect(clockValue('22:30')).toBe('22:30');
    expect(clockValue('07:05:00')).toBe('07:05');
    expect(clockValue('24:00')).toBeNull();
    expect(clockValue('')).toBeNull();
  });
});

describe('flow state', () => {
  it('moves between steps in range and remembers the furthest', () => {
    let state = initialFlowState(defaultOnboardingPreferences());
    state = flowReducer(state, { type: 'go', step: 3 });
    expect(state).toMatchObject({ step: 3, direction: 1, furthest: 3 });
    state = flowReducer(state, { type: 'go', step: 2 });
    expect(state).toMatchObject({ step: 2, direction: -1, furthest: 3 });
    expect(flowReducer(state, { type: 'go', step: 99 }).step).toBe(5);
    expect(clampStep(0)).toBe(1);
    expect(clampStep(Number.NaN)).toBe(1);
  });

  it('holds still while saving', () => {
    const saving = flowReducer(initialFlowState(defaultOnboardingPreferences(), 5), { type: 'finish-start' });
    expect(flowReducer(saving, { type: 'go', step: 4 })).toBe(saving);
    const failed = flowReducer(saving, { type: 'finish-failed', error: 'nope' });
    expect(failed).toMatchObject({ finishing: false, finishError: 'nope' });
    expect(flowReducer(failed, { type: 'go', step: 4 }).finishError).toBeNull();
  });

  it('resumes a first run where it stopped, and replays from the start', () => {
    const inProgress = stateDto({ status: 'in_progress', currentStep: 4 });
    expect(startStep(inProgress, true)).toBe(4);
    expect(startStep(inProgress, false)).toBe(1);
    expect(startStep(stateDto({ status: 'completed', currentStep: 5 }), true)).toBe(1);
    expect(startStep(null, true)).toBe(1);
  });

  it('tracks the scan', () => {
    let state = initialFlowState(defaultOnboardingPreferences(), 2);
    state = flowReducer(state, { type: 'scan-start' });
    expect(state.scan.status).toBe('loading');
    state = flowReducer(state, { type: 'scan-done', result: scanResult() });
    expect(state.scan).toMatchObject({ status: 'ready', error: null });
    state = flowReducer(state, { type: 'scan-failed', error: 'down' });
    expect(state.scan).toEqual({ status: 'error', result: null, error: 'down' });
  });

  it('sends every choice on finish, with the browser zone filled in', () => {
    const prefs = withTimeZone(defaultOnboardingPreferences(), 'Asia/Karachi');
    expect(prefs.quietHours.timezone).toBe('Asia/Karachi');
    expect(withTimeZone({ ...prefs, quietHours: { ...prefs.quietHours, timezone: 'UTC' } }, 'Asia/Karachi').quietHours.timezone).toBe('UTC');
    expect(withTimeZone(defaultOnboardingPreferences(), null).quietHours.timezone).toBeNull();
    const patch = preferencesPatch(prefs);
    expect(Object.keys(patch).sort()).toEqual(['alerts', 'connectorIntents', 'maintenanceModel', 'quietHours', 'workspaceOverrides']);
    expect(mergePreferences(defaultOnboardingPreferences(), patch)).toEqual(prefs);
  });

  it('maps keys: Enter moves on away from controls and fields, Escape skips', () => {
    const base = { typing: false, onControl: false, modifier: false, handled: false };
    expect(flowKeyIntent({ ...base, key: 'Enter' })).toBe('next');
    expect(flowKeyIntent({ ...base, key: 'Enter', onControl: true })).toBeNull();
    expect(flowKeyIntent({ ...base, key: 'Enter', typing: true })).toBeNull();
    expect(flowKeyIntent({ ...base, key: 'Escape' })).toBe('escape');
    expect(flowKeyIntent({ ...base, key: 'Escape', handled: true })).toBeNull();
    expect(flowKeyIntent({ ...base, key: 'Enter', modifier: true })).toBeNull();
    expect(flowKeyIntent({ ...base, key: 'a' })).toBeNull();
  });

  it('merges draft patches field by field and keeps the step', () => {
    const merged = combinePatches<OnboardingStatePatch>(
      { currentStep: 2, quietHours: { start: '21:00' }, alerts: { urgentFailures: false } },
      { currentStep: 3, quietHours: { end: '07:00' } }
    );
    expect(merged).toEqual({ currentStep: 3, quietHours: { start: '21:00', end: '07:00' }, alerts: { urgentFailures: false } });
  });
});

describe('a draft save refused because another window saved first', () => {
  const prefs = defaultOnboardingPreferences();
  const base = stateDto({ status: 'in_progress', currentStep: 3, version: 4 });
  const current = stateDto({
    status: 'in_progress', currentStep: 3, version: 5,
    preferences: { ...prefs, quietHours: { ...prefs.quietHours, start: '21:00' }, alerts: { ...prefs.alerts, urgentFailures: false } },
  });

  it('names only the choices the other window changed, key by key', () => {
    expect(newerChoices(base, current)).toEqual({ quietHours: { start: '21:00' }, alerts: { urgentFailures: false } });
    expect(newerChoices(base, base)).toEqual({});
    const model = { ...current, preferences: { ...prefs, workspaceOverrides: [{ clusterId: 'a', label: 'Ops' }] } };
    expect(newerChoices(base, model)).toEqual({ workspaceOverrides: [{ clusterId: 'a', label: 'Ops' }] });
    // Without the setup this window read, every saved choice counts as newer.
    expect(newerChoices(undefined, current)).toEqual(preferencesPatch(current.preferences));
  });

  it('takes the other window\'s choices out of the patch and keeps this window\'s own', () => {
    const patch: OnboardingStatePatch = {
      expectedVersion: 4, currentStep: 4, mobileNudgeDismissed: true, workspaceOverrides: [],
      quietHours: { start: '23:00', end: '06:00' }, alerts: { urgentFailures: true },
    };
    expect(rebasePatch(patch, base, current)).toEqual({
      currentStep: 4, mobileNudgeDismissed: true, workspaceOverrides: [], quietHours: { end: '06:00' },
    });
  });

  it('drops the step when the other window moved it, and keeps nothing without the setup this window read', () => {
    const moved = { ...current, currentStep: 5 };
    expect(rebasePatch({ currentStep: 4, alerts: { urgentFailures: true } }, base, moved)).toEqual({});
    expect(rebasePatch({ currentStep: 4, mobileNudgeDismissed: true }, undefined, current)).toEqual({});
  });
});

describe('when onboarding opens', () => {
  it('opens setup only for a fresh install that has not finished it', () => {
    expect(initialMode(stateDto(), false)).toBe('first-run');
    expect(initialMode(stateDto({ installKind: 'existing', shouldAutoStart: false }), false)).toBeNull();
    expect(initialMode(stateDto({ status: 'completed', shouldAutoStart: false }), false)).toBeNull();
    expect(initialMode(null, false)).toBeNull();
    expect(initialMode(stateDto({ shouldAutoStart: false }), true)).toBe('preview');
  });

  it('reads and removes the preview flag', () => {
    expect(previewRequested('?onboarding=1')).toBe(true);
    expect(previewRequested('?view=inbox&onboarding=preview')).toBe(true);
    expect(previewRequested('?onboarding=0')).toBe(false);
    expect(previewRequested('')).toBe(false);
    expect(withoutPreviewParam('http://h/app?onboarding=1&theme=dark#x')).toBe('/app?theme=dark#x');
    expect(withoutPreviewParam('http://h/app?theme=dark')).toBeNull();
  });

  it('refuses a state payload that is not the right shape', () => {
    expect(isOnboardingState(stateDto())).toBe(true);
    expect(isOnboardingState({ ...stateDto(), preferences: null })).toBe(false);
    expect(isOnboardingState({ ...stateDto(), shouldAutoStart: 'yes' })).toBe(false);
    expect(isOnboardingState(null)).toBe(false);
    expect(isOnboardingState([])).toBe(false);
  });
});
