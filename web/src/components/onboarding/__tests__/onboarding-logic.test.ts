import { describe, expect, it } from 'vitest';
import { machineClusterId, resolveClusterOverrides, type WorkspaceCluster } from '@dusk/shared';
import {
  chooseRoute,
  emptyMapSelection,
  liveCount,
  localEnvironment,
  mapEnvironments,
  routeFor,
  SAMPLE_ENVIRONMENTS,
  toggleEnvironment,
} from '../environments';
import {
  clampStep,
  enterOnPlan,
  flowKeyIntent,
  flowReducer,
  initialFlowState,
  newerChoices,
  preferencesPatch,
  rebasePatch,
  PLAN_SEEN_MS,
  startStep,
  withTimeZone,
} from '../flow-state';
import {
  candidateChoice,
  cleanClusterLabel,
  clusterSummary,
  mergeCluster,
  quotaBadge,
  rankCandidates,
  renameCluster,
  sameChoice,
  splitCluster,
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

  it('says what the workspaces tile counts rather than squeezing in one name', () => {
    expect(clusterSummary(clusters)).toBe('Rename or merge below');
    expect(clusterSummary(clusters.slice(0, 1))).toBe('Rename it below');
    expect(clusterSummary([])).toBe('None yet');
  });
});

describe('machine workspace choices saved before the upgrade', () => {
  const row = (id: string): WorkspaceCluster => ({ id, label: id, suggestedLabel: id, threadCount: 1, buriedAskCount: 0, projectCount: 0, mergedFrom: [] });
  const lab = machineClusterId('ws:lab');
  const build = machineClusterId('ws:build');
  const rows = [row(lab), row(build)];
  // Saved at f656823 by a scan without the history reader, under the machines' plain IDs.
  const saved = [{ clusterId: 'ws:build', mergeInto: 'ws:lab' }, { clusterId: 'ws:lab', label: 'Old' }];

  it('splits a merge and restores a suggested name, read through the same translation as the list', () => {
    const read = resolveClusterOverrides(rows, saved);
    expect(applyClusterOverrides(rows, read)).toHaveLength(1);
    const split = splitCluster(read, lab);
    expect(applyClusterOverrides(rows, split)).toHaveLength(2);
    const restored = renameCluster(split, { id: lab, suggestedLabel: lab }, lab);
    expect(restored).toEqual([]);
    expect(applyClusterOverrides(rows, restored).map((c) => c.label)).toEqual([lab, build].sort());
  });
});

describe('maintenance model choice', () => {
  it('builds a choice from a candidate and compares choices', () => {
    const choice = candidateChoice(candidates[0]);
    expect(choice).toEqual({ providerInstanceId: 'codex-main', model: 'model-mini', effort: 'low' });
    expect(sameChoice(choice, { ...choice })).toBe(true);
    expect(sameChoice(choice, withEffort(choice, 'medium'))).toBe(false);
    expect(sameChoice(null, null)).toBe(true);
    expect(sameChoice(choice, null)).toBe(false);
    expect(withModel(choice, 'model-large')).toMatchObject({ model: 'model-large' });
  });

  it('labels the room left, or says plainly why there is no number', () => {
    expect(quotaBadge(candidates[0])).toEqual({ tone: 'ok', text: '82% left' });
    expect(quotaBadge(candidates[1])).toEqual({ tone: 'high', text: '12% left' });
    const out = { ...candidates[1], quota: { ...candidates[1].quota, headroomPct: 0, exhausted: true, healthy: false } };
    expect(quotaBadge(out)).toEqual({ tone: 'urgent', text: 'Out of room' });
    const access = { ...candidates[0], quota: { ...candidates[0].quota, headroomPct: null, source: null, note: 'T3 needs usage access' } };
    expect(quotaBadge(access)).toEqual({ tone: undefined, text: 'T3 needs usage access' });
    const signedOut = { ...candidates[0], quota: { ...candidates[0].quota, headroomPct: null, healthy: false, note: 'Signed out in T3' } };
    expect(quotaBadge(signedOut)).toEqual({ tone: 'urgent', text: 'Signed out in T3' });
    // Never "Quota unknown", and never out of room without a number.
    const blind = { ...candidates[0], quota: { ...candidates[0].quota, headroomPct: null, source: null, note: null } };
    expect(quotaBadge(blind).text).toBe('Room not shown');
  });

  it('lists the smart default first and keeps the server order after it', () => {
    const make = (id: string) => ({ ...candidates[0], providerInstanceId: id });
    const list = [make('top'), make('mid'), make('pick'), make('low')];
    const ids = (xs: { providerInstanceId: string }[]) => xs.map((c) => c.providerInstanceId);
    expect(ids(rankCandidates(list, { providerInstanceId: 'pick', model: 'model-mini', effort: null }))).toEqual(['pick', 'top', 'mid', 'low']);
    expect(ids(rankCandidates(list, null))).toEqual(['top', 'mid', 'pick', 'low']);
    expect(ids(list)).toEqual(['top', 'mid', 'pick', 'low']);
  });

});

describe('environments map', () => {
  const local = localEnvironment({ localT3Detected: true, hostLabel: 'build-host' });

  it('always starts with this device and adds samples only to a replay', () => {
    expect(mapEnvironments(local, undefined, 'first-run').map((e) => e.id)).toEqual(['local']);
    expect(mapEnvironments(local, undefined, 'preview').map((e) => e.id)).toEqual(['local', ...SAMPLE_ENVIRONMENTS.map((e) => e.id)]);
    const supplied = Array.from({ length: 6 }, (_, i) => ({ ...SAMPLE_ENVIRONMENTS[0], id: `m${i}` }));
    expect(mapEnvironments(local, supplied, 'first-run')).toHaveLength(7);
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
    expect(Object.keys(patch).sort()).toEqual(['alerts', 'maintenanceConsent', 'maintenanceModel', 'quietHours', 'workspaceOverrides']);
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

  it('never lets this window\'s consent attach to a plan another window picked', () => {
    const first = { providerInstanceId: 'first', model: 'm', effort: null };
    const second = { providerInstanceId: 'second', model: 'm', effort: null };
    const read = { ...base, preferences: { ...base.preferences, maintenanceModel: first }, currentStep: 3 };
    const now = { ...read, preferences: { ...read.preferences, maintenanceModel: second } };
    const retry = rebasePatch({ maintenanceConsent: { plan: first, profile: 'A' }, currentStep: 4 }, read, now);
    expect(mergePreferences(now.preferences, retry)).toMatchObject({ maintenanceModel: second, maintenanceConsent: null });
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

describe('Enter on a plan that may not have been seen yet', () => {
  const a = JSON.stringify({ plan: { providerInstanceId: 'a', model: 'm', effort: null }, profile: 'P' });
  const b = JSON.stringify({ plan: { providerInstanceId: 'b', model: 'm', effort: null }, profile: 'P' });

  it('refuses with no record, at 0, 20 and 60 ms after the plan rendered, and starts the clock', () => {
    for (const at of [0, 20, 60]) {
      const first = enterOnPlan(null, a, 1000 + at);
      expect(first).toEqual({ pass: false, seen: { key: a, since: 1000 + at } });
      // The record the render made is only 0 to 60 ms old: still refused.
      expect(enterOnPlan({ key: a, since: 1000 }, a, 1000 + at).pass).toBe(false);
    }
  });

  it('passes once this exact plan has been on screen for the full wait', () => {
    expect(enterOnPlan({ key: a, since: 1000 }, a, 1000 + PLAN_SEEN_MS - 1).pass).toBe(false);
    expect(enterOnPlan({ key: a, since: 1000 }, a, 1000 + PLAN_SEEN_MS).pass).toBe(true);
  });

  it('a record for another plan counts for nothing, and restarts the clock for this one', () => {
    expect(enterOnPlan({ key: a, since: 0 }, b, 5000)).toEqual({ pass: false, seen: { key: b, since: 5000 } });
  });

  it('with no plan on offer, Enter passes as before', () => {
    expect(enterOnPlan(null, null, 0)).toEqual({ pass: true, seen: null });
  });
});
