import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import { restartWithToast } from '@/components/restart/restart-toast';
import { ConnectorsStep } from '../ConnectorsStep';
import { ConnectT3Step } from '../ConnectT3Step';
import { ImportPreviewStep } from '../ImportPreviewStep';
import { CONNECTING_GAVE_UP, CONNECTING_RESCAN_FOR_MS, CONNECTING_RESCAN_MS, OnboardingFlow, REVEAL_HOLD_MS, SAVE_DELAY_MS, UNPAIRED_NOTE } from '../OnboardingFlow';
import { onboardingApi } from '../onboarding-api';
import {
  defaultOnboardingPreferences,
  type OnboardingFinish,
  type OnboardingMode,
  type OnboardingStateDto,
  type OnboardingStatePatch,
} from '../onboarding-types';
import { useOnboardingSources } from '../live-sources';
import { QuietHoursMobileStep } from '../QuietHoursMobileStep';
import { SampleInboxStep } from '../SampleInboxStep';
import { useOnboardingController, type OnboardingController } from '../useOnboardingController';
import { scanResult, stateDto } from './fixtures';
import { byAttr, byType, call, click, mount, press, reply, settle, stubWindow, target, unmountAll, type Mounted } from './harness';

const http = vi.fn<typeof fetch>();
let win: ReturnType<typeof stubWindow>;

type Handler = (body: Record<string, unknown> | undefined) => Response | Promise<Response>;

function route(handlers: Record<string, Handler>) {
  http.mockImplementation(async (url, init) => {
    const name = `${init?.method ?? 'GET'} ${String(url)}`;
    const handler = handlers[name];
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
  const completed = stateDto({ status: 'completed', shouldAutoStart: false, currentStep: 5 });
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
    mount(() => OnboardingFlow({ mode, state, dark: false, onToggleTheme, onDone: (r) => done.push(r) }));

  const step = (flow: Mounted) => byAttr(flow.view(), 'data-onb-step')['data-onb-step'];

  it('walks a first run through all five screens and commits every choice once', async () => {
    vi.useFakeTimers();
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto(), dark: false, onToggleTheme, onDone: (r) => done.push(r),
      thisDevice: { name: 'build-host', status: 'online' },
    }));
    expect(flow.markup()).toContain('1 of 5');
    expect(flow.markup()).toContain('Sample inbox');

    await call(byType(flow.view(), SampleInboxStep).onContinue);
    expect(step(flow)).toBe(2);
    // With this device paired, the scan starts on the connect screen and asks for raw workspaces.
    expect(sent('POST /api/onboarding/scan-preview')).toEqual([{ workspaceOverrides: [], refresh: false }]);
    await settle();

    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    // One draft save: the step and the smart default together.
    expect(sent('PATCH /api/onboarding/state')).toEqual([
      // A preselection is not agreed to, so it carries no consent.
      { currentStep: 2, maintenanceModel: scanResult().maintenance.smartDefault, maintenanceConsent: null, expectedVersion: 1 },
    ]);

    await call(byType(flow.view(), ConnectT3Step).onContinue);
    const importStep = byType(flow.view(), ImportPreviewStep);
    expect(importStep.scan).toMatchObject({ status: 'ready' });
    await call(importStep.onPrefsChange, { workspaceOverrides: [{ clusterId: 'ws:design-system', mergeInto: 'ws:payments-api' }] });
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    expect(flow.markup()).toContain('5 of 5');

    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    const [commit] = sent('POST /api/onboarding/complete');
    expect(commit).toEqual({
      preferences: {
        maintenanceModel: scanResult().maintenance.smartDefault,
        // The plan and the sentence on what tidying sends were on screen when Import was pressed, under
        // the T3 profile the scan read.
        maintenanceConsent: { plan: scanResult().maintenance.smartDefault, profile: 'env-A' },
        quietHours: { enabled: true, start: '22:00', end: '08:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        alerts: { humanBlockingAsks: true, urgentFailures: true, routineAgentTurnsMuted: true },
        workspaceOverrides: [{ clusterId: 'ws:design-system', mergeInto: 'ws:payments-api' }],
      },
      expectedVersion: 1,
    });
    expect(done).toEqual([{ outcome: 'completed', state: completed, applied: true, applyError: null }]);

    // Draft saves still waiting are dropped: the commit already carried them.
    const before = sent('PATCH /api/onboarding/state').length;
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS * 4));
    expect(sent('PATCH /api/onboarding/state')).toHaveLength(before);
  });

  it('records no consent when the plan was not on screen as the person left the import step', async () => {
    vi.useFakeTimers();
    let release!: (res: Response) => void;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      // The scan is still reading when the person presses Continue on the import step.
      'POST /api/onboarding/scan-preview': () => new Promise<Response>((resolve) => { release = resolve; }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto(), dark: false, onToggleTheme, onDone: (r) => done.push(r),
      thisDevice: { name: 'build-host', status: 'online' },
    }));
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect((byType(flow.view(), ImportPreviewStep).scan as { status: string }).status).not.toBe('ready');
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(4);
    // The plan arrives later and is preselected, but nobody saw it next to what tidying sends.
    release(reply({ ok: true, preview: scanResult() }));
    await settle();
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    const [commit] = sent('POST /api/onboarding/complete');
    expect(commit.preferences).toMatchObject({ maintenanceModel: scanResult().maintenance.smartDefault, maintenanceConsent: null });
  });

  it('clears consent carried over from an earlier pass when the plan is not on screen this time', async () => {
    vi.useFakeTimers();
    let release!: (res: Response) => void;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => new Promise<Response>((resolve) => { release = resolve; }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const agreed = { ...stateDto().preferences, maintenanceModel: scanResult().maintenance.smartDefault, maintenanceConsent: { plan: scanResult().maintenance.smartDefault!, profile: 'env-A' } };
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto({ preferences: agreed }), dark: false, onToggleTheme, onDone: (r) => done.push(r),
      thisDevice: { name: 'build-host', status: 'online' },
    }));
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    release(reply({ ok: true, preview: scanResult() }));
    await settle();
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    const [commit] = sent('POST /api/onboarding/complete');
    expect((commit as { preferences: unknown }).preferences).toMatchObject({ maintenanceConsent: null });
  });

  /** A page whose import foot sits at `top`, in a window `height` tall. */
  function page(height: number) {
    const at = { top: 883 };
    const box = (h: number) => () => ({ top: at.top, bottom: at.top + h, left: 20, right: 600, width: 580, height: h });
    const sends = { getBoundingClientRect: box(40), parentElement: null, closest: () => foot };
    const button = { getBoundingClientRect: () => ({ ...box(40)(), top: at.top + 48, bottom: at.top + 88 }), parentElement: null, focus: vi.fn() };
    const foot = { scrollIntoView: vi.fn() };
    vi.stubGlobal('document', { querySelector: (sel: string) => (sel === '[data-onb-tidy-sends]' ? sends : sel === '[data-onb-continue]' ? button : null) });
    Object.assign(win, { innerHeight: height, innerWidth: 700 });
    return { at, button, foot };
  }

  it('Enter on step 3 first brings the plan and the sentence into view, and only then imports', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto(), dark: false, onToggleTheme, onDone: (r) => done.push(r),
      thisDevice: { name: 'build-host', status: 'online' },
    }));
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    // The foot starts 883 pixels down in a window 600 tall: nothing is recorded and the step stays.
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(3);
    expect(view.foot.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(view.button.focus).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(sent('PATCH /api/onboarding/state').some((body) => body.maintenanceConsent)).toBe(false);
    // Now in view: the same key imports, with consent to the plan on screen.
    view.at.top = 400;
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(4);
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    const [commit] = sent('POST /api/onboarding/complete');
    expect((commit as { preferences: unknown }).preferences).toMatchObject({ maintenanceConsent: { profile: 'env-A' } });
  });

  it('where the window can never show the sentence and Import together, the press after the reveal imports', async () => {
    vi.useFakeTimers();
    // A window 30 pixels tall: scrolling cannot fit the foot, so the first press reveals and the next goes on.
    const view = page(30);
    view.at.top = 0;
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto(), dark: false, onToggleTheme, onDone: (r) => done.push(r),
      thisDevice: { name: 'build-host', status: 'online' },
    }));
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(3);
    expect(view.foot.scrollIntoView).toHaveBeenCalledTimes(1);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(4);
  });

  async function toImport(flow: Mounted) {
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
  }
  /** Long enough on step 3 for the plan to count as seen. */
  const look = () => act(async () => vi.advanceTimersByTime(REVEAL_HOLD_MS));
  const mountRun = () => mount(() => OnboardingFlow({
    mode: 'first-run', state: stateDto(), dark: false, onToggleTheme, onDone: (r) => done.push(r),
    thisDevice: { name: 'build-host', status: 'online' },
  }));

  it('ignores Enter held down, on the page and on a focused button, so one press moves one step at most', async () => {
    vi.useFakeTimers();
    const view = page(600);
    view.at.top = 400;
    const flow = await mountRun();
    await toImport(flow);
    await look();
    expect(await press(win, 'keydown', { key: 'Enter', repeat: true, target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    // On a focused Import button a repeat would click it: it is cancelled too.
    expect(await press(win, 'keydown', { key: 'Enter', repeat: true, target: target('button') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    // A fresh press still moves one step.
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(step(flow)).toBe(4);
    expect(await press(win, 'keydown', { key: 'Enter', repeat: true, target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
  });

  it('after a reveal, Enter on step 3 waits 600 ms, so the plan is on screen before it can be agreed to', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mountRun();
    await toImport(flow);
    await look();
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(view.foot.scrollIntoView).toHaveBeenCalledTimes(1);
    view.at.top = 400;
    // A second press 55 ms later, on the Import button that now has focus, does nothing.
    await act(async () => vi.advanceTimersByTime(55));
    expect(await press(win, 'keydown', { key: 'Enter', target: target('button') })).toEqual({ prevented: true });
    await act(async () => vi.advanceTimersByTime(400));
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    await act(async () => vi.advanceTimersByTime(200));
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(step(flow)).toBe(4);
  });

  it('Enter right as step 3 opens with the plan in view waits too, as after a reveal', async () => {
    vi.useFakeTimers();
    const view = page(600);
    view.at.top = 400;
    const flow = await mountRun();
    await toImport(flow);
    // A quick second Enter from step 2 lands here a moment after the plan appeared.
    await act(async () => vi.advanceTimersByTime(55));
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    await look();
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(step(flow)).toBe(4);
  });

  it('after a slow scan, Enter 20 or 60 ms after the plan renders is refused, and a press a second later imports', async () => {
    for (const at of [20, 60]) {
      vi.useFakeTimers();
      const view = page(860);
      view.at.top = 400;
      let release!: (res: Response) => void;
      route({
        'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
        'POST /api/onboarding/scan-preview': () => new Promise<Response>((resolve) => { release = resolve; }),
        'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
      });
      const flow = await mountRun();
      await toImport(flow);
      await act(async () => vi.advanceTimersByTime(2000));
      release(reply({ ok: true, preview: scanResult() }));
      await settle();
      await act(async () => vi.advanceTimersByTime(at));
      expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
      expect(step(flow)).toBe(3);
      await act(async () => vi.advanceTimersByTime(1000));
      await press(win, 'keydown', { key: 'Enter', target: target('none') });
      expect(step(flow)).toBe(4);
      await flow.unmount();
      http.mockReset();
      vi.useRealTimers();
    }
  });

  it('a plan changed on step 3 must be on screen for the full wait before Enter agrees to it', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toImport(flow);
    await look();
    const other = scanResult().maintenance.candidates.find((c) => c.providerInstanceId !== scanResult().maintenance.smartDefault!.providerInstanceId)!;
    await call(byType(flow.view(), ImportPreviewStep).onPrefsChange, {
      maintenanceModel: { providerInstanceId: other.providerInstanceId, model: other.recommendedModel, effort: other.recommendedEffort },
    });
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    await look();
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(step(flow)).toBe(4);
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    const [commit] = sent('POST /api/onboarding/complete');
    expect((commit as { preferences: { maintenanceConsent: { plan: { providerInstanceId: string } } } }).preferences.maintenanceConsent.plan.providerInstanceId)
      .toBe(other.providerInstanceId);
  });

  it('coming back to step 3 starts the wait again, so a quick second Enter from step 2 does not import', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toImport(flow);
    await look();
    await call(byType(flow.view(), ImportPreviewStep).onBack);
    expect(step(flow)).toBe(2);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(step(flow)).toBe(3);
    await act(async () => vi.advanceTimersByTime(55));
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    await look();
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(step(flow)).toBe(4);
  });

  it('a rescan on step 3 starts the wait again once the plan is back', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun();
    await toImport(flow);
    await look();
    await call(byType(flow.view(), ImportPreviewStep).onRescan);
    await settle();
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    await look();
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(step(flow)).toBe(4);
  });

  it('with the plan off screen, Enter in a field or on another control is left to it and does not scroll', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mountRun();
    await toImport(flow);
    await look();
    expect(await press(win, 'keydown', { key: 'Enter', target: target('input') })).toEqual({ prevented: false });
    expect(view.foot.scrollIntoView).not.toHaveBeenCalled();
    expect(view.button.focus).not.toHaveBeenCalled();
    expect(step(flow)).toBe(3);
  });

  it('Enter while the plan is not on the page yet records nothing, so the wait starts once it is', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const shown = document.querySelector;
    // Step 2 still animating out: the import foot is not on the page.
    vi.stubGlobal('document', { querySelector: () => null });
    const flow = await mountRun();
    await toImport(flow);
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    await act(async () => vi.advanceTimersByTime(REVEAL_HOLD_MS + 10));
    // The foot arrives in view: the press right then does not count the time it was missing.
    vi.stubGlobal('document', { querySelector: shown });
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(3);
    expect(view.foot.scrollIntoView).not.toHaveBeenCalled();
    await look();
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(step(flow)).toBe(4);
  });

  it('a click right after a reveal is not held back', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mountRun();
    await toImport(flow);
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    view.at.top = 400;
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(4);
  });

  it('with no plan on offer, Enter moves on at once and records nothing', async () => {
    vi.useFakeTimers();
    const view = page(600);
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult({ maintenance: { candidates: [], smartDefault: null, reason: 'None', profile: 'env-A' } }) }),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto(), dark: false, onToggleTheme, onDone: (r) => done.push(r),
      thisDevice: { name: 'build-host', status: 'online' },
    }));
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(4);
    expect(view.foot.scrollIntoView).not.toHaveBeenCalled();
  });

  it('replays without saving anything', async () => {
    vi.useFakeTimers();
    const flow = await mountFlow('preview', stateDto({ status: 'completed', shouldAutoStart: false }));
    expect(flow.markup()).toContain('Preview');
    for (const screen of [SampleInboxStep, ConnectT3Step, ImportPreviewStep, ConnectorsStep]) {
      await settle();
      await call(byType(flow.view(), screen).onContinue);
    }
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
    const saved = stateDto({ status: 'in_progress', currentStep: 4 });
    const resumed = await mountFlow('first-run', saved);
    expect(resumed.markup()).toContain('4 of 5');
    const replay = await mountFlow('preview', saved);
    expect(replay.markup()).toContain('1 of 5');
  });

  it('keeps the operator on the last screen when the save fails, then retries', async () => {
    let fail = true;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto() }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult() }),
      'POST /api/onboarding/complete': () =>
        fail ? reply({ ok: false, error: 'Database is locked' }, 500) : reply({ ok: true, state: completed, applied: false, applyError: 'later' }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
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
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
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

    await act(async () => save.release(reply({ ok: true, state: stateDto({ status: 'in_progress', currentStep: 5, version: 2 }) })));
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
          : reply({ ok: true, state: stateDto({ status: 'in_progress', currentStep: 5, version: 8 }) });
      },
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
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
      status: 'in_progress', currentStep: 5, version: 7,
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
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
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
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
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
      status: 'in_progress', currentStep: 5, version: 5,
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
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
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
      status: 'in_progress', currentStep: 5, version: 7,
      preferences: { ...prefs, quietHours: { ...prefs.quietHours, start: '20:00' } },
    });
    const save = hold();
    let patches = 0;
    route({
      'PATCH /api/onboarding/state': () => (++patches === 1 ? save.response : reply({ ok: true, state: { ...theirs, version: 8 } })),
      'POST /api/onboarding/complete': () => reply({ ok: true, state: completed, applied: true, applyError: null }),
    });
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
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

  it('shows the map\'s choices again when the operator comes back to the connect screen', async () => {
    const flow = await mount(() => {
      const sources = useOnboardingSources('first-run');
      return OnboardingFlow({
        mode: 'first-run',
        state: stateDto({ status: 'in_progress', currentStep: 2 }),
        dark: false,
        onToggleTheme,
        onDone: (r) => done.push(r),
        environmentSelection: sources.selection,
        onEnvironmentsChange: sources.onEnvironmentsChange,
      });
    });
    await settle();
    const choice = { routes: { 'env-build': 'lan' as const }, excluded: ['env-lab'] };
    await call(byType(flow.view(), ConnectT3Step).onEnvironmentsChange!, choice);
    expect(byType(flow.view(), ConnectT3Step).selection).toEqual(choice);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(step(flow)).toBe(3);
    await call(byType(flow.view(), ImportPreviewStep).onBack);
    expect(step(flow)).toBe(2);
    expect(byType(flow.view(), ConnectT3Step).selection).toEqual(choice);
  });

  const atConnect = (extra: Partial<Parameters<typeof OnboardingFlow>[0]> = {}) =>
    mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto({ status: 'in_progress', currentStep: 2 }), dark: false, onToggleTheme,
      onDone: (r) => done.push(r), thisDevice: null, ...extra,
    }));

  it('pairs this device when a first run leaves the connect screen, and goes on without it after one failure', async () => {
    const onConnectLocal = vi.fn(async () => { throw new Error('The t3 command was not found.'); });
    const flow = await atConnect({ onConnectLocal });
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
    expect(step(flow)).toBe(2);
    expect(flow.markup()).toContain('<span>The t3 command was not found.</span>');
    expect(flow.markup()).toContain('Continue without pairing');
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    expect(step(flow)).toBe(3);
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
    // The screens after it say plainly that this device is not paired.
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(4);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
  });

  it('goes on without pairing when T3 is not set up, and Try again checks T3 before pairing', async () => {
    const missing = { localT3Detected: false, hostLabel: 'build-host', t3: 'not_installed' as const };
    let environment: ReturnType<typeof stateDto>['environment'] = missing;
    route({
      'GET /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress', currentStep: 2, environment }) }),
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => reply({ ok: true, preview: scanResult() }),
    });
    const onConnectLocal = vi.fn(async () => 'Connected build-host.');
    const state = stateDto({ status: 'in_progress', currentStep: 2, environment: missing });
    const flow = await atConnect({ onConnectLocal, state });
    await settle();
    expect(flow.markup()).toContain('Continue without pairing');
    // Try again reads T3's state: still missing, so nothing pairs and the screen stays.
    await call(byType(flow.view(), ConnectT3Step).onRetryConnect);
    await settle();
    expect(onConnectLocal).not.toHaveBeenCalled();
    expect(step(flow)).toBe(2);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    expect(onConnectLocal).not.toHaveBeenCalled();
    expect(step(flow)).toBe(3);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
    // The newcomer opens T3, comes back and presses Try again: this time it pairs.
    await call(byType(flow.view(), ImportPreviewStep).onBack);
    environment = { localT3Detected: true, hostLabel: 'build-host', t3: 'ready' };
    await call(byType(flow.view(), ConnectT3Step).onRetryConnect);
    await settle();
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
    expect(step(flow)).toBe(3);
  });

  it('pairs again from Try again once T3 is started, after a pairing failed', async () => {
    const onConnectLocal = vi.fn()
      .mockRejectedValueOnce(new Error('Start T3 on this device and try again.'))
      .mockResolvedValueOnce('Connected build-host.');
    const flow = await atConnect({ onConnectLocal });
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    expect(step(flow)).toBe(2);
    expect(flow.markup()).toContain('data-onb-local-retry');
    // The operator starts T3, then presses Try again.
    await call(byType(flow.view(), ConnectT3Step).onRetryConnect);
    await settle();
    expect(onConnectLocal).toHaveBeenCalledTimes(2);
    expect(step(flow)).toBe(3);
    expect(byType(flow.view(), ImportPreviewStep)).toBeTruthy();
  });

  it('pairs again on a later visit to the connect screen after going on without this device', async () => {
    const onConnectLocal = vi.fn()
      .mockRejectedValueOnce(new Error('Start T3 on this device and try again.'))
      .mockResolvedValueOnce('Connected build-host.');
    const flow = await atConnect({ onConnectLocal });
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    expect(step(flow)).toBe(3);
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
    await call(byType(flow.view(), ImportPreviewStep).onBack);
    expect(step(flow)).toBe(2);
    expect(flow.markup()).not.toContain('data-onb-local-connect');
    expect(byType(flow.view(), ConnectT3Step).localConnect).toEqual({ status: 'idle' });
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    await settle();
    expect(onConnectLocal).toHaveBeenCalledTimes(2);
    expect(step(flow)).toBe(3);
  });

  it('pairs this device from the step dashes too, after going on without it once', async () => {
    const onConnectLocal = vi.fn()
      .mockRejectedValueOnce(new Error('Start T3 on this device and try again.'))
      .mockResolvedValueOnce('Connected build-host.');
    const flow = await atConnect({ onConnectLocal });
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await settle();
    expect(step(flow)).toBe(3);
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
    // The operator starts T3, then visits the connect screen and the import screen by their dashes.
    await click(byAttr(flow.view(), 'data-onb-dash', 2));
    expect(step(flow)).toBe(2);
    const reads = sent('POST /api/onboarding/scan-preview').length;
    await click(byAttr(flow.view(), 'data-onb-dash', 3));
    await settle();
    expect(onConnectLocal).toHaveBeenCalledTimes(2);
    expect(step(flow)).toBe(3);
    // A pairing reads T3 again, so the sample read before it does not stay.
    expect(sent('POST /api/onboarding/scan-preview').slice(reads)).toContainEqual({ workspaceOverrides: [], refresh: true });
  });

  it('stays where the operator went when a pairing finishes after they pressed Back', async () => {
    let finish!: () => void;
    const onConnectLocal = vi.fn(() => new Promise<string>((resolve) => { finish = () => resolve('Connected build-host.'); }));
    const flow = await atConnect({ onConnectLocal });
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(byType(flow.view(), ConnectT3Step).localConnect).toEqual({ status: 'connecting' });
    await call(byType(flow.view(), ConnectT3Step).onBack);
    expect(step(flow)).toBe(1);
    await act(async () => finish());
    await settle();
    expect(step(flow)).toBe(1);
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
  });

  it('pairs this device on Enter too, then moves on', async () => {
    let finish!: () => void;
    const onConnectLocal = vi.fn(() => new Promise<string>((resolve) => { finish = () => resolve('Connected build-host.'); }));
    const flow = await atConnect({ onConnectLocal });
    await settle();
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(byType(flow.view(), ConnectT3Step).localConnect).toEqual({ status: 'connecting' });
    // A second press while it connects starts nothing more.
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await settle();
    expect(step(flow)).toBe(3);
  });

  it('pairs nothing when this device is already in Connections, when T3 was not found, or in a replay', async () => {
    const onConnectLocal = vi.fn(async () => 'Connected.');
    const listed = await atConnect({ onConnectLocal, thisDevice: { name: 'build-host', status: 'online' } });
    await call(byType(listed.view(), ConnectT3Step).onContinue);
    expect(step(listed)).toBe(3);
    const missing = await atConnect({
      onConnectLocal,
      state: stateDto({ status: 'in_progress', currentStep: 2, environment: { localT3Detected: false, hostLabel: 'x' } }),
    });
    await call(byType(missing.view(), ConnectT3Step).onContinue);
    expect(step(missing)).toBe(3);
    // A replay starts on the first screen.
    const replay = await atConnect({ onConnectLocal, mode: 'preview' });
    await call(byType(replay.view(), SampleInboxStep).onContinue);
    await call(byType(replay.view(), ConnectT3Step).onContinue);
    expect(step(replay)).toBe(3);
    expect(onConnectLocal).not.toHaveBeenCalled();
  });

  it('reads T3 in a first run only once something is paired, so a fresh T3 does not show the sample', async () => {
    const scans = () => sent('POST /api/onboarding/scan-preview');
    const onConnectLocal = vi.fn(async () => 'Connected build-host.');
    const local = await atConnect({ onConnectLocal });
    await settle();
    expect(scans()).toEqual([]);
    await call(byType(local.view(), ConnectT3Step).onContinue);
    await settle();
    expect(onConnectLocal).toHaveBeenCalledTimes(1);
    expect(step(local)).toBe(3);
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: true }]);
    expect(byType(local.view(), ImportPreviewStep).scan).toMatchObject({ status: 'ready' });
    await unmountAll();
    http.mockClear();

    // A machine paired on the connect screen, by link or by signing in, reads T3 again.
    const onDirectPair = vi.fn(async () => 'Paired build-box.');
    const onSignInT3Connect = vi.fn(async () => 'Paired render-box.');
    const paired = await atConnect({ onDirectPair, onSignInT3Connect });
    await settle();
    expect(scans()).toEqual([]);
    await call(byType(paired.view(), ConnectT3Step).onDirectPair!, { kind: 'link', value: 'https://t3.example/pair#token=x' });
    await settle();
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: true }]);
    const session = { onPrompt: () => {}, signal: new AbortController().signal };
    await call(byType(paired.view(), ConnectT3Step).onSignInT3Connect!, session);
    await settle();
    expect(onSignInT3Connect).toHaveBeenCalledWith(session);
    expect(scans()).toHaveLength(2);
    expect(scans()[1]).toEqual({ workspaceOverrides: [], refresh: true });
    await unmountAll();
    http.mockClear();

    // A pairing that fails reads nothing, and going on unpaired reads T3 on the import screen.
    const failing = await atConnect({
      onDirectPair: vi.fn(async () => { throw new Error('That link has expired.'); }),
      state: stateDto({ status: 'in_progress', currentStep: 2, environment: { localT3Detected: false, hostLabel: 'x' } }),
    });
    await settle();
    const pair = byType(failing.view(), ConnectT3Step).onDirectPair as (request: unknown) => Promise<unknown>;
    await expect(pair({ kind: 'link', value: 'https://t3.example/pair#token=x' })).rejects.toThrow('That link has expired.');
    await settle();
    expect(scans()).toEqual([]);
    await call(byType(failing.view(), ConnectT3Step).onContinue);
    await settle();
    expect(step(failing)).toBe(3);
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: false }]);
  });

  it('reads T3 again quietly while a paired machine is still sending its threads, and shows them once they arrive', async () => {
    vi.useFakeTimers();
    const waiting = scanResult({
      connecting: true, clusters: [], totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
      notes: ['T3 is paired and still sending its threads. This preview updates when they arrive.'],
    });
    const second = hold();
    const answers: (() => Response | Promise<Response>)[] = [() => reply({ ok: true, preview: waiting }), () => second.response];
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => (answers.shift() ?? (() => reply({ ok: true, preview: scanResult() })))(),
    });
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto({ status: 'in_progress', currentStep: 3 }), dark: false, onToggleTheme,
      onDone: (r) => done.push(r), thisDevice: { name: 'build-host', status: 'online' },
    }));
    await settle();
    const scans = () => sent('POST /api/onboarding/scan-preview');
    const preview = () => byType(flow.view(), ImportPreviewStep);
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: false }]);
    expect(preview().scan).toMatchObject({ status: 'ready', result: { connecting: true } });
    // The counts wait for the machine: no sample, no zeros, only the note.
    expect(flow.markup()).toContain('Scanning T3');
    expect(flow.markup()).toContain('still sending its threads');
    expect(flow.markup()).not.toContain('You opened');

    await act(async () => vi.advanceTimersByTime(CONNECTING_RESCAN_MS));
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: false }, { workspaceOverrides: [], refresh: true }]);
    // The read is quiet: the screen keeps the note until the answer comes.
    expect(preview().scan).toMatchObject({ status: 'ready', result: { connecting: true } });
    second.release(reply({ ok: true, preview: scanResult() }));
    await settle();
    const scan = preview().scan as { status: string; result: { connecting?: boolean } | null };
    expect(scan.status).toBe('ready');
    expect(scan.result?.connecting).toBeUndefined();
    expect(flow.markup()).toContain('Payments API');
    expect(flow.markup()).not.toContain('Scanning T3');
    // Once the threads are in, nothing more is read on its own.
    await act(async () => vi.advanceTimersByTime(CONNECTING_RESCAN_MS * 5));
    expect(scans()).toHaveLength(2);
  });

  it('reads again for one minute of waiting however slow each read is, then says so and offers the scan, and reads nothing while the import screen is closed', async () => {
    vi.useFakeTimers();
    const waiting = scanResult({
      connecting: true, clusters: [], totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
      notes: ['T3 is paired and still sending its threads. This preview updates when they arrive.'],
    });
    // The server holds each read up to four seconds while the machine connects.
    const slow = () => new Promise<Response>((resolve) => setTimeout(() => resolve(reply({ ok: true, preview: waiting })), 4_000));
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': slow,
    });
    const flow = await mount(() => OnboardingFlow({
      mode: 'first-run', state: stateDto({ status: 'in_progress', currentStep: 3 }), dark: false, onToggleTheme,
      onDone: (r) => done.push(r), thisDevice: { name: 'build-host', status: 'online' },
    }));
    const scans = () => sent('POST /api/onboarding/scan-preview').length;
    const preview = () => byType(flow.view(), ImportPreviewStep);
    const wait = async (ms: number) => {
      for (let t = 0; t < ms; t += 500) await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    };
    await wait(4_000);
    expect(preview().scan).toMatchObject({ status: 'ready', result: { connecting: true } });
    // While the machine connects, the header claims no count either.
    expect(flow.markup()).not.toContain('agent threads left out');

    await wait(CONNECTING_RESCAN_FOR_MS + 10_000);
    // A minute of waiting, not sixty reads: each read here took five seconds, timer included.
    expect(scans()).toBeLessThanOrEqual(Math.ceil(CONNECTING_RESCAN_FOR_MS / (4_000 + CONNECTING_RESCAN_MS)) + 2);
    expect(preview().scan).toEqual({ status: 'error', result: null, error: CONNECTING_GAVE_UP });
    const ended = flow.markup();
    expect(ended).toContain(CONNECTING_GAVE_UP);
    expect(ended).toContain('No threads were read. Nothing is changed.');
    expect(ended).toMatch(/data-onb-retry[^>]*>.*Scan again<\/button>/);
    for (const busy of ['aria-busy="true"', 'Scanning T3', 'still sending', 'Reading your T3 threads']) expect(ended).not.toContain(busy);
    const afterEnd = scans();
    await wait(10_000);
    expect(scans()).toBe(afterEnd);

    // Scan again reads for a new minute, and leaving for the next screen stops it.
    await call(preview().onRescan);
    await wait(4_000);
    expect(preview().scan).toMatchObject({ status: 'ready', result: { connecting: true } });
    // The next read is a second away when the operator leaves: it never goes.
    await call(preview().onContinue);
    expect(step(flow)).toBe(4);
    const atFour = scans();
    await wait(25_000);
    expect(scans()).toBe(atFour);

    // Coming back to a scan still waiting reads again; leaving for the connect screen stops it too.
    await click(byAttr(flow.view(), 'data-onb-dash', 3));
    expect(step(flow)).toBe(3);
    await wait(CONNECTING_RESCAN_MS + 4_000);
    expect(scans()).toBe(atFour + 1);
    await click(byAttr(flow.view(), 'data-onb-dash', 2));
    expect(step(flow)).toBe(2);
    await wait(25_000);
    expect(scans()).toBe(atFour + 1);
  });

  it('saves what was picked on the tools screen before it moves on, and stays there when that fails', async () => {
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 4 }));
    const save = vi.fn(async () => false);
    (byType(flow.view(), ConnectorsStep).saver as { current: unknown }).current = save;
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await press(win, 'keydown', { key: 'Enter' });
    expect(save).toHaveBeenCalledTimes(2);
    expect(step(flow)).toBe(4);
    save.mockResolvedValue(true);
    await press(win, 'keydown', { key: 'Enter' });
    expect(step(flow)).toBe(5);
  });

  it('jumps back through the step dashes but not ahead', async () => {
    const flow = await mountFlow('first-run');
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(byAttr(flow.view(), 'data-onb-dash', 4).disabled).toBe(true);
    await click(byAttr(flow.view(), 'data-onb-dash', 1));
    expect(flow.markup()).toContain('1 of 5');
    await click(byAttr(flow.view(), 'data-onb-dash', 3));
    expect(flow.markup()).toContain('3 of 5');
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
    expect(flow.markup()).toContain('3 of 5');
    // Enter on a button or in a field belongs to that control.
    await press(win, 'keydown', { key: 'Enter', target: target('button') });
    await press(win, 'keydown', { key: 'Enter', target: target('input') });
    expect(flow.markup()).toContain('3 of 5');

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
      demo.dispatch({ type: 'teach' });
      demo.dispatch({ type: 'back' });
    });
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    expect(flow.markup()).toContain('2 of 5');
  });
});

describe('when setup opens', () => {
  let ctl: OnboardingController;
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
    expect(ctl.mode).toBeNull();
    await call(ctl.openPreview);
    expect(ctl.mode).toBe('preview');
    await call(ctl.finish, { outcome: 'closed', state: null });
    await call(ctl.restart);
    expect(sent('POST /api/onboarding/reset')).toEqual([{}]);
    expect(ctl.mode).toBe('first-run');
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
