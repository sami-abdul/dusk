import { describe, expect, it } from 'vitest';
import { machineClusterId, resolveClusterOverrides, SCAN_MACHINE_STATES, type ScanMachine, type WorkspaceCluster } from '@dusk/shared';
import { LIST_NOT_READ_AGAIN } from '../../tidying/plans';
import { clockValue } from '../clock-value';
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
  canOpen,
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
  takeNewer,
  tidyingAnswer,
  tidyingOffer,
  TIDYING_STEP,
  withTimeZone,
  type FlowState,
} from '../flow-state';
import {
  cleanClusterLabel,
  clusterSummary,
  idleScan,
  machineHints,
  machineText,
  mergeCluster,
  renameCluster,
  showsMachines,
  splitCluster,
  waitsForThreads,
  type ScanState,
} from '../import-plan';
import { isOnboardingState } from '../onboarding-api';
import {
  applyClusterOverrides,
  combinePatches,
  defaultOnboardingPreferences,
  mergePreferences,
  type MaintenanceModelConfig,
  type OnboardingPreferences,
  type OnboardingStatePatch,
  type WorkspaceClusterOverride,
} from '../onboarding-types';
import { initialMode, previewRequested, withoutPreviewParam } from '../useOnboardingController';
import { candidates, claudePick, codexPick, scanResult, stateDto } from './fixtures';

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

describe('the machines of a scan', () => {
  const machine = (name: string, state: ScanMachine['state'], threads = 0): ScanMachine => ({ id: `env-${name}`, name, thisDevice: false, threads, state });

  it('says how many threads came from a machine, or why there are none', () => {
    expect(SCAN_MACHINE_STATES.map((state) => machineText(machine('Studio', state)))).toEqual([
      'No threads yet', 'Still sending its threads', 'Offline', 'Needs connecting again', 'Turned off',
    ]);
    expect(SCAN_MACHINE_STATES.map((state) => machineText(machine('Studio', state, 12)))).toEqual([
      '12 threads', '12 threads so far', '12 threads, offline now', '12 threads, needs connecting again', '12 threads, turned off now',
    ]);
    expect(machineText(machine('Studio', 'read', 1))).toBe('1 thread');
    // Nobody looks any more, so nothing says that the threads are coming in.
    expect(SCAN_MACHINE_STATES.map((state) => machineText(machine('Studio', state), true))).toEqual([
      'No threads yet', 'Threads not here yet', 'Offline', 'Needs connecting again', 'Turned off',
    ]);
    expect(machineText(machine('Studio', 'sending', 12), true)).toBe('12 threads, not all here yet');
  });

  it('waits only for threads that are on their way, and on the tidying step only for this computer\'s own', () => {
    const scan = (machines: ScanMachine[], more: Partial<ScanState> = {}, connecting?: true): ScanState =>
      ({ status: 'ready', result: scanResult({ machines, ...(connecting ? { connecting } : {}) }), error: null, ...more });
    const laptop = { ...machine('Laptop', 'read', 3), thisDevice: true };
    const sending = [laptop, machine('Studio', 'sending')];
    expect(waitsForThreads(scan(sending))).toBe(true);
    expect(waitsForThreads(scan(sending), true)).toBe(false);
    expect(waitsForThreads(scan([{ ...laptop, state: 'sending' }, machine('Studio', 'read', 2)]), true)).toBe(true);
    // No thread at all is here yet: both screens wait, whichever machine it is.
    expect(waitsForThreads(scan([machine('Studio', 'offline')], {}, true), true)).toBe(true);
    // T3 connects to a machine that is offline again by itself.
    expect(waitsForThreads(scan([laptop, machine('Studio', 'offline')]))).toBe(true);
    for (const state of ['read', 'signed_out', 'off'] as const) expect(waitsForThreads(scan([laptop, machine('Studio', state)])), state).toBe(false);
    expect(waitsForThreads(scan(sending, { waited: true }))).toBe(false);
    for (const status of ['idle', 'loading', 'error'] as const) expect(waitsForThreads(scan(sending, { status })), status).toBe(false);
  });

  it('keeps the threads on the screen when a read of its own fails, and says so when the person asked for it', () => {
    const shown = { ...initialFlowState(defaultOnboardingPreferences(), 3), scan: { status: 'ready', result: scanResult({ machines: [machine('Laptop', 'read', 3), machine('Studio', 'sending')] }), error: null } as ScanState };
    const quiet = flowReducer(shown, { type: 'scan-failed', error: 'down', quiet: true });
    expect(quiet.scan).toEqual(shown.scan);
    // A new object, which is what the next read follows.
    expect(quiet.scan).not.toBe(shown.scan);
    expect(flowReducer(shown, { type: 'scan-failed', error: 'down' }).scan).toMatchObject({ status: 'error', error: 'down', stale: true });
    // The wait for the first thread goes on too. Only its end is an error.
    const none = { ...shown, scan: { ...shown.scan, result: scanResult({ connecting: true }) } };
    expect(flowReducer(none, { type: 'scan-failed', error: 'down', quiet: true }).scan).toEqual(none.scan);
    // Scanning again starts over.
    const waited = flowReducer(shown, { type: 'scan-waited' });
    expect(waited.scan).toEqual({ ...shown.scan, waited: true });
    expect(flowReducer(waited, { type: 'scan-start' }).scan.waited).toBeUndefined();
  });

  it('lists the machines when there is more than one, or when the only one was not read', () => {
    expect(showsMachines([])).toBe(false);
    expect(showsMachines([machine('Laptop', 'read', 3)])).toBe(false);
    expect(showsMachines([machine('Laptop', 'read')])).toBe(false);
    expect(showsMachines([machine('Laptop', 'read', 3), machine('Studio', 'read', 2)])).toBe(true);
    for (const state of ['sending', 'offline', 'signed_out', 'off'] as const) expect(showsMachines([machine('Laptop', state)]), state).toBe(true);
  });

  it('says what brings in the threads of the machines that are away, once for each reason', () => {
    expect(machineHints([machine('Laptop', 'read', 3), machine('Studio', 'sending'), machine('Attic', 'read')])).toEqual([]);
    // Their threads are here already.
    expect(machineHints([machine('Studio', 'offline', 2), machine('Attic', 'signed_out', 1)])).toEqual([]);
    expect(machineHints([machine('Studio', 'off'), machine('Attic', 'signed_out'), machine('Kitchen', 'offline')])).toEqual([
      'The threads of Kitchen come in once it is back online.',
      'Connect Attic again in Settings, Connections, to bring in its threads.',
      'Turn on Studio in Settings, Connections, to bring in its threads.',
    ]);
    expect(machineHints(['Studio', 'Attic', 'Kitchen'].map((name) => machine(name, 'offline')))).toEqual([
      'The threads of Studio, Attic and Kitchen come in once they are back online.',
    ]);
    // A machine that sent a part is named only once nobody waits for the rest.
    expect(machineHints([machine('Studio', 'sending', 2)])).toEqual([]);
    expect(machineHints([machine('Studio', 'sending', 2)], true)).toEqual(['You can go on. The threads of Studio come in by themselves.']);
    expect(machineHints([machine('Laptop', 'read', 3), machine('Studio', 'sending'), machine('Kitchen', 'offline')], true)).toEqual([
      'You can go on. The threads of Studio come in by themselves.',
      'The threads of Kitchen come in once it is back online.',
    ]);
    expect(machineHints(['Studio', 'Attic'].map((name) => machine(name, 'off')))).toEqual([
      'Turn on Studio and Attic in Settings, Connections, to bring in their threads.',
    ]);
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

it('reads a time field only when it holds a full time', () => {
  expect(clockValue('22:30')).toBe('22:30');
  expect(clockValue('07:05:00')).toBe('07:05');
  expect(clockValue('24:00')).toBeNull();
  expect(clockValue('')).toBeNull();
});

describe('flow state', () => {
  it('moves between steps in range and remembers the furthest', () => {
    let state = initialFlowState(defaultOnboardingPreferences());
    state = flowReducer(state, { type: 'go', step: 3 });
    expect(state).toMatchObject({ step: 3, direction: 1, furthest: 3 });
    state = flowReducer(state, { type: 'go', step: 2 });
    expect(state).toMatchObject({ step: 2, direction: -1, furthest: 3 });
    expect(flowReducer(state, { type: 'go', step: 99 }).step).toBe(6);
    expect(clampStep(0)).toBe(1);
    expect(clampStep(Number.NaN)).toBe(1);
  });

  it('holds still while saving', () => {
    const saving = flowReducer(initialFlowState(defaultOnboardingPreferences(), 6), { type: 'finish-start' });
    expect(flowReducer(saving, { type: 'go', step: 5 })).toBe(saving);
    const failed = flowReducer(saving, { type: 'finish-failed', error: 'nope' });
    expect(failed).toMatchObject({ finishing: false, finishError: 'nope' });
    expect(flowReducer(failed, { type: 'go', step: 5 }).finishError).toBeNull();
  });

  it('resumes a first run where it stopped, and replays from the start', () => {
    const inProgress = stateDto({ status: 'in_progress', currentStep: 4 });
    expect(startStep(inProgress, true)).toBe(4);
    expect(startStep(inProgress, false)).toBe(1);
    expect(startStep(stateDto({ status: 'completed', currentStep: 6 }), true)).toBe(1);
    expect(startStep(null, true)).toBe(1);
  });

  it('tracks the scan', () => {
    let state = initialFlowState(defaultOnboardingPreferences(), 2);
    state = flowReducer(state, { type: 'scan-start' });
    expect(state.scan.status).toBe('loading');
    state = flowReducer(state, { type: 'scan-done', result: scanResult() });
    expect(state.scan).toMatchObject({ status: 'ready', error: null });
    // Only the threads never came: what was read stands.
    expect(flowReducer(state, { type: 'scan-failed', error: 'late', threadsOnly: true }).scan)
      .toEqual({ status: 'error', result: scanResult(), error: 'late', waited: true });
    // A read that failed leaves what the one before it found, marked as that, until the next one.
    state = flowReducer(state, { type: 'scan-failed', error: 'down' });
    expect(state.scan).toEqual({ status: 'error', result: scanResult(), error: 'down', stale: true });
    expect(flowReducer(state, { type: 'scan-start' }).scan.stale).toBeUndefined();
    expect(flowReducer(state, { type: 'scan-done', result: scanResult() }).scan.stale).toBeUndefined();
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

/** Choices that agree to a plan, as pressing the tidying step's button records them. */
const agreeing = (plan: MaintenanceModelConfig, profile = 'env-A'): OnboardingPreferences =>
  ({ ...defaultOnboardingPreferences(), maintenanceModel: plan, maintenanceConsent: { plan, profile } });
const ready = (patch: Parameters<typeof scanResult>[0] = {}): ScanState => ({ status: 'ready', result: scanResult(patch), error: null });
const noPlans = (notes: string[] = []) => ready({ maintenance: { candidates: [], inUse: null, profile: 'env-A', notes } });
const failed: ScanState = { status: 'error', result: null, error: 'down' };

describe('the tidying step', () => {
  it('sits right after the import', () => {
    expect(TIDYING_STEP).toBe(4);
  });

  it('offers the plans, says there are none, or says they could not be read', () => {
    expect(tidyingOffer(idleScan)).toEqual({ kind: 'reading' });
    expect(tidyingOffer({ ...idleScan, status: 'loading' })).toEqual({ kind: 'reading' });
    // A new read hides the old list, so nobody picks from a list about to change.
    expect(tidyingOffer({ status: 'loading', result: scanResult(), error: null })).toEqual({ kind: 'reading' });
    expect(tidyingOffer(ready())).toEqual({ kind: 'plans', plans: scanResult().maintenance });
    expect(tidyingOffer(noPlans())).toEqual({ kind: 'none' });
    expect(tidyingOffer(noPlans(['T3 did not send its list of plans.']))).toEqual({ kind: 'unread', why: 'T3 did not send its list of plans.' });
    expect(tidyingOffer(failed)).toEqual({ kind: 'unread', why: null });
    // Setup gave up waiting for a machine's threads. The plans it read stand.
    expect(tidyingOffer({ status: 'error', result: scanResult(), error: 'late' })).toMatchObject({ kind: 'plans', plans: { notes: [] } });
  });

  it('keeps the plans read before when a later read fails, says so, and never says then that there are none', () => {
    const after = (scan: ScanState): ScanState => ({ ...scan, status: 'error', error: 'down', stale: true });
    const { maintenance } = scanResult();
    expect(tidyingOffer(after(ready()))).toEqual({ kind: 'plans', plans: { ...maintenance, notes: [LIST_NOT_READ_AGAIN] } });
    // One reason to doubt the list is enough.
    expect(tidyingOffer(after(ready({ maintenance: { ...maintenance, notes: ['T3 did not answer, so this list may be out of date.'] } }))))
      .toMatchObject({ plans: { notes: [LIST_NOT_READ_AGAIN] } });
    expect(tidyingOffer(after(noPlans()))).toEqual({ kind: 'unread', why: null });
    // The card picked before is agreed to as before, and a plan the older list lacks stays agreed to.
    const prefs = defaultOnboardingPreferences();
    expect(tidyingAnswer({ scan: after(ready()), pick: codexPick, prefs })).toMatchObject({ kind: 'agree', consent: { plan: codexPick } });
    const lacking = after(ready({ maintenance: { ...maintenance, candidates: maintenance.candidates.slice(1) } }));
    expect(tidyingAnswer({ scan: lacking, pick: codexPick, prefs: agreeing(codexPick) })).toEqual({ kind: 'keep', key: 'keep' });
  });

  it('has no answer until a plan on the list is picked, and then agrees to exactly that one', () => {
    const prefs = defaultOnboardingPreferences();
    expect(tidyingAnswer({ scan: ready(), pick: null, prefs })).toBeNull();
    expect(tidyingAnswer({ scan: ready(), pick: { ...codexPick, model: 'retired-model' }, prefs })).toBeNull();
    expect(tidyingAnswer({ scan: idleScan, pick: codexPick, prefs })).toBeNull();
    expect(tidyingAnswer({ scan: ready(), pick: codexPick, prefs })).toEqual({
      kind: 'agree', key: JSON.stringify({ plan: codexPick, profile: 'env-A' }), plan: candidates[0], consent: { plan: codexPick, profile: 'env-A' },
    });
  });

  it('goes on without a plan only while none is listed, and keeps an agreed plan when the list cannot be read', () => {
    const prefs = defaultOnboardingPreferences();
    expect(tidyingAnswer({ scan: noPlans(), pick: null, prefs })).toEqual({ kind: 'later', key: 'later' });
    expect(tidyingAnswer({ scan: failed, pick: null, prefs })).toEqual({ kind: 'later', key: 'later' });
    expect(tidyingAnswer({ scan: failed, pick: codexPick, prefs: agreeing(codexPick) })).toEqual({ kind: 'keep', key: 'keep' });
    // T3 answered, and the plan is not there any more.
    expect(tidyingAnswer({ scan: noPlans(), pick: codexPick, prefs: agreeing(codexPick) })).toEqual({ kind: 'later', key: 'later' });
  });

  it('keeps an agreed plan that a list T3 did not just send does not have, unless another card is picked', () => {
    const listed = (notes: string[]) => ready({ maintenance: { candidates: [candidates[1]], inUse: null, profile: 'env-A', notes } });
    const older = listed(['T3 did not answer, so this list may be out of date.']);
    const prefs = agreeing(codexPick);
    const keep = { kind: 'keep', key: 'keep' };
    expect(tidyingAnswer({ scan: older, pick: codexPick, prefs })).toEqual(keep);
    // A replay picks no card, and the plan in use still stands.
    expect(tidyingAnswer({ scan: older, pick: null, prefs })).toEqual(keep);
    const past = { ...initialFlowState(prefs, 4, true), furthest: 6, scan: older };
    expect(canOpen(past, 5)).toBe(true);
    // The card that is there answers for itself, once picked.
    expect(tidyingAnswer({ scan: older, pick: claudePick, prefs })).toMatchObject({ kind: 'agree', consent: { plan: claudePick } });
    expect(tidyingAnswer({ scan: older, pick: null, prefs: agreeing(claudePick) })).toBeNull();
    // T3's own list does speak against it, and so does having agreed to nothing.
    expect(tidyingAnswer({ scan: listed([]), pick: codexPick, prefs })).toBeNull();
    expect(tidyingAnswer({ scan: older, pick: null, prefs: defaultOnboardingPreferences() })).toBeNull();
  });

  it('shows a plan as picked on opening only in a setup picked up in the middle that agreed to it', () => {
    const agreed = agreeing(codexPick);
    expect(initialFlowState(agreed, 4, true)).toMatchObject({ pick: codexPick, later: false });
    // A new run and a replay start with nothing picked, whatever was agreed before.
    expect(initialFlowState(agreed)).toMatchObject({ pick: null, later: false });
    // A plan saved without the person's agreement is not theirs.
    expect(initialFlowState({ ...agreed, maintenanceConsent: null }, 4, true).pick).toBeNull();
    // Past the step without a plan: it went on because there was none.
    expect(initialFlowState(defaultOnboardingPreferences(), 5, true).later).toBe(true);
    expect(initialFlowState(defaultOnboardingPreferences(), 4, true).later).toBe(false);
  });

  it('keeps the dashes from leading past it until its button was pressed for what it shows', () => {
    const at = (patch: Partial<FlowState>): FlowState =>
      ({ ...initialFlowState(defaultOnboardingPreferences(), 4), furthest: 6, scan: ready(), ...patch });
    expect(canOpen(at({}), 3)).toBe(true);
    expect(canOpen(at({}), 5)).toBe(false);
    expect(canOpen(at({ pick: codexPick }), 5)).toBe(false);
    const agreed = { prefs: agreeing(codexPick), pick: codexPick };
    expect(canOpen(at(agreed), 5)).toBe(true);
    expect(canOpen(at({ ...agreed, furthest: 4 }), 5)).toBe(false);
    // Another card picked since, or the plan listed under another T3 profile now.
    expect(canOpen(at({ ...agreed, pick: claudePick }), 5)).toBe(false);
    expect(canOpen(at({ ...agreed, prefs: agreeing(codexPick, 'env-B') }), 5)).toBe(false);
    // Another window's plan stands until this window's button is pressed.
    expect(canOpen(at({ ...agreed, elsewhere: { plan: 'codex-main' } }), 5)).toBe(false);
    // From before the step too, while the list is read again.
    expect(canOpen(at({ ...agreed, step: 2, scan: { ...idleScan, status: 'loading' } }), 6)).toBe(true);
    // With no plan to pick, only after going on without one.
    expect(canOpen(at({ scan: noPlans() }), 5)).toBe(false);
    expect(canOpen(at({ scan: noPlans(), later: true }), 5)).toBe(true);
    // Past the step, every screen reached is open.
    expect(canOpen(at({ step: 5 }), 6)).toBe(true);
  });
});

describe('a plan another window agreed to', () => {
  const at = (step: number, patch: Partial<FlowState> = {}): FlowState => ({ ...initialFlowState(defaultOnboardingPreferences(), step), scan: ready(), ...patch });
  const theirs = { maintenanceModel: claudePick, maintenanceConsent: { plan: claudePick, profile: 'env-A' } };

  it('shows as picked where this window has agreed to none, and leaves the person on their screen', () => {
    expect(takeNewer(at(3), theirs)).toMatchObject({ step: 3, pick: claudePick, elsewhere: { plan: 'claude-side' }, prefs: theirs });
    // This window went on without a plan. Theirs counts now, so it need not go back.
    expect(takeNewer(at(5, { later: true }), theirs)).toMatchObject({ step: 5, pick: claudePick, prefs: theirs });
  });

  it('leaves a card this window has picked and not agreed to yet', () => {
    expect(takeNewer(at(4, { pick: codexPick }), theirs)).toMatchObject({ step: 4, pick: codexPick, elsewhere: { plan: 'claude-side' } });
  });

  it('takes a window that agreed to a different plan back to the step, so the person sees which one counts', () => {
    const ours = { prefs: agreeing(codexPick), pick: codexPick };
    expect(takeNewer(at(6, ours), theirs)).toMatchObject({ step: 4, direction: -1, pick: claudePick, elsewhere: { plan: 'claude-side' }, prefs: theirs });
    // The same plan on both sides changes nothing.
    const same = takeNewer(at(6, ours), { maintenanceModel: codexPick, maintenanceConsent: { plan: codexPick, profile: 'env-A' } });
    expect(same).toMatchObject({ step: 6, pick: codexPick, elsewhere: null });
  });

  it('or its going on without one, takes a window that agreed to a plan back too, with its own card still picked', () => {
    const none = { maintenanceModel: null, maintenanceConsent: null };
    const back = takeNewer(at(6, { prefs: agreeing(codexPick), pick: codexPick }), none);
    expect(back).toMatchObject({ step: 4, direction: -1, pick: codexPick, elsewhere: { plan: null }, prefs: none });
    // One press of the button records it again, and until then no later screen opens.
    expect(tidyingAnswer(back)).toMatchObject({ kind: 'agree', consent: { plan: codexPick } });
    expect(canOpen({ ...back, furthest: 6 }, 5)).toBe(false);
    // Neither window has a plan: there is nothing to go back for.
    expect(takeNewer(at(6, { later: true }), none)).toMatchObject({ step: 6, elsewhere: null });
  });

  it('is forgotten once this window answers', () => {
    const back = takeNewer(at(6, { prefs: agreeing(codexPick), pick: codexPick }), theirs);
    expect(flowReducer(back, { type: 'tidying-settled', later: false }).elsewhere).toBeNull();
  });

  it('brings in the other choices without touching the pick', () => {
    expect(takeNewer(at(4, { pick: codexPick }), { alerts: { urgentFailures: false } }))
      .toMatchObject({ step: 4, pick: codexPick, elsewhere: null, prefs: { alerts: { urgentFailures: false } } });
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

  it('treats the plan and the agreement to it as one choice', () => {
    const agreed = { ...current, preferences: { ...prefs, maintenanceModel: codexPick, maintenanceConsent: { plan: codexPick, profile: 'env-A' } } };
    // The other window agreed to the plan this window had saved without agreement: both come along.
    const read = { ...base, preferences: { ...prefs, maintenanceModel: codexPick } };
    expect(newerChoices(read, agreed)).toEqual({ maintenanceModel: codexPick, maintenanceConsent: { plan: codexPick, profile: 'env-A' } });
    // Theirs is newer, so neither half of this window's own answer is sent on top of it.
    const mine = { maintenanceModel: claudePick, maintenanceConsent: { plan: claudePick, profile: 'env-A' }, currentStep: 5 };
    expect(rebasePatch(mine, read, agreed)).toEqual({ currentStep: 5 });
    // Nothing changed there: this window's answer goes out whole.
    expect(rebasePatch(mine, read, { ...read, version: 5 })).toEqual(mine);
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

  it('leaves setup to the computer when a phone got in with a code meanwhile', () => {
    expect(initialMode(stateDto(), false, true)).toBeNull();
    expect(initialMode(stateDto(), true, true)).toBe('preview');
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

  it('with no answer to give, Enter passes and nothing happens', () => {
    expect(enterOnPlan(null, null, 0)).toEqual({ pass: true, seen: null });
  });
});
