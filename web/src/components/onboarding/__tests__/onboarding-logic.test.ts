import { describe, expect, it } from 'vitest';
import type { ScanMachine } from '@dusk/shared';
import { LIST_NOT_READ_AGAIN } from '../../tidying/plans';
import { clockValue } from '../clock-value';
import {
  canOpen,
  clampStep,
  enterOnPlan,
  flowKeyIntent,
  flowReducer,
  initialFlowState,
  newerChoices,
  isSetUp,
  preferencesPatch,
  rebasePatch,
  PLAN_SEEN_MS,
  savedPlace,
  screenBeside,
  screensOf,
  startStep,
  takeNewer,
  tidyingAnswer,
  tidyingOffer,
  TIDYING_STEP,
  TOOLS_STEP,
  WORK_STEP,
  withTimeZone,
  withoutPlanAnswer,
  type FlowState,
} from '../flow-state';
import { isOnboardingState } from '../onboarding-api';
import {
  combinePatches,
  defaultOnboardingPreferences,
  mergePreferences,
  type MaintenanceModelConfig,
  type OnboardingPreferences,
  type OnboardingStatePatch,
} from '../onboarding-types';
import { idleScan, waitsForPlans, type ScanState } from '../plan-scan';
import { initialMode, previewRequested, withoutPreviewParam } from '../useOnboardingController';
import { candidates, claudePick, codexPick, scanResult, stateDto } from './fixtures';

describe('the read of T3 that the plans come from', () => {
  const machine = (state: ScanMachine['state'], thisDevice = false): ScanMachine =>
    ({ id: `env-${state}`, name: thisDevice ? 'Laptop' : 'Studio', thisDevice, threads: 0, state });

  it('is made again only while this computer\'s own T3 may still name its plans', () => {
    const scan = (machines: ScanMachine[], more: Partial<ScanState> = {}): ScanState => ({ status: 'ready', result: scanResult({ machines }), ...more });
    // T3 tries again and again to reach a computer that is offline, so that one may answer too.
    for (const state of ['sending', 'offline'] as const) expect(waitsForPlans(scan([machine(state, true)])), state).toBe(true);
    for (const state of ['read', 'signed_out', 'off'] as const) expect(waitsForPlans(scan([machine(state, true)])), state).toBe(false);
    // The plans are this computer's, so no other machine is waited for.
    expect(waitsForPlans(scan([machine('read', true), machine('sending')]))).toBe(false);
    expect(waitsForPlans(scan([machine('sending', true)], { waited: true }))).toBe(false);
    for (const status of ['idle', 'loading', 'error'] as const) expect(waitsForPlans(scan([machine('sending', true)], { status })), status).toBe(false);
    expect(waitsForPlans(idleScan)).toBe(false);
  });

  it('leaves the plans on the screen when a read of its own fails, and says so when the person asked for it', () => {
    const shown = { ...initialFlowState(defaultOnboardingPreferences(), TIDYING_STEP), scan: { status: 'ready', result: scanResult({ machines: [machine('sending', true)] }) } as ScanState };
    const quiet = flowReducer(shown, { type: 'scan-failed', quiet: true });
    expect(quiet.scan).toEqual(shown.scan);
    // A new object, which is what the next read follows.
    expect(quiet.scan).not.toBe(shown.scan);
    expect(flowReducer(shown, { type: 'scan-failed' }).scan).toEqual({ status: 'error', result: shown.scan.result, stale: true });
    // The end of the wait stays until the next read, whoever makes it.
    const waited = flowReducer(shown, { type: 'scan-waited' });
    expect(waited.scan).toEqual({ ...shown.scan, waited: true });
    expect(flowReducer(waited, { type: 'scan-start' }).scan.waited).toBeUndefined();
    expect(flowReducer(waited, { type: 'scan-failed', quiet: true }).scan.waited).toBeUndefined();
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

  it('resumes a first run where it stopped, also when an earlier order saved it, and replays from the start', () => {
    const left = (currentStep: number) => stateDto({ status: 'in_progress', currentStep });
    // 3 was the list of threads, in front of the plan. Every other number is still the screen it was.
    const places = [1, 2, 3, 4, 5, 6, 7].map((saved) => startStep(left(saved), true));
    expect(places).toEqual([1, 2, TIDYING_STEP, TIDYING_STEP, TOOLS_STEP, 6, WORK_STEP]);
    // What this window saves for a screen brings it back to that screen.
    for (const place of [1, 2, 3, 4, 5, 6]) expect(startStep(left(savedPlace(place)), true)).toBe(place);
    expect(startStep(left(4), false)).toBe(1);
    expect(startStep(stateDto({ status: 'completed', currentStep: 6 }), true)).toBe(1);
    expect(startStep(null, true)).toBe(1);
  });

  it('tracks the scan', () => {
    let state = initialFlowState(defaultOnboardingPreferences(), 2);
    state = flowReducer(state, { type: 'scan-start' });
    expect(state.scan.status).toBe('loading');
    state = flowReducer(state, { type: 'scan-done', result: scanResult() });
    expect(state.scan).toEqual({ status: 'ready', result: scanResult() });
    // A read that failed leaves what the one before it found, marked as that, until the next one.
    state = flowReducer(state, { type: 'scan-failed' });
    expect(state.scan).toEqual({ status: 'error', result: scanResult(), stale: true });
    expect(flowReducer(state, { type: 'scan-start' }).scan.stale).toBeUndefined();
    expect(flowReducer(state, { type: 'scan-done', result: scanResult() }).scan.stale).toBeUndefined();
  });

  it('sends every choice on finish, with the browser zone filled in', () => {
    const prefs = withTimeZone(defaultOnboardingPreferences(), 'Asia/Karachi');
    expect(prefs.quietHours.timezone).toBe('Asia/Karachi');
    expect(withTimeZone({ ...prefs, quietHours: { ...prefs.quietHours, timezone: 'UTC' } }, 'Asia/Karachi').quietHours.timezone).toBe('UTC');
    expect(withTimeZone(defaultOnboardingPreferences(), null).quietHours.timezone).toBeNull();
    const patch = preferencesPatch(prefs);
    expect(Object.keys(patch).sort()).toEqual(['alerts', 'maintenanceConsent', 'maintenanceModel', 'quietHours']);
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
  ({ ...defaultOnboardingPreferences(), maintenanceModel: plan, maintenanceConsent: { plan, profile, sorting: true, discovery: true } });
const ready = (patch: Parameters<typeof scanResult>[0] = {}): ScanState => ({ status: 'ready', result: scanResult(patch) });
const noPlans = (notes: string[] = []) => ready({ maintenance: { candidates: [], inUse: null, profile: 'env-A', notes } });
const failed: ScanState = { status: 'error', result: null, stale: true };

describe('the tidying step', () => {
  it('sits right after T3, in front of the tools and the work', () => {
    expect([TIDYING_STEP, TOOLS_STEP, WORK_STEP]).toEqual([3, 4, 5]);
  });

  it('offers the plans, says there are none, or says they could not be read', () => {
    expect(tidyingOffer(idleScan)).toEqual({ kind: 'reading' });
    expect(tidyingOffer({ ...idleScan, status: 'loading' })).toEqual({ kind: 'reading' });
    // A new read hides the old list, so nobody picks from a list about to change.
    expect(tidyingOffer({ status: 'loading', result: scanResult() })).toEqual({ kind: 'reading' });
    expect(tidyingOffer(ready())).toEqual({ kind: 'plans', plans: scanResult().maintenance });
    expect(tidyingOffer(noPlans())).toEqual({ kind: 'none', leftOut: [] });
    expect(tidyingOffer(noPlans(['T3 did not send its list of plans.']))).toEqual({ kind: 'unread', why: 'T3 did not send its list of plans.', leftOut: [] });
    expect(tidyingOffer(failed)).toEqual({ kind: 'unread', why: null, leftOut: [] });
    // T3 went away again while the step was open. That is no list that could not be read.
    const gone = ready({ maintenance: { candidates: [], inUse: null, profile: 'local', notes: [], noT3: true } });
    expect(tidyingOffer(gone)).toEqual({ kind: 'no_t3', leftOut: [] });
    expect(tidyingAnswer({ scan: gone, pick: null, prefs: defaultOnboardingPreferences() })).toEqual({ kind: 'later', key: 'later' });
  });

  it('keeps the plans read before when a later read fails, says so, and never says then that there are none', () => {
    const after = (scan: ScanState): ScanState => ({ ...scan, status: 'error', stale: true });
    const { maintenance } = scanResult();
    expect(tidyingOffer(after(ready()))).toEqual({ kind: 'plans', plans: { ...maintenance, notes: [LIST_NOT_READ_AGAIN] } });
    // One reason to doubt the list is enough.
    expect(tidyingOffer(after(ready({ maintenance: { ...maintenance, notes: ['T3 did not answer, so this list may be out of date.'] } }))))
      .toMatchObject({ plans: { notes: [LIST_NOT_READ_AGAIN] } });
    expect(tidyingOffer(after(noPlans()))).toEqual({ kind: 'unread', why: null, leftOut: [] });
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
      kind: 'agree', key: JSON.stringify({ plan: codexPick, profile: 'env-A', sorting: true, discovery: true }), plan: candidates[0],
      consent: { plan: codexPick, profile: 'env-A', sorting: true, discovery: true },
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
    const past = { ...initialFlowState(prefs, TIDYING_STEP, true), furthest: 6, scan: older };
    expect(canOpen(past, TOOLS_STEP)).toBe(true);
    // The card that is there answers for itself, once picked.
    expect(tidyingAnswer({ scan: older, pick: claudePick, prefs })).toMatchObject({ kind: 'agree', consent: { plan: claudePick } });
    expect(tidyingAnswer({ scan: older, pick: null, prefs: agreeing(claudePick) })).toBeNull();
    // T3's own list does speak against it, and so does having agreed to nothing.
    expect(tidyingAnswer({ scan: listed([]), pick: codexPick, prefs })).toBeNull();
    expect(tidyingAnswer({ scan: older, pick: null, prefs: defaultOnboardingPreferences() })).toBeNull();
  });

  it('shows a plan as picked on opening only in a setup picked up in the middle that agreed to it', () => {
    const agreed = agreeing(codexPick);
    expect(initialFlowState(agreed, TIDYING_STEP, true)).toMatchObject({ pick: codexPick, later: false });
    // A new run and a replay start with nothing picked, whatever was agreed before.
    expect(initialFlowState(agreed)).toMatchObject({ pick: null, later: false });
    // A plan saved without the person's agreement is not theirs.
    expect(initialFlowState({ ...agreed, maintenanceConsent: null }, TIDYING_STEP, true).pick).toBeNull();
    // Past the step without a plan: it went on because there was none.
    expect(initialFlowState(defaultOnboardingPreferences(), TOOLS_STEP, true).later).toBe(true);
    expect(initialFlowState(defaultOnboardingPreferences(), TIDYING_STEP, true).later).toBe(false);
  });

  it('offers the quiet answer only alongside a choice of plans', () => {
    const prefs = defaultOnboardingPreferences();
    for (const pick of [null, codexPick]) {
      expect(withoutPlanAnswer({ elsewhere: null, scan: ready(), pick, prefs })).toMatchObject({ kind: 'later', declinedPlan: true });
      expect(withoutPlanAnswer({ elsewhere: null, scan: idleScan, pick, prefs })).toBeNull();
      expect(withoutPlanAnswer({ elsewhere: null, scan: noPlans(), pick, prefs })).toBeNull();
    }
    const declined = { maintenanceModel: null, maintenanceConsent: null, declinedPlan: true as const };
    expect(combinePatches<OnboardingStatePatch>(declined, { maintenanceModel: codexPick }).declinedPlan).toBeUndefined();
    expect(mergePreferences({ ...prefs, ...declined }, { maintenanceModel: null }).declinedPlan).toBeUndefined();
  });

  it('keeps an explicit no across reloads and checks a conflicting answer from another window', () => {
    const prefs = { ...defaultOnboardingPreferences(), declinedPlan: true as const };
    const resumed = { ...initialFlowState(prefs, TOOLS_STEP, true), scan: ready() };
    const back = flowReducer(resumed, { type: 'go', step: TIDYING_STEP });
    expect(canOpen(back, TOOLS_STEP)).toBe(true);
    expect(canOpen({ ...back, pick: codexPick }, TOOLS_STEP)).toBe(false);
    const conflict = takeNewer(resumed, agreeing(codexPick));
    expect(conflict).toMatchObject({ step: TIDYING_STEP, elsewhere: { plan: 'codex-main' } });
    expect(conflict.prefs.declinedPlan).toBeUndefined();
    const changed = newerChoices(stateDto(), stateDto({ preferences: prefs }));
    expect(changed).toMatchObject({ declinedPlan: true, maintenanceConsent: null, maintenanceModel: null });
    expect(takeNewer(conflict, changed)).toMatchObject({ elsewhere: { plan: null }, prefs });
  });

  it('keeps the dashes from leading past it until its button was pressed for what it shows', () => {
    const at = (patch: Partial<FlowState>): FlowState =>
      ({ ...initialFlowState(defaultOnboardingPreferences(), TIDYING_STEP), furthest: 6, scan: ready(), ...patch });
    expect(canOpen(at({}), 2)).toBe(true);
    expect(canOpen(at({}), TOOLS_STEP)).toBe(false);
    expect(canOpen(at({ pick: codexPick }), TOOLS_STEP)).toBe(false);
    const agreed = { prefs: agreeing(codexPick), pick: codexPick };
    expect(canOpen(at(agreed), TOOLS_STEP)).toBe(true);
    expect(canOpen(at({ ...agreed, furthest: TIDYING_STEP }), TOOLS_STEP)).toBe(false);
    // Another card picked since, or the plan listed under another T3 profile now.
    expect(canOpen(at({ ...agreed, pick: claudePick }), TOOLS_STEP)).toBe(false);
    expect(canOpen(at({ ...agreed, prefs: agreeing(codexPick, 'env-B') }), TOOLS_STEP)).toBe(false);
    // Agreed to in an earlier build, whose sentence did not say what sorting the work sends.
    const before = { ...agreeing(codexPick), maintenanceConsent: { plan: codexPick, profile: 'env-A' } };
    expect(canOpen(at({ ...agreed, prefs: before }), TOOLS_STEP)).toBe(false);
    // Another window's plan stands until this window's button is pressed.
    expect(canOpen(at({ ...agreed, elsewhere: { plan: 'codex-main' } }), TOOLS_STEP)).toBe(false);
    // From before the step too, while the list is read again.
    expect(canOpen(at({ ...agreed, step: 2, scan: { ...idleScan, status: 'loading' } }), 6)).toBe(true);
    // With no plan to pick, only after going on without one.
    expect(canOpen(at({ scan: noPlans() }), TOOLS_STEP)).toBe(false);
    expect(canOpen(at({ scan: noPlans(), later: true }), TOOLS_STEP)).toBe(true);
    // Past the step, every screen reached is open.
    expect(canOpen(at({ step: TOOLS_STEP }), 6)).toBe(true);
  });
});

describe('setup without T3 on this computer', () => {
  const at = (step: number, hasT3 = false): FlowState => initialFlowState(defaultOnboardingPreferences(), step, true, hasT3);

  it('has every screen but the one for the plan, and the ones beside it are neighbours', () => {
    expect(screensOf(at(1))).toEqual([1, 2, 4, 5, 6]);
    expect(screensOf(at(1, true))).toEqual([1, 2, 3, 4, 5, 6]);
    const beside = (from: number, by: 1 | -1, hasT3: boolean) => screenBeside(at(from, hasT3), from, by);
    expect([beside(2, 1, false), beside(TOOLS_STEP, -1, false)]).toEqual([TOOLS_STEP, 2]);
    expect([beside(2, 1, true), beside(TOOLS_STEP, -1, true)]).toEqual([TIDYING_STEP, TIDYING_STEP]);
    // There is nothing before the first and nothing after the last.
    expect([beside(1, -1, false), beside(6, 1, false)]).toEqual([1, 6]);
  });

  it('keeps the screen for the plan while somebody stands on it, and leaves it out after that', () => {
    const open = flowReducer(at(TIDYING_STEP, true), { type: 't3', hasT3: false });
    expect(screensOf(open)).toEqual([1, 2, 3, 4, 5, 6]);
    expect([screenBeside(open, TIDYING_STEP, 1), screenBeside(open, TIDYING_STEP, -1)]).toEqual([TOOLS_STEP, 2]);
    const next = flowReducer(open, { type: 'go', step: TOOLS_STEP });
    expect([screensOf(next), screenBeside(next, TOOLS_STEP, -1)]).toEqual([[1, 2, 4, 5, 6], 2]);
  });

  it('goes by what the server says, and asks for a plan where an earlier one says nothing', () => {
    expect((['ready', 'not_opened', 'not_installed', undefined] as const).map(isSetUp)).toEqual([true, false, false, true]);
    const left = (t3?: 'ready' | 'not_opened' | 'not_installed') =>
      startStep(stateDto({ status: 'in_progress', currentStep: 3, environment: { localT3Detected: false, hostLabel: 'x', ...(t3 && { t3 }) } }), true);
    expect(left('ready')).toBe(TIDYING_STEP);
    expect([left('ready'), left(), left('not_opened'), left('not_installed')]).toEqual([TIDYING_STEP, TIDYING_STEP, 2, 2]);
  });

  it('opens later screens from the ones before the plan without an answer about one', () => {
    const back = { ...at(2), furthest: 6 };
    expect([TOOLS_STEP, WORK_STEP, 6].map((step) => canOpen(back, step))).toEqual([true, true, true]);
    // T3 turned up since, so its plan is asked for first.
    expect(canOpen({ ...back, hasT3: true, scan: ready() }, TOOLS_STEP)).toBe(false);
  });

  it('leaves the person on their screen when another window settled the plan', () => {
    const ours = { ...at(6), prefs: agreeing(codexPick), pick: codexPick };
    const none = { maintenanceModel: null, maintenanceConsent: null };
    expect(takeNewer(ours, none)).toMatchObject({ step: 6, prefs: none });
    expect(takeNewer({ ...ours, hasT3: true }, none)).toMatchObject({ step: TIDYING_STEP, prefs: none });
  });
});

describe('a plan another window agreed to', () => {
  const at = (step: number, patch: Partial<FlowState> = {}): FlowState => ({ ...initialFlowState(defaultOnboardingPreferences(), step), scan: ready(), ...patch });
  const theirs = { maintenanceModel: claudePick, maintenanceConsent: { plan: claudePick, profile: 'env-A' } };

  it('shows as picked where this window has agreed to none, and leaves the person on their screen', () => {
    expect(takeNewer(at(2), theirs)).toMatchObject({ step: 2, pick: claudePick, elsewhere: { plan: 'claude-side' }, prefs: theirs });
    // This window went on without a plan. Theirs counts now, so it need not go back.
    expect(takeNewer(at(TOOLS_STEP, { later: true }), theirs)).toMatchObject({ step: TOOLS_STEP, pick: claudePick, prefs: theirs });
  });

  it('leaves a card this window has picked and not agreed to yet', () => {
    expect(takeNewer(at(TIDYING_STEP, { pick: codexPick }), theirs)).toMatchObject({ step: TIDYING_STEP, pick: codexPick, elsewhere: { plan: 'claude-side' } });
  });

  it('takes a window that agreed to a different plan back to the step, so the person sees which one counts', () => {
    const ours = { prefs: agreeing(codexPick), pick: codexPick };
    expect(takeNewer(at(6, ours), theirs)).toMatchObject({ step: TIDYING_STEP, direction: -1, pick: claudePick, elsewhere: { plan: 'claude-side' }, prefs: theirs });
    // The same plan on both sides changes nothing.
    const same = takeNewer(at(6, ours), { maintenanceModel: codexPick, maintenanceConsent: { plan: codexPick, profile: 'env-A' } });
    expect(same).toMatchObject({ step: 6, pick: codexPick, elsewhere: null });
  });

  it('or its going on without one, takes a window that agreed to a plan back too, with its own card still picked', () => {
    const none = { maintenanceModel: null, maintenanceConsent: null };
    const back = takeNewer(at(6, { prefs: agreeing(codexPick), pick: codexPick }), none);
    expect(back).toMatchObject({ step: TIDYING_STEP, direction: -1, pick: codexPick, elsewhere: { plan: null }, prefs: none });
    // One press of the button records it again, and until then no later screen opens.
    expect(tidyingAnswer(back)).toMatchObject({ kind: 'agree', consent: { plan: codexPick } });
    expect(canOpen({ ...back, furthest: 6 }, TOOLS_STEP)).toBe(false);
    // Neither window has a plan: there is nothing to go back for.
    expect(takeNewer(at(6, { later: true }), none)).toMatchObject({ step: 6, elsewhere: null });
  });

  it('is forgotten once this window answers', () => {
    const back = takeNewer(at(6, { prefs: agreeing(codexPick), pick: codexPick }), theirs);
    expect(flowReducer(back, { type: 'tidying-settled', later: false }).elsewhere).toBeNull();
  });

  it('brings in the other choices without touching the pick', () => {
    expect(takeNewer(at(TIDYING_STEP, { pick: codexPick }), { alerts: { urgentFailures: false } }))
      .toMatchObject({ step: TIDYING_STEP, pick: codexPick, elsewhere: null, prefs: { alerts: { urgentFailures: false } } });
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
    // Without the setup this window read, every saved choice counts as newer.
    expect(newerChoices(undefined, current)).toEqual(preferencesPatch(current.preferences));
  });

  it('takes the other window\'s choices out of the patch and keeps this window\'s own', () => {
    const patch: OnboardingStatePatch = {
      expectedVersion: 4, currentStep: 4, mobileNudgeDismissed: true,
      quietHours: { start: '23:00', end: '06:00' }, alerts: { urgentFailures: true },
    };
    expect(rebasePatch(patch, base, current)).toEqual({
      currentStep: 4, mobileNudgeDismissed: true, quietHours: { end: '06:00' },
    });
    // Quiet hours are all the other window changed here, so what this one changed of the alerts goes through whole.
    const quiet = { ...current, preferences: { ...prefs, quietHours: current.preferences.quietHours } };
    expect(rebasePatch({ alerts: { urgentFailures: true } }, base, quiet)).toEqual({ alerts: { urgentFailures: true } });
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
