import { act } from 'react';
import { savedStep } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeStorage } from '@/components/access/__tests__/browser';
import { toast } from '@/components/liquid-glass/glass-toast';
import { restartWithToast } from '@/components/restart/restart-toast';
import { notifyLiveSnapshot } from '@/lib/live-events';
import type { DashboardSnapshot } from '@/lib/types';
import { ConnectorsStep } from '../ConnectorsStep';
import { ConnectT3Step } from '../ConnectT3Step';
import { PLAN_SEEN_MS, TIDYING_STEP, TOOLS_STEP, WORK_STEP } from '../flow-state';
import { CONNECTING_RESCAN_FOR_MS, CONNECTING_RESCAN_MS, OnboardingFlow, SAVE_DELAY_MS } from '../OnboardingFlow';
import { onboardingApi } from '../onboarding-api';
import {
  defaultOnboardingPreferences,
  type OnboardingFinish,
  type OnboardingMode,
  type OnboardingStateDto,
  type OnboardingStatePatch,
} from '../onboarding-types';
import { QuietHoursMobileStep } from '../QuietHoursMobileStep';
import { SampleInboxStep } from '../SampleInboxStep';
import { TidyingStep } from '../TidyingStep';
import { WorkstreamsStep } from '../WorkstreamsStep';
import { LIST_NOT_READ_AGAIN } from '../../tidying/plans';
import { foundWork } from './work-server';
import { useOnboardingController, type OnboardingController } from '../useOnboardingController';
import { claudePick, codexPick, pushStatus, scanResult, setupMap, stateDto } from './fixtures';
import { byAttr, byType, call, click, comeBack, findAll, mount, press, reply, settle, stubWindow, target, unmountAll, type Mounted } from './harness';

const http = vi.fn<typeof fetch>();
let win: ReturnType<typeof stubWindow>;

type Handler = (body: Record<string, unknown> | undefined) => Response | Promise<Response>;

function route(handlers: Record<string, Handler>) {
  // Step 2 has this device connected, so it goes on, and the work is found, unless a test says otherwise.
  const answers: Record<string, Handler> = {
    'GET /api/environments/setup-map': () => reply(setupMap()), 'GET /api/workstreams': () => reply(foundWork()), ...handlers,
  };
  http.mockImplementation(async (url, init) => {
    const name = `${init?.method ?? 'GET'} ${String(url)}`;
    const handler = answers[name];
    if (!handler) throw new Error(`Unexpected request ${name}`);
    return handler(init?.body ? JSON.parse(String(init.body)) : undefined);
  });
}

// Onboarding writes leave one at a time across the app, so a test that holds a response open must
// let it go, or every later test's writes wait behind it.
const held: Array<() => void> = [];

function hold(): { response: Promise<Response>; release: (res: Response) => void } {
  let release!: (res: Response) => void;
  const response = new Promise<Response>((resolve) => { release = resolve; });
  held.push(() => release(reply({ ok: false, error: 'released after the test' }, 503)));
  return { response, release };
}

function sent(name: string): Record<string, unknown>[] {
  return http.mock.calls
    .filter(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}` === name)
    .map(([, init]) => JSON.parse(String(init?.body ?? '{}')));
}

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
  vi.spyOn(toast, 'success').mockReturnValue('success');
  vi.spyOn(toast, 'error').mockReturnValue('error');
});

afterEach(async () => {
  for (const release of held.splice(0)) release();
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the setup flow', () => {
  const completed = stateDto({ status: 'completed', shouldAutoStart: false, currentStep: 6 });
  let done: OnboardingFinish[];
  const onToggleTheme = vi.fn();

  beforeEach(() => {
    done = [];
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult() }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
  });

  const mountFlow = (mode: OnboardingMode, state: OnboardingStateDto | null = stateDto()) =>
    mount(() => OnboardingFlow({ mode, state, pushStatus: pushStatus(), dark: false, onToggleTheme, onDone: (r) => done.push(r) }));

  const step = (flow: Mounted) => byAttr(flow.view(), 'data-onb-step')['data-onb-step'];

  const mountRun = (state: OnboardingStateDto = stateDto()) => mount(() => OnboardingFlow({
    mode: 'first-run', state, pushStatus: pushStatus(), dark: false, onToggleTheme, onDone: (r) => done.push(r),
  }));
  const tidying = (flow: Mounted) => byType(flow.view(), TidyingStep);
  /** The back gesture of a phone, or the browser's own button. What lies on top hears it, and answers whether it stays. */
  async function goBack(flow: Mounted): Promise<unknown> {
    let answer: unknown;
    await call(() => { answer = (findAll(flow.view(), ({ type }) => (type as { name?: string }).name === 'ScreenInHistory').at(-1)!.props.onBack as () => unknown)(); });
    return answer;
  }
  /** From the first screen to the one that asks for a plan. */
  async function toTidying(flow: Mounted) {
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
  }
  /** From the screen after the plan to the end. Returns what was committed. */
  async function finishFromTools(flow: Mounted) {
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), WorkstreamsStep).onContinue);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    return sent('POST /api/onboarding/complete')[0] as { preferences: Record<string, unknown> };
  }
  const agreedTo = (plan = codexPick, profile = 'env-A') => ({ maintenanceModel: plan, maintenanceConsent: { plan, profile, sorting: true as const, discovery: true as const } });
  const agreedState = (currentStep: number, plan = codexPick) =>
    stateDto({ status: 'in_progress', currentStep, preferences: { ...defaultOnboardingPreferences(), ...agreedTo(plan) } });

  it('walks a first run through all six screens and commits every choice once', async () => {
    vi.useFakeTimers();
    const flow = await mountRun();
    expect(flow.markup()).toContain('1 of 6');
    expect(flow.markup()).toContain('Sample inbox');

    await call(byType(flow.view(), SampleInboxStep).onContinue);
    expect(step(flow)).toBe(2);
    // With this device connected, the scan starts on the connect screen.
    expect(sent('POST /api/onboarding/scan-preview')).toEqual([{ refresh: false }]);
    await settle();

    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    // The scan picks no plan for the person, so only the step is saved.
    expect(sent('PATCH /api/onboarding/state')).toEqual([{ currentStep: 2, expectedVersion: 1 }]);

    // The plans are there as the next screen opens.
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(flow.markup()).toContain('Pick a plan first');

    // Picking a card is no agreement: it saves nothing and does not move on.
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    const saves = sent('PATCH /api/onboarding/state').length;
    await call(tidying(flow).onPick, codexPick);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(sent('PATCH /api/onboarding/state')).toHaveLength(saves);
    // The button is: the plan, the agreement to it and the next step leave in one save.
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(sent('PATCH /api/onboarding/state').slice(saves)).toEqual([{ currentStep: savedStep('connectors'), ...agreedTo(), expectedVersion: 1 }]);

    await call(byType(flow.view(), ConnectorsStep).onContinue);
    expect(step(flow)).toBe(WORK_STEP);
    expect(byType(flow.view(), WorkstreamsStep)).toMatchObject({ live: true, planName: 'Codex' });
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(sent('PATCH /api/onboarding/state').at(-1)).toEqual({ currentStep: savedStep('workstreams'), expectedVersion: 1 });
    await call(byType(flow.view(), WorkstreamsStep).onContinue);
    expect(flow.markup()).toContain('6 of 6');
    // Alerts are turned on here, for real.
    expect(byType(flow.view(), QuietHoursMobileStep)).toMatchObject({ live: true, pushStatus: pushStatus() });
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    const [commit] = sent('POST /api/onboarding/complete');
    expect(commit).toEqual({
      preferences: {
        // The plan its button named, with the sentence on what tidying sends beside it, under the T3
        // profile the scan read.
        ...agreedTo(),
        quietHours: { enabled: true, start: '22:00', end: '08:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        alerts: { humanBlockingAsks: true, urgentFailures: true, routineAgentTurnsMuted: true },
      },
      expectedVersion: 1,
    });
    expect(done).toEqual([{ outcome: 'completed', state: completed, applied: true, applyError: null }]);

    // Draft saves still waiting are dropped: the commit already carried them.
    const before = sent('PATCH /api/onboarding/state').length;
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS * 4));
    expect(sent('PATCH /api/onboarding/state')).toHaveLength(before);
  });

  it('does not pass the tidying step until a plan is picked, by its button, by Enter or by a dash', async () => {
    vi.useFakeTimers();
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TIDYING_STEP);
    await act(async () => vi.advanceTimersByTime(PLAN_SEEN_MS));
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    for (const n of [TOOLS_STEP, WORK_STEP, 6]) expect(byAttr(flow.view(), 'data-onb-dash', n).disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(sent('PATCH /api/onboarding/state').some((body) => 'maintenanceModel' in body || 'maintenanceConsent' in body)).toBe(false);
  });

  it('a double-click moves one screen, so the second click on the connect screen never skips the plan', async () => {
    const flow = await mountRun();
    // A screen keeps its buttons while it animates out, so the second click lands on the old one.
    const sample = byType(flow.view(), SampleInboxStep).onContinue;
    await call(sample);
    await call(sample);
    expect(step(flow)).toBe(2);
    await settle();
    const connecting = byType(flow.view(), ConnectT3Step).onContinue;
    await call(connecting);
    await call(connecting);
    expect(step(flow)).toBe(TIDYING_STEP);
    await call(tidying(flow).onPick, codexPick);
    const agreeing = tidying(flow).onContinue;
    await call(agreeing);
    await call(agreeing);
    expect(step(flow)).toBe(TOOLS_STEP);
    const back = byType(flow.view(), ConnectorsStep).onBack;
    await call(back);
    await call(back);
    expect(step(flow)).toBe(TIDYING_STEP);
    // Nor does the last screen's button finish setup for someone who has just gone back from it.
    await call(tidying(flow).onContinue);
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), WorkstreamsStep).onContinue);
    const last = byType(flow.view(), QuietHoursMobileStep);
    await call(last.onBack);
    await call(last.onFinish);
    await settle();
    expect(step(flow)).toBe(WORK_STEP);
    expect(sent('POST /api/onboarding/complete')).toEqual([]);
    expect(done).toEqual([]);
  });

  it.each(['none', 'picked', 'agreed'])('finishes without a listed plan after a choice of %s', async (choice) => {
    const flow = await mountRun();
    await toTidying(flow);
    if (choice !== 'none') await call(tidying(flow).onPick, codexPick);
    if (choice === 'agreed') {
      await call(tidying(flow).onContinue);
      await call(byType(flow.view(), ConnectorsStep).onBack);
    }
    const leave = tidying(flow).onWithoutPlan;
    await call(leave);
    await call(leave);
    expect(step(flow)).toBe(TOOLS_STEP);
    await click(byAttr(flow.view(), 'data-onb-dash', TIDYING_STEP));
    expect(flow.markup()).not.toContain('aria-checked="true"');
    expect(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP).disabled).toBe(false);
    await click(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP));
    expect((await finishFromTools(flow)).preferences).toMatchObject({
      maintenanceModel: null, maintenanceConsent: null, declinedPlan: true,
    });
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  it.each(['Settings', 'finished setup', 'unfinished setup', 'failed read'])(
    'waits for the plan in use after a pick in another window: %s', async (where) => {
      vi.useFakeTimers();
      const theirs = { ...agreedState(6, claudePick), version: 7, status: where === 'finished setup' ? 'completed' : 'in_progress' };
      const reading = hold();
      let scans = 0;
      route({
        'PATCH /api/onboarding/state': body => body?.expectedVersion === 1
          ? reply({ ok: false, error: 'Setup was changed in another window.', state: theirs }, 409)
          : reply({ ok: true, state: { ...theirs, version: 8 } }),
        'POST /api/onboarding/scan-preview': () => ++scans === 2 ? reading.response : reply({ ok: true, preview: scanResult() }),
        'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
      });
      const flow = await mountRun(stateDto({ status: 'in_progress', currentStep: 4 }));
      await settle();
      expect(flow.markup()).toContain('Go on without a plan');
      await call(tidying(flow).onWithoutPlan);
      await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
      await settle();
      expect(step(flow)).toBe(TIDYING_STEP);
      expect(flow.markup()).not.toContain('data-onb-without-plan');
      if (where === 'failed read') {
        await act(async () => reading.release(reply({ ok: false, error: 'offline' }, 503)));
        await settle();
        expect(flow.markup()).toContain(LIST_NOT_READ_AGAIN);
        expect(flow.markup()).not.toContain('data-onb-without-plan');
        expect(flow.markup()).toMatch(/<button[^>]*data-onb-check-again[^>]*>.*?Check again/);
        await call(tidying(flow).onCheckAgain);
        await settle();
        expect(flow.markup()).toContain('Go on without a plan');
        return;
      }
      const inUse = where === 'unfinished setup' ? null : claudePick;
      const preview = scanResult({ maintenance: { ...scanResult().maintenance, inUse } });
      await act(async () => reading.release(reply({ ok: true, preview })));
      await settle();
      expect(flow.markup()).toContain('You picked Claude in another window.');
      expect(flow.markup()).toContain(inUse ? 'Keep the plan in use' : 'Go on without a plan');
      expect(flow.markup()).toContain(inUse ? 'Tidying goes on as it does now.' : 'You can pick one later in Settings.');
      await call(tidying(flow).onWithoutPlan);
      const { preferences } = await finishFromTools(flow);
      expect(preferences).toMatchObject({ maintenanceModel: null, maintenanceConsent: null });
      if (inUse) expect(preferences).not.toHaveProperty('declinedPlan');
      else expect(preferences.declinedPlan).toBe(true);
    }
  );

  it('asks again before a refusal in another window can replace Keep the plan in use', async () => {
    vi.useFakeTimers();
    const theirs = stateDto({ version: 7, status: 'in_progress', preferences: { ...defaultOnboardingPreferences(), declinedPlan: true } });
    const preview = scanResult({ maintenance: { ...scanResult().maintenance, inUse: claudePick } });
    route({
      'PATCH /api/onboarding/state': body => body?.expectedVersion === 1
        ? reply({ ok: false, error: 'Setup was changed in another window.', state: theirs }, 409)
        : reply({ ok: true, state: { ...theirs, version: 8 } }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountRun(stateDto({ status: 'in_progress', currentStep: 4 }));
    await settle();
    expect(flow.markup()).toContain('Keep the plan in use');
    await call(tidying(flow).onWithoutPlan);
    expect(step(flow)).toBe(TOOLS_STEP);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(flow.markup()).toContain('You went on without a plan in another window.');
    expect(flow.markup()).toContain('Keep the plan in use');
    expect(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP).disabled).toBe(true);
    await call(tidying(flow).onWithoutPlan);
    expect((await finishFromTools(flow)).preferences).not.toHaveProperty('declinedPlan');
  });

  it('saves a no before an immediate Skip on the next step', async () => {
    vi.useFakeTimers();
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onWithoutPlan);
    await click(byAttr(flow.view(), 'data-onb-skip', true));
    await settle();
    expect(done).toMatchObject([{ outcome: 'skipped' }]);
    expect(sent('PATCH /api/onboarding/state')).toMatchObject([{ declinedPlan: true, maintenanceModel: null, maintenanceConsent: null }]);
  });

  it('with no plan to pick it goes on without one, and says so to nobody as an agreement', async () => {
    vi.useFakeTimers();
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult({ maintenance: { candidates: [], inUse: null, profile: 'env-A', notes: [] } }) }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountRun();
    await toTidying(flow);
    expect(flow.markup()).toContain('Pick a plan later');
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
    // The dashes lead back and forth again, since the step was answered.
    await click(byAttr(flow.view(), 'data-onb-dash', TIDYING_STEP));
    await click(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP));
    expect(step(flow)).toBe(TOOLS_STEP);
    expect((await finishFromTools(flow)).preferences).toMatchObject({ maintenanceModel: null, maintenanceConsent: null });
  });

  it('keeps the agreed plan while the list cannot be read, and drops it when T3 no longer has any', async () => {
    for (const [answer, kept] of [
      [() => reply({ ok: false, error: 'down' }, 500), true],
      [() => reply({ ok: true, preview: scanResult({ maintenance: { candidates: [], inUse: null, profile: 'env-A', notes: [] } }) }), false],
    ] as const) {
      vi.useFakeTimers();
      route({
        'PATCH /api/onboarding/state': () => reply({ ok: true, state: agreedState(4) }),
        'POST /api/onboarding/scan-preview': answer,
        'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
      });
      const flow = await mountRun(agreedState(4));
      await settle();
      await call(tidying(flow).onContinue);
      expect(step(flow)).toBe(TOOLS_STEP);
      expect((await finishFromTools(flow)).preferences).toMatchObject(kept ? agreedTo() : { maintenanceModel: null, maintenanceConsent: null });
      await flow.unmount();
      http.mockReset();
      vi.useRealTimers();
    }
  });

  it('picks up a reload where it was: the agreed plan shows as picked, and a card only clicked does not', async () => {
    const agreed = await mountRun(agreedState(4));
    await settle();
    expect(agreed.markup()).toContain('Tidy with Codex');
    // Nothing was agreed to before this reload, so nothing is picked after it.
    const clicked = await mountRun(stateDto({ status: 'in_progress', currentStep: 4 }));
    await settle();
    expect(clicked.markup()).toContain('Pick a plan first');
    // Past the step, the dashes lead back and forth.
    const later = await mountRun(agreedState(6));
    await settle();
    await click(byAttr(later.view(), 'data-onb-dash', TIDYING_STEP));
    expect(later.markup()).toContain('Tidy with Codex');
    await click(byAttr(later.view(), 'data-onb-dash', 6));
    expect(step(later)).toBe(6);
  });

  it('tells the step with the work whether a plan was agreed to, also while its name is not known', async () => {
    route({ 'POST /api/onboarding/scan-preview': () => reply({ ok: false, error: 'down' }, 500) });
    const at = savedStep('workstreams');
    for (const [state, planName] of [[agreedState(at), 'Your plan'], [stateDto({ status: 'in_progress', currentStep: at }), null]] as const) {
      const flow = await mountRun(state);
      await settle();
      expect(byType(flow.view(), WorkstreamsStep).planName).toBe(planName);
      await flow.unmount();
    }
  });

  it('a card picked after going back keeps the dashes shut until its button is pressed', async () => {
    const flow = await mountRun(agreedState(6));
    await settle();
    await click(byAttr(flow.view(), 'data-onb-dash', TIDYING_STEP));
    await call(tidying(flow).onPick, claudePick);
    expect(byAttr(flow.view(), 'data-onb-dash', 6).disabled).toBe(true);
    await call(tidying(flow).onContinue);
    expect((await finishFromTools(flow)).preferences).toMatchObject(agreedTo(claudePick));
  });

  it('reads the plans again as the step opens when the last read failed, and asks T3 again only when told to', async () => {
    let fail = true;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => (fail ? reply({ ok: false, error: 'down' }, 500) : reply({ ok: true, preview: scanResult() })),
    });
    const flow = await mountRun();
    const scans = () => sent('POST /api/onboarding/scan-preview');
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    expect(scans()).toHaveLength(1);
    fail = false;
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    expect(flow.markup()).toContain('Pick a plan first');
    expect(scans()).toHaveLength(2);
    expect(scans().some((body) => body.freshPlans)).toBe(false);
    // "Check again" is the person's word that something changed in T3.
    await call(tidying(flow).onCheckAgain);
    await settle();
    expect(scans().at(-1)).toEqual({ refresh: true, freshPlans: true });
  });

  it('a "Check again" that fails leaves the cards and the pick, says so above them, and is made good on the next visit', async () => {
    let fail = false;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => (fail ? reply({ ok: false, error: 'down' }, 500) : reply({ ok: true, preview: scanResult() })),
    });
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    expect(flow.markup()).not.toContain(LIST_NOT_READ_AGAIN);
    fail = true;
    await call(tidying(flow).onCheckAgain);
    await settle();
    expect(flow.markup()).toContain(LIST_NOT_READ_AGAIN);
    expect(flow.markup()).toContain('Tidy with Codex');
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
    fail = false;
    await call(byType(flow.view(), ConnectorsStep).onBack);
    await settle();
    expect(flow.markup()).toContain('Tidy with Codex');
    expect(flow.markup()).not.toContain(LIST_NOT_READ_AGAIN);
  });

  it('a second window that agreed to another plan takes this one back to the step, which says so', async () => {
    vi.useFakeTimers();
    const theirs = { ...agreedState(5, claudePick), version: 7 };
    let patches = 0;
    route({
      'PATCH /api/onboarding/state': () => {
        patches += 1;
        return patches === 1
          ? reply({ ok: false, error: 'Setup was changed in another window.', state: theirs }, 409)
          : reply({ ok: true, state: { ...theirs, version: 8 } });
      },
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult() }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountRun(stateDto({ status: 'in_progress', currentStep: 4 }));
    await settle();
    await call(tidying(flow).onPick, codexPick);
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    // The first plan saved stands, so this window's is not sent again, and the person sees which counts.
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(flow.markup()).toContain('You picked Claude in another window.');
    expect(flow.markup()).toContain('Tidy with Claude');
    expect(sent('PATCH /api/onboarding/state')).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    expect(sent('PATCH /api/onboarding/state').slice(1)).toEqual([{ currentStep: 4, expectedVersion: 7 }]);
    // Pressing the button for the other card now replaces it, on top of that save.
    await call(tidying(flow).onPick, codexPick);
    expect(flow.markup()).toContain('Press Tidy with Codex to use it instead.');
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
    expect((await finishFromTools(flow)).preferences).toMatchObject(agreedTo());
  });

  it('a finish refused because another window agreed to another plan goes back to the step too', async () => {
    let refuse = true;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult() }),
      'POST /api/onboarding/complete': () =>
        refuse
          ? reply({ ok: false, error: 'Setup was changed in another window.', state: { ...agreedState(6, claudePick), version: 5 } }, 409)
          : reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountRun(agreedState(6));
    await settle();
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(done).toEqual([]);
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(flow.markup()).toContain('You picked Claude in another window.');
    refuse = false;
    await call(tidying(flow).onContinue);
    await finishFromTools(flow);
    expect(sent('POST /api/onboarding/complete')[1]).toMatchObject({ preferences: agreedTo(claudePick), expectedVersion: 5 });
  });

  it('a finish that waits for a save stops when that save meets another window\'s plan, and asks here first', async () => {
    vi.useFakeTimers();
    const theirs = { ...agreedState(6, claudePick), version: 7 };
    const save = hold();
    let patches = 0;
    route({
      'PATCH /api/onboarding/state': () => (++patches === 1 ? save.response : reply({ ok: true, state: { ...theirs, version: 8 + patches } })),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult() }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountRun(agreedState(6));
    await settle();
    await call(byType(flow.view(), QuietHoursMobileStep).onPrefsChange, { alerts: { urgentFailures: false } });
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await act(async () => save.release(reply({ ok: false, error: 'Setup was changed in another window.', state: theirs }, 409)));
    await settle();
    // The person agreed to Codex here and pressed Finish. Claude is not put to use behind their back.
    expect(sent('POST /api/onboarding/complete')).toEqual([]);
    expect(done).toEqual([]);
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(flow.markup()).toContain('You picked Claude in another window.');
    // The step answers, and setup finishes with that plan and the choice made here.
    await call(tidying(flow).onContinue);
    const finished = await finishFromTools(flow);
    expect(finished.preferences).toMatchObject({ ...agreedTo(claudePick), alerts: { urgentFailures: false } });
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  /** A page whose tidying foot sits at `top`, in a window `height` tall. */
  function page(height: number) {
    const at = { top: 883 };
    const box = (h: number) => () => ({ top: at.top, bottom: at.top + h, left: 20, right: 600, width: 580, height: h });
    const foot = { scrollIntoView: vi.fn() };
    const sentence = { getBoundingClientRect: box(40), parentElement: null, closest: () => foot };
    const button = { getBoundingClientRect: () => ({ ...box(40)(), top: at.top + 48, bottom: at.top + 88 }), parentElement: null, focus: vi.fn(), scrollIntoView: vi.fn() };
    vi.stubGlobal('document', { querySelector: (sel: string) => (sel === '[data-onb-tidy-foot]' ? sentence : sel === '[data-onb-continue]' ? button : null) });
    Object.assign(win, { innerHeight: height, innerWidth: 700 });
    return { at, button, foot };
  }
  const enter = (on: Parameters<typeof target>[0] = 'none', repeat = false) => press(win, 'keydown', { key: 'Enter', repeat, target: target(on) });
  const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
  /** Long enough on screen for the picked plan to count as seen. */
  const look = () => wait(PLAN_SEEN_MS);

  it('Enter first brings the plan\'s button and the sentence into view, and only then agrees to it', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mountRun();
    await toTidying(flow);
    // Nothing is picked: there is nothing to bring into view.
    await enter();
    expect(view.button.scrollIntoView).not.toHaveBeenCalled();
    await call(tidying(flow).onPick, codexPick);
    // The foot starts 883 pixels down in a window 600 tall: nothing is recorded and the step stays.
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(view.button.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(view.button.scrollIntoView).toHaveBeenCalledWith({ block: 'end' });
    expect(view.foot.scrollIntoView).not.toHaveBeenCalled();
    expect(view.button.focus).toHaveBeenCalledTimes(1);
    await wait(SAVE_DELAY_MS);
    expect(sent('PATCH /api/onboarding/state').some((body) => body.maintenanceConsent)).toBe(false);
    // Now in view: the same press agrees to the plan on screen.
    view.at.top = 400;
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
    expect((await finishFromTools(flow)).preferences).toMatchObject(agreedTo());
  });

  it('where the window can never show the sentence and the button together, the press after the reveal goes on', async () => {
    vi.useFakeTimers();
    // A window 30 pixels tall: scrolling cannot fit the foot, so the first press reveals and the next goes on.
    const view = page(30);
    view.at.top = 0;
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(view.button.scrollIntoView).toHaveBeenCalledTimes(1);
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('ignores Enter held down, on the page and on a focused button, so one press moves one step at most', async () => {
    vi.useFakeTimers();
    const view = page(600);
    view.at.top = 400;
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await look();
    expect(await enter('none', true)).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    // On the focused main button a repeat would click it: it is cancelled too.
    expect(await enter('main', true)).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    // A fresh press still moves one step.
    await enter();
    expect(step(flow)).toBe(TOOLS_STEP);
    expect(await enter('none', true)).toEqual({ prevented: true });
    // In a text of several lines it makes empty lines, and in a name it does nothing.
    expect([await enter('textarea', true), await enter('input', true)]).toEqual([{ prevented: false }, { prevented: true }]);
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('after a reveal, Enter waits 600 ms, so the plan is on screen before it can be agreed to', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await look();
    await enter();
    expect(view.button.scrollIntoView).toHaveBeenCalledTimes(1);
    view.at.top = 400;
    // A second press 55 ms later, on the main button that now has focus, does nothing.
    await wait(55);
    expect(await enter('main')).toEqual({ prevented: true });
    await wait(400);
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await wait(200);
    await enter();
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('Enter right after a card was picked waits too, and so does a change of card', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toTidying(flow);
    await look();
    await call(tidying(flow).onPick, codexPick);
    await wait(55);
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await look();
    await call(tidying(flow).onPick, claudePick);
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await look();
    await enter();
    expect(step(flow)).toBe(TOOLS_STEP);
    expect((await finishFromTools(flow)).preferences).toMatchObject(agreedTo(claudePick));
  });

  it('Enter that arrives together with a pick never agrees to the card picked before', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await look();
    // Both in one go, before React can draw the new card.
    const pick = tidying(flow).onPick as (plan: typeof claudePick) => void;
    let key = { prevented: false };
    await act(async () => {
      pick(claudePick);
      key = await enter();
    });
    expect(key).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await look();
    await enter();
    expect((await finishFromTools(flow)).preferences).toMatchObject(agreedTo(claudePick));
  });

  it('leaves Enter on a card, a list or another button to it, right after a pick and off screen', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    // On screen for a moment only: "Change model" and the cards still take the key.
    for (const on of ['button', 'input'] as const) expect(await enter(on)).toEqual({ prevented: false });
    view.at.top = 883;
    for (const on of ['button', 'input'] as const) expect(await enter(on)).toEqual({ prevented: false });
    expect(view.button.scrollIntoView).not.toHaveBeenCalled();
    expect(view.button.focus).not.toHaveBeenCalled();
    expect(step(flow)).toBe(TIDYING_STEP);
  });

  it('Enter on the picked card, where a click leaves the focus, agrees like the button once the plan was seen', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await wait(300);
    expect(await enter('picked')).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await wait(PLAN_SEEN_MS);
    expect(await enter('picked')).toEqual({ prevented: true });
    expect(step(flow)).toBe(TOOLS_STEP);
    expect((await finishFromTools(flow)).preferences).toMatchObject(agreedTo());
  });

  it('coming back to the step starts the wait again, so a quick second Enter from the screen before does not agree', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun(agreedState(4));
    await settle();
    await look();
    await call(tidying(flow).onBack);
    expect(step(flow)).toBe(2);
    // Two presses in a row: the first leaves the connect screen, the second must not answer for the plan.
    await enter();
    expect(step(flow)).toBe(TIDYING_STEP);
    await wait(55);
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await look();
    await enter();
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('after a slow read, Enter 20 or 60 ms after the plan renders is refused, and a press a second later agrees', async () => {
    for (const at of [20, 60]) {
      vi.useFakeTimers();
      const view = page(860);
      view.at.top = 400;
      let release!: (res: Response) => void;
      route({
        'PATCH /api/onboarding/state': () => reply({ ok: true, state: agreedState(4) }),
        'POST /api/onboarding/scan-preview': () => new Promise<Response>((resolve) => { release = resolve; }),
        'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
      });
      const flow = await mountRun(agreedState(4));
      await wait(2000);
      release(reply({ ok: true, preview: scanResult() }));
      await settle();
      await wait(at);
      expect(await enter()).toEqual({ prevented: true });
      expect(step(flow)).toBe(TIDYING_STEP);
      await wait(1000);
      await enter();
      expect(step(flow)).toBe(TOOLS_STEP);
      await flow.unmount();
      http.mockReset();
      vi.useRealTimers();
    }
  });

  it('"Check again" starts the wait again once the plan is back', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await look();
    await call(tidying(flow).onCheckAgain);
    await settle();
    // The pick is still there after the read, since the list still offers it.
    expect(flow.markup()).toContain('Tidy with Codex');
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await look();
    await enter();
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('Enter while the step is not on the page yet records nothing, so the wait starts once it is', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const shown = document.querySelector;
    // The last screen still animating out: the foot is not on the page.
    vi.stubGlobal('document', { querySelector: () => null });
    const flow = await mountRun(agreedState(4));
    await settle();
    expect(await enter()).toEqual({ prevented: true });
    expect(await enter('main')).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await wait(PLAN_SEEN_MS + 10);
    // The foot arrives in view: the press right then does not count the time it was missing.
    vi.stubGlobal('document', { querySelector: shown });
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    expect(view.button.scrollIntoView).not.toHaveBeenCalled();
    await look();
    await enter();
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('a click right after a reveal is not held back', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await enter();
    view.at.top = 400;
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('with no plan on offer, Enter goes on without one after the same wait', async () => {
    vi.useFakeTimers();
    const view = page(600);
    view.at.top = 400;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult({ maintenance: { candidates: [], inUse: null, profile: 'env-A', notes: [] } }) }),
    });
    const flow = await mountRun();
    await toTidying(flow);
    // A quick second Enter from the connect screen must not answer for a screen nobody has read.
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(TIDYING_STEP);
    await look();
    await enter();
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  it('replays without saving anything', async () => {
    vi.useFakeTimers();
    const flow = await mountFlow('preview', { ...agreedState(6), status: 'completed', shouldAutoStart: false });
    expect(flow.markup()).toContain('Preview');
    for (const screen of [SampleInboxStep, ConnectT3Step, TidyingStep, ConnectorsStep, WorkstreamsStep]) {
      await settle();
      // The list is the person's own, so a replay shows it and changes nothing in it.
      if (screen === WorkstreamsStep) expect(byType(flow.view(), screen).live).toBe(false);
      // The plan in use is marked, and not picked for the person here either.
      if (screen === TidyingStep) {
        expect(flow.markup()).toContain('Pick a plan first');
        await call(tidying(flow).onPick, claudePick);
      }
      await call(byType(flow.view(), screen).onContinue);
    }
    expect(byType(flow.view(), QuietHoursMobileStep).live).toBe(false);
    await call(byType(flow.view(), QuietHoursMobileStep).onPrefsChange, { alerts: { urgentFailures: false } });
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS * 4));
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    expect(sent('PATCH /api/onboarding/state')).toEqual([]);
    expect(sent('POST /api/onboarding/complete')).toEqual([]);
    expect(done).toMatchObject([{ outcome: 'closed' }]);
  });

  it('closes a replay from the chrome', async () => {
    const flow = await mountFlow('preview');
    await click(byAttr(flow.view(), 'data-onb-close', true));
    expect(done).toMatchObject([{ outcome: 'closed' }]);
  });

  it('skips setup without saving the pending draft', async () => {
    vi.useFakeTimers();
    const flow = await mountFlow('first-run');
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await click(byAttr(flow.view(), 'data-onb-skip', true));
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS * 4));
    expect(done).toMatchObject([{ outcome: 'skipped' }]);
    expect(sent('PATCH /api/onboarding/state')).toEqual([]);
    expect(sent('POST /api/onboarding/complete')).toEqual([]);
  });

  it('resumes a first run at the saved screen and replays from the first', async () => {
    const saved = stateDto({ status: 'in_progress', currentStep: savedStep('workstreams') });
    const resumed = await mountFlow('first-run', saved);
    expect(resumed.markup()).toContain('5 of 6');
    const replay = await mountFlow('preview', saved);
    expect(replay.markup()).toContain('1 of 6');
  });

  it('keeps the operator on the last screen when the save fails, then retries', async () => {
    let fail = true;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto() }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult() }),
      'POST /api/onboarding/complete': () =>
        fail ? reply({ ok: false, error: 'Database is locked' }, 500) : reply({ ok: true, state: completed, applied: false, applyError: 'later' }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 6 }));
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(byType(flow.view(), QuietHoursMobileStep)).toMatchObject({ finishing: false, finishError: 'Database is locked' });
    expect(done).toEqual([]);
    fail = false;
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(done).toMatchObject([{ outcome: 'completed', applied: false, applyError: 'later' }]);
  });

  it('finishes only after a draft save on its way has landed, naming the version that save returned', async () => {
    vi.useFakeTimers();
    const save = hold();
    route({
      'PATCH /api/onboarding/state': () => save.response,
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 6 }));
    await call(byType(flow.view(), QuietHoursMobileStep).onPrefsChange, { alerts: { urgentFailures: false } });
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    expect(sent('PATCH /api/onboarding/state')).toEqual([
      { alerts: { urgentFailures: false }, expectedVersion: 1 },
    ]);

    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    // The commit waits behind the save, so the save cannot land after it and undo it.
    expect(sent('POST /api/onboarding/complete')).toEqual([]);
    expect(done).toEqual([]);

    await act(async () => save.release(reply({ ok: true, state: stateDto({ status: 'in_progress', currentStep: 6, version: 2 }) })));
    await settle();
    expect(sent('POST /api/onboarding/complete')).toMatchObject([{ expectedVersion: 2 }]);
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  it('sends a refused draft save once more on top of the other window\'s save', async () => {
    vi.useFakeTimers();
    let patches = 0;
    route({
      'PATCH /api/onboarding/state': () => {
        patches += 1;
        return patches === 1
          ? reply({ ok: false, error: 'Setup was changed in another window.', state: stateDto({ status: 'in_progress', version: 7 }) }, 409)
          : reply({ ok: true, state: stateDto({ status: 'in_progress', currentStep: 6, version: 8 }) });
      },
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 6 }));
    await call(byType(flow.view(), QuietHoursMobileStep).onPrefsChange, { alerts: { urgentFailures: false } });
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    expect(sent('PATCH /api/onboarding/state').map((body) => body.expectedVersion)).toEqual([1, 7]);

    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(sent('POST /api/onboarding/complete')).toMatchObject([{ expectedVersion: 8 }]);
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  it('shows the other window\'s newer choices after a refused save and sends only this window\'s own again', async () => {
    vi.useFakeTimers();
    const prefs = defaultOnboardingPreferences();
    const theirs = stateDto({
      status: 'in_progress', currentStep: 6, version: 7,
      preferences: { ...prefs, quietHours: { ...prefs.quietHours, start: '20:00' } },
    });
    let patches = 0;
    route({
      'PATCH /api/onboarding/state': () => {
        patches += 1;
        return patches === 1
          ? reply({ ok: false, error: 'Setup was changed in another window.', state: theirs }, 409)
          : reply({ ok: true, state: { ...theirs, version: 8 } });
      },
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 6 }));
    await call(byType(flow.view(), QuietHoursMobileStep).onPrefsChange, {
      quietHours: { start: '23:00', end: '06:00' }, alerts: { urgentFailures: false },
    });
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    expect(sent('PATCH /api/onboarding/state')).toEqual([
      { quietHours: { start: '23:00', end: '06:00' }, alerts: { urgentFailures: false }, expectedVersion: 1 },
      { quietHours: { end: '06:00' }, alerts: { urgentFailures: false }, expectedVersion: 7 },
    ]);
    expect(byType(flow.view(), QuietHoursMobileStep).prefs).toMatchObject({
      quietHours: { start: '20:00', end: '06:00' }, alerts: { urgentFailures: false },
    });
  });

  it('says another window changed setup when the finish is refused, then commits on the next try', async () => {
    let refuse = true;
    route({
      'POST /api/onboarding/complete': () =>
        refuse
          ? reply({ ok: false, error: 'Setup was changed in another window.', state: stateDto({ status: 'in_progress', version: 5 }) }, 409)
          : reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 6 }));
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(byType(flow.view(), QuietHoursMobileStep)).toMatchObject({
      finishing: false,
      finishError: 'Setup was changed in another window. Check your choices here, then finish again.',
    });
    expect(done).toEqual([]);

    refuse = false;
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(sent('POST /api/onboarding/complete').map((body) => body.expectedVersion)).toEqual([1, 5]);
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  it('shows the other window\'s newer choices after a refused finish, and commits them with this window\'s own', async () => {
    const prefs = defaultOnboardingPreferences();
    const theirs = stateDto({
      status: 'in_progress', currentStep: 6, version: 5,
      preferences: {
        ...prefs, quietHours: { ...prefs.quietHours, start: '20:00' }, alerts: { ...prefs.alerts, humanBlockingAsks: false },
      },
    });
    let refuse = true;
    route({
      'POST /api/onboarding/complete': () =>
        refuse
          ? reply({ ok: false, error: 'Setup was changed in another window.', state: theirs }, 409)
          : reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 6 }));
    await call(byType(flow.view(), QuietHoursMobileStep).onPrefsChange, {
      quietHours: { start: '23:00', end: '06:00' }, alerts: { urgentFailures: false },
    });
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    // As after a refused draft: their newer choices show and win, and this window's others stay.
    expect(byType(flow.view(), QuietHoursMobileStep).prefs).toMatchObject({
      quietHours: { start: '20:00', end: '06:00' }, alerts: { humanBlockingAsks: false, urgentFailures: false },
    });

    refuse = false;
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    const commits = sent('POST /api/onboarding/complete');
    expect(commits[0]).toMatchObject({ preferences: { quietHours: { start: '23:00', end: '06:00' } }, expectedVersion: 1 });
    expect(commits[1]).toMatchObject({
      preferences: {
        quietHours: { start: '20:00', end: '06:00' },
        alerts: { humanBlockingAsks: false, urgentFailures: false, routineAgentTurnsMuted: true },
      },
      expectedVersion: 5,
    });
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  it('commits the merged choices when a draft save queued ahead of the finish meets another window\'s save', async () => {
    vi.useFakeTimers();
    const prefs = defaultOnboardingPreferences();
    const theirs = stateDto({
      status: 'in_progress', currentStep: 6, version: 7,
      preferences: { ...prefs, quietHours: { ...prefs.quietHours, start: '20:00' } },
    });
    const save = hold();
    let patches = 0;
    route({
      'PATCH /api/onboarding/state': () => (++patches === 1 ? save.response : reply({ ok: true, state: { ...theirs, version: 8 } })),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 6 }));
    await call(byType(flow.view(), QuietHoursMobileStep).onPrefsChange, { alerts: { urgentFailures: false } });
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    // The finish waits behind the draft save still on its way.
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(sent('POST /api/onboarding/complete')).toEqual([]);

    await act(async () => save.release(reply({ ok: false, error: 'Setup was changed in another window.', state: theirs }, 409)));
    await settle();
    expect(sent('PATCH /api/onboarding/state')).toEqual([
      { alerts: { urgentFailures: false }, expectedVersion: 1 },
      { alerts: { urgentFailures: false }, expectedVersion: 7 },
    ]);
    // The commit carries the other window's quiet hours, never the stale ones read before the conflict.
    expect(sent('POST /api/onboarding/complete')).toMatchObject([{
      preferences: { quietHours: { start: '20:00', end: '08:00' }, alerts: { urgentFailures: false } },
      expectedVersion: 8,
    }]);
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  describe('while this computer\'s T3 is still connecting', () => {
    const laptop = { id: 'env-A', name: 'Laptop', thisDevice: true, threads: 0, state: 'sending' } as const;
    const waiting = scanResult({ machines: [laptop], maintenance: { candidates: [], inUse: null, profile: 'env-A', notes: ['T3 is not answering yet.'] } });
    const atPlan = stateDto({ status: 'in_progress', currentStep: savedStep('tidying') });
    const scans = () => sent('POST /api/onboarding/scan-preview');
    const wait = async (ms: number) => {
      for (let t = 0; t < ms; t += 500) await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    };
    /** Setup on this screen, with these answers for its reads of T3, one after the other, and the last one for all that follow. */
    const mountWith = async (state: OnboardingStateDto, ...answers: (() => Response | Promise<Response>)[]) => {
      vi.useFakeTimers();
      route({
        'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
        'POST /api/onboarding/scan-preview': () => (answers.length > 1 ? answers.shift()! : answers[0])(),
      });
      const flow = await mountRun(state);
      await settle();
      return flow;
    };

    it('reads the plans again quietly, also after a read that failed, and shows them once they are here', async () => {
      const third = hold();
      const flow = await mountWith(atPlan, () => reply({ ok: true, preview: waiting }), () => reply({ ok: false, error: 'busy' }, 503),
        () => third.response, () => reply({ ok: true, preview: scanResult() }));
      expect(flow.markup()).toContain('T3 is not answering yet.');
      // Setup's own read that fails takes nothing away and says nothing.
      await wait(CONNECTING_RESCAN_MS);
      expect(tidying(flow)).toMatchObject({ flow: { scan: { status: 'ready' } } });
      expect(flow.markup()).toContain('T3 is not answering yet.');
      // The next one is quiet too: the screen stays as it is until the answer comes.
      await wait(CONNECTING_RESCAN_MS);
      expect(scans()).toEqual([{ refresh: false }, { refresh: false }, { refresh: false }]);
      expect(tidying(flow)).toMatchObject({ flow: { scan: { status: 'ready' } } });
      third.release(reply({ ok: true, preview: scanResult() }));
      await settle();
      expect(flow.markup()).toContain('Codex');
      expect(flow.markup()).not.toContain('T3 is not answering yet.');
      // Once the plans are in, nothing more is read on its own.
      await wait(CONNECTING_RESCAN_MS * 5);
      expect(scans()).toHaveLength(3);
    });

    it('does so for one minute, however slow each read is, and only while that screen is open', async () => {
      // The server holds each read up to four seconds while T3 connects.
      const slow = () => new Promise<Response>((resolve) => setTimeout(() => resolve(reply({ ok: true, preview: waiting })), 4_000));
      const flow = await mountWith(atPlan, slow);
      await wait(CONNECTING_RESCAN_FOR_MS + 10_000);
      // A minute of waiting, not sixty reads: each read here took five seconds, timer included.
      expect(scans().length).toBeLessThanOrEqual(Math.ceil(CONNECTING_RESCAN_FOR_MS / (4_000 + CONNECTING_RESCAN_MS)) + 2);
      const ended = scans().length;
      await wait(10_000);
      expect(scans()).toHaveLength(ended);
      expect(flow.markup()).toContain('T3 is not answering yet.');

      // Asked for by the person, it is one more minute, which ends as they go on.
      await call(tidying(flow).onCheckAgain);
      await wait(5_000);
      const again = scans().length;
      expect(scans()[ended]).toEqual({ refresh: true, freshPlans: true });
      expect(again).toBe(ended + 2);
      await call(tidying(flow).onContinue);
      expect(step(flow)).toBe(TOOLS_STEP);
      await wait(25_000);
      await call(byType(flow.view(), ConnectorsStep).onContinue);
      expect(step(flow)).toBe(WORK_STEP);
      await wait(25_000);
      expect(scans()).toHaveLength(again);
      // Back on it, it goes on.
      await click(byAttr(flow.view(), 'data-onb-dash', TIDYING_STEP));
      await wait(CONNECTING_RESCAN_MS + 4_000);
      expect(scans()).toHaveLength(again + 1);
    });

    it('waits for no other machine, since the plans are this computer\'s', async () => {
      const machines = [{ ...laptop, threads: 15, state: 'read' as const }, { ...laptop, id: 'env-B', name: 'Studio', thisDevice: false }];
      const flow = await mountWith(atPlan, () => reply({ ok: true, preview: scanResult({ machines }) }));
      expect(flow.markup()).toContain('Codex');
      await wait(10_000);
      expect(scans()).toHaveLength(1);
    });
  });

  describe('leaving the workstreams while a name is typed', () => {
    const save = vi.fn(async () => true);
    /** The workstreams, for somebody who was on the last screen already, so every dash is open. */
    const open = async () => {
      const flow = await mountRun(stateDto({ status: 'in_progress', currentStep: savedStep('alerts') }));
      await call(byType(flow.view(), QuietHoursMobileStep).onBack);
      expect(step(flow)).toBe(WORK_STEP);
      (byType(flow.view(), WorkstreamsStep).saver as { current: unknown }).current = save;
      return flow;
    };
    beforeEach(() => { save.mockReset().mockResolvedValue(true); });

    it.each<[string, (flow: Mounted) => Promise<unknown>, number]>([
      ['Continue', (flow) => call(byType(flow.view(), WorkstreamsStep).onContinue), 6],
      ['Enter', () => press(win, 'keydown', { key: 'Enter', target: target('none') }), 6],
      ['Back', (flow) => call(byType(flow.view(), WorkstreamsStep).onBack), TOOLS_STEP],
      ['the back gesture', (flow) => goBack(flow), TOOLS_STEP],
      ['the way to the plan', (flow) => call(byType(flow.view(), WorkstreamsStep).onPickPlan), TIDYING_STEP],
      ['the dash of an earlier step', (flow) => click(byAttr(flow.view(), 'data-onb-dash', 2)), 2],
      ['the dash of a later step', (flow) => click(byAttr(flow.view(), 'data-onb-dash', 6)), 6],
    ])('saves it first with %s, and stays when that does not work', async (_, leave, to) => {
      const flow = await open();
      save.mockResolvedValueOnce(false);
      await leave(flow);
      await settle();
      expect(save).toHaveBeenCalledTimes(1);
      expect(step(flow)).toBe(WORK_STEP);
      await leave(flow);
      await settle();
      expect(step(flow)).toBe(to);
    });

    it('keeps its place in the history until what is typed is saved, and other screens go at once', async () => {
      const flow = await open();
      expect(await goBack(flow)).toBe(false);
      await settle();
      expect(step(flow)).toBe(TOOLS_STEP);
      expect(await goBack(flow)).toBeUndefined();
      expect(step(flow)).toBe(TIDYING_STEP);
      expect(save).toHaveBeenCalledTimes(1);
    });

    it('waits for the save, and moves one screen however often the button is pressed meanwhile', async () => {
      const flow = await open();
      let saved!: (can: boolean) => void;
      save.mockReturnValue(new Promise((resolve) => { saved = resolve; }));
      const { onContinue } = byType(flow.view(), WorkstreamsStep);
      await call(onContinue);
      await call(onContinue);
      expect(step(flow)).toBe(WORK_STEP);
      await call(() => saved(true));
      await settle();
      expect(step(flow)).toBe(6);
      expect(done).toEqual([]);
    });
  });

  it('saves what was picked on the tools screen before it moves on, and stays there when that fails', async () => {
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: savedStep('connectors') }));
    const save = vi.fn(async () => false);
    (byType(flow.view(), ConnectorsStep).saver as { current: unknown }).current = save;
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await press(win, 'keydown', { key: 'Enter' });
    expect(save).toHaveBeenCalledTimes(2);
    expect(step(flow)).toBe(TOOLS_STEP);
    save.mockResolvedValue(true);
    await press(win, 'keydown', { key: 'Enter' });
    expect(step(flow)).toBe(WORK_STEP);
  });

  it('saves them before a later step\'s dash too, and opens that step', async () => {
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: savedStep('alerts') }));
    await settle();
    await click(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP));
    const save = vi.fn(async () => false);
    (byType(flow.view(), ConnectorsStep).saver as { current: unknown }).current = save;
    await click(byAttr(flow.view(), 'data-onb-dash', 6));
    expect(save).toHaveBeenCalledTimes(1);
    expect(step(flow)).toBe(TOOLS_STEP);
    save.mockResolvedValue(true);
    await click(byAttr(flow.view(), 'data-onb-dash', 6));
    expect(step(flow)).toBe(6);
  });

  it('jumps back through the step dashes but not ahead', async () => {
    const flow = await mountFlow('first-run');
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP).disabled).toBe(true);
    await click(byAttr(flow.view(), 'data-onb-dash', 1));
    expect(flow.markup()).toContain('1 of 6');
    await click(byAttr(flow.view(), 'data-onb-dash', TIDYING_STEP));
    expect(flow.markup()).toContain('3 of 6');
    await click(byAttr(flow.view(), 'data-onb-theme', true));
    expect(onToggleTheme).toHaveBeenCalled();
  });

  it('runs on the keyboard: Space talks on screen 1, Enter moves on, Escape skips', async () => {
    const flow = await mountFlow('first-run');
    const demo = () => byType(flow.view(), SampleInboxStep).demo as { state: { view: string; voicePhase: string } };

    await press(win, 'keydown', { key: ' ', code: 'Space', target: target('button') });
    expect(demo().state.voicePhase).toBe('listening');
    await press(win, 'keyup', { key: ' ', code: 'Space' });
    expect(demo().state.voicePhase).toBe('transcribing');

    // Escape on a demo card goes back to the queue, not out of setup.
    await press(win, 'keydown', { key: 'Escape', target: target('none') });
    expect(demo().state.view).toBe('list');
    expect(done).toEqual([]);

    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(flow.markup()).toContain('3 of 6');
    // Enter on a button or in a field belongs to that control.
    await press(win, 'keydown', { key: 'Enter', target: target('button') });
    await press(win, 'keydown', { key: 'Enter', target: target('input') });
    expect(flow.markup()).toContain('3 of 6');

    await press(win, 'keydown', { key: 'Escape', target: target('none') });
    expect(done).toMatchObject([{ outcome: 'skipped' }]);
  });

  it('moves on with Enter once all three sample tries are done', async () => {
    const flow = await mountFlow('first-run');
    const demo = byType(flow.view(), SampleInboxStep).demo as { dispatch: (a: unknown) => void };
    await act(async () => {
      demo.dispatch({ type: 'approve' });
      demo.dispatch({ type: 'voice-start', source: 'tap' });
      demo.dispatch({ type: 'voice-stop' });
      demo.dispatch({ type: 'voice-transcribed' });
      demo.dispatch({ type: 'hide' });
      demo.dispatch({ type: 'back' });
    });
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(flow.markup()).toContain('2 of 6');
  });
});

describe('when setup opens', () => {
  let ctl: OnboardingController;
  beforeEach(() => {
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  });
  const mountController = (enabled = true) =>
    mount(() => {
      ctl = useOnboardingController({ enabled });
      return null;
    });

  it('opens setup by itself only for a brand-new install', async () => {
    route({ 'GET /api/onboarding/state': () => reply({ ok: true, state: stateDto() }) });
    await mountController();
    await settle();
    expect(ctl.mode).toBe('first-run');
    expect(ctl.showPill).toBe(false);
  });

  it('never sends an upgraded install into setup, and shows the mobile reminder', async () => {
    const existing = stateDto({
      installKind: 'existing',
      shouldAutoStart: false,
      mobile: { paired: false, nudgeDismissed: false, showPill: true },
    });
    route({ 'GET /api/onboarding/state': () => reply({ ok: true, state: existing }) });
    await mountController();
    await settle();
    expect(ctl.mode).toBeNull();
    expect(ctl.showPill).toBe(true);
  });

  it('stays shut in a browser that got in with a code, which was shown where setup is open', async () => {
    vi.stubGlobal('localStorage', new FakeStorage({ 'ci.let-in-by-code': '1' }));
    route({ 'GET /api/onboarding/state': () => reply({ ok: true, state: stateDto() }) });
    await mountController();
    await settle();
    expect(ctl.mode).toBeNull();
  });

  it('drops the reminder once a phone signed in, wherever its code was shown', async () => {
    const reminded = (showPill: boolean) => stateDto({ status: 'completed', shouldAutoStart: false, mobile: { paired: !showPill, nudgeDismissed: false, showPill } });
    let state = reminded(true);
    route({ 'GET /api/onboarding/state': () => reply({ ok: true, state }) });
    await mountController();
    await settle();
    const live = async (id: string) => {
      await act(async () => notifyLiveSnapshot({ recentAudit: [{ id, targetType: 'sign_in' }] } as unknown as DashboardSnapshot));
      await settle();
    };
    await live('audit-1');
    expect(ctl.showPill).toBe(true);
    state = reminded(false);
    await live('audit-2');
    expect(ctl.showPill).toBe(false);
    // With nothing left to drop, later sign-ins ask for nothing.
    const asked = http.mock.calls.length;
    await live('audit-3');
    expect(http.mock.calls.length).toBe(asked);
  });

  it('does not ask before the app is signed in', async () => {
    await mountController(false);
    await settle();
    expect(http).not.toHaveBeenCalled();
  });

  it('opens a replay for ?onboarding=1 and clears the flag on close', async () => {
    win.location = { search: '?onboarding=1', href: 'http://localhost/inbox?onboarding=1' };
    route({ 'GET /api/onboarding/state': () => reply({ ok: true, state: stateDto({ installKind: 'existing', shouldAutoStart: false }) }) });
    await mountController();
    await settle();
    expect(ctl.mode).toBe('preview');
    await call(ctl.finish, { outcome: 'closed', state: null });
    expect(ctl.mode).toBeNull();
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/inbox');
    // The page then goes back to the entry that setup was opened on, which has the flag too.
    win.listeners.get('popstate')!.forEach((heard) => heard({}));
    expect(win.history.replaceState).toHaveBeenCalledTimes(2);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('still opens a requested replay when the state cannot be read, and nothing else', async () => {
    route({ 'GET /api/onboarding/state': () => reply({ ok: false, error: 'boom' }, 500) });
    await mountController();
    await settle();
    expect(ctl.mode).toBeNull();
    win.location = { search: '?onboarding=1', href: 'http://localhost/?onboarding=1' };
    await mountController();
    await settle();
    expect(ctl.mode).toBe('preview');
  });

  describe('in a page that stays open while Dusk is away', () => {
    const setUp = stateDto({ status: 'completed', shouldAutoStart: false, mobile: { paired: false, nudgeDismissed: false, showPill: true } });
    /** What Dusk says once it was started over: another inbox, which nobody has set up. */
    const startedOver = stateDto({ createdAt: '2026-12-20T15:00:00.000Z' });
    let state: OnboardingStateDto | null;
    beforeEach(() => route({
      'GET /api/health': () => reply({ ok: true }),
      'GET /api/onboarding/state': () => (state ? reply({ ok: true, state }) : reply({ ok: false, error: 'Closing' }, 503)),
    }));
    const openPage = async (first: OnboardingStateDto | null) => {
      state = first;
      await mountController();
      await settle();
    };

    it('opens setup once Dusk was started over, and not after a restart alone', async () => {
      await openPage(setUp);
      await comeBack();
      expect(ctl.mode).toBeNull();
      state = startedOver;
      await comeBack();
      expect(ctl.mode).toBe('first-run');
      expect(ctl.state).toEqual(startedOver);
      // It opens once. Whoever closes it is not asked again.
      await call(ctl.finish, { outcome: 'closed', state: null });
      await comeBack();
      expect(ctl.mode).toBeNull();
    });

    it('opens it whatever the page asked for when it heard of that', async () => {
      await openPage(setUp);
      state = startedOver;
      // Somebody comes back to the window, and the page asks whether a phone has signed in.
      await act(async () => win.listeners.get('focus')!.forEach((heard) => heard({})));
      await settle();
      expect(ctl.mode).toBe('first-run');
    });

    it('opens it after a replay that is open meanwhile', async () => {
      await openPage(setUp);
      await call(ctl.openPreview);
      state = startedOver;
      await comeBack();
      expect(ctl.mode).toBe('preview');
      await call(ctl.finish, { outcome: 'closed', state: null });
      expect(ctl.mode).toBe('first-run');
    });

    it('keeps setup shut where it was closed, and where another device runs it again', async () => {
      await openPage(stateDto());
      await call(ctl.finish, { outcome: 'closed', state: null });
      await comeBack();
      expect(ctl.mode).toBeNull();

      await openPage(setUp);
      state = { ...setUp, status: 'not_started', shouldAutoStart: true };
      await comeBack();
      expect(ctl.mode).toBeNull();
    });

    it('opens setup when Dusk could not say before that it is due', async () => {
      await openPage(null);
      expect(ctl.mode).toBeNull();
      state = stateDto();
      await comeBack();
      expect(ctl.mode).toBe('first-run');
    });
  });

  it('records a skip, and thanks the operator after a commit', async () => {
    const skipped = stateDto({ status: 'skipped', shouldAutoStart: false, mobile: { paired: false, nudgeDismissed: false, showPill: true } });
    route({
      'GET /api/onboarding/state': () => reply({ ok: true, state: stateDto() }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: skipped, applied: true, applyError: null }),
    });
    await mountController();
    await settle();
    await call(ctl.finish, { outcome: 'skipped', state: null });
    await settle();
    expect(sent('POST /api/onboarding/complete')).toEqual([{ skipped: true }]);
    expect(ctl.mode).toBeNull();
    expect(ctl.showPill).toBe(true);

    await call(ctl.finish, { outcome: 'completed', state: skipped, applied: true, applyError: null });
    expect(toast.success).toHaveBeenCalledWith('Setup saved');
    await call(ctl.finish, { outcome: 'completed', state: skipped, applied: false, applyError: 'Applies on restart' });
    // The message stays, with the restart it speaks of one press away.
    expect(toast.error).toHaveBeenCalledWith('Setup saved, not applied yet', {
      description: 'Applies on restart', duration: Infinity, action: { label: 'Restart Dusk', onAction: restartWithToast },
    });
  });

  describe('a skip that did not reach Dusk', () => {
    const SKIP = 'POST /api/onboarding/complete';
    let there: boolean;
    beforeEach(async () => {
      there = false;
      const skipped = stateDto({ status: 'skipped', shouldAutoStart: false, mobile: { paired: false, nudgeDismissed: false, showPill: true } });
      route({
        'GET /api/health': () => reply({ ok: true }),
        'GET /api/onboarding/state': () => reply({ ok: true, state: stateDto() }),
        'POST /api/onboarding/reset': () => reply({ ok: true, state: stateDto() }),
        [SKIP]: () => (there ? reply({ ok: true, state: skipped, applied: true, applyError: null }) : reply({ ok: false, error: 'Closing' }, 503)),
      });
      await mountController();
      await settle();
      await call(ctl.finish, { outcome: 'skipped', state: null });
      await settle();
    });

    it('shuts setup all the same, and is sent again once Dusk is back, until it arrives', async () => {
      expect(ctl.mode).toBeNull();
      expect(ctl.showPill).toBe(false);
      await comeBack();
      expect(sent(SKIP)).toHaveLength(2);
      there = true;
      await comeBack();
      expect(sent(SKIP)).toEqual([{ skipped: true }, { skipped: true }, { skipped: true }]);
      expect(ctl.showPill).toBe(true);
      await comeBack();
      expect(sent(SKIP)).toHaveLength(3);
    });

    it('is not sent any more once the person started setup again', async () => {
      there = true;
      await call(ctl.restart);
      await settle();
      await comeBack();
      expect(sent(SKIP)).toHaveLength(1);
      expect(ctl.mode).toBe('first-run');
    });
  });

  it('hides the mobile reminder at once and restores it if saving fails', async () => {
    const withPill = stateDto({ shouldAutoStart: false, mobile: { paired: false, nudgeDismissed: false, showPill: true } });
    route({
      'GET /api/onboarding/state': () => reply({ ok: true, state: withPill }),
      'PATCH /api/onboarding/state': () =>
        reply({ ok: true, state: { ...withPill, mobile: { paired: false, nudgeDismissed: true, showPill: false } } }),
    });
    await mountController();
    await settle();
    await call(ctl.dismissPill);
    expect(ctl.showPill).toBe(false);
    await settle();
    expect(sent('PATCH /api/onboarding/state')).toEqual([{ mobileNudgeDismissed: true }]);

    await mountController();
    await settle();
    let release!: (res: Response) => void;
    http.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    await call(ctl.dismissPill);
    expect(ctl.showPill).toBe(false);
    await act(async () => release(reply({ ok: false, error: 'nope' }, 500)));
    await settle();
    expect(ctl.showPill).toBe(true);
    expect(toast.error).toHaveBeenCalledWith('Could not hide the reminder');
  });

  it('runs setup again from Settings', async () => {
    const fresh = stateDto({ status: 'not_started', shouldAutoStart: true, preferences: defaultOnboardingPreferences() });
    route({
      'GET /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'completed', shouldAutoStart: false }) }),
      'POST /api/onboarding/reset': () => reply({ ok: true, state: fresh }),
    });
    await mountController();
    await settle();
    expect(ctl).toMatchObject({ mode: null, fromSettings: false });
    await call(ctl.openPreview);
    expect(ctl).toMatchObject({ mode: 'preview', fromSettings: true });
    await call(ctl.finish, { outcome: 'closed', state: null });
    expect(ctl).toMatchObject({ mode: null, fromSettings: false });
    await call(ctl.restart);
    expect(sent('POST /api/onboarding/reset')).toEqual([{}]);
    expect(ctl).toMatchObject({ mode: 'first-run', fromSettings: true });
    expect(ctl.state).toEqual(fresh);
  });
});

describe('a draft save another window overtook', () => {
  it('sends nothing more when the other window changed every choice the save held', async () => {
    const prefs = defaultOnboardingPreferences();
    const current = stateDto({ status: 'in_progress', version: 3, preferences: { ...prefs, alerts: { ...prefs.alerts, urgentFailures: false } } });
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: false, error: 'Setup was changed in another window.', state: current }, 409),
    });
    let patch: OnboardingStatePatch = { alerts: { urgentFailures: true } };
    let version = 2;
    const saved = await onboardingApi.patchState(() => ({ ...patch, expectedVersion: version }), {
      // The flow takes the other window's newer choices out of the patch, and here nothing is left.
      onConflict: (state) => {
        patch = {};
        version = state.version;
      },
    });
    expect(sent('PATCH /api/onboarding/state')).toEqual([{ alerts: { urgentFailures: true }, expectedVersion: 2 }]);
    expect(saved).toEqual(current);
  });
});
