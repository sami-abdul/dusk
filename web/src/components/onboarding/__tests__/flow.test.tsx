import { act } from 'react';
import { machineClusterId, type ScanMachine } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeStorage } from '@/components/access/__tests__/browser';
import { toast } from '@/components/liquid-glass/glass-toast';
import { restartWithToast } from '@/components/restart/restart-toast';
import { notifyLiveSnapshot } from '@/lib/live-events';
import type { DashboardSnapshot } from '@/lib/types';
import { ConnectorsStep } from '../ConnectorsStep';
import { ConnectT3Step } from '../ConnectT3Step';
import { ImportPreviewStep } from '../ImportPreviewStep';
import { PLAN_SEEN_MS } from '../flow-state';
import { CONNECTING_GAVE_UP, CONNECTING_RESCAN_FOR_MS, CONNECTING_RESCAN_MS, OnboardingFlow, SAVE_DELAY_MS, UNPAIRED_NOTE } from '../OnboardingFlow';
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
import { TidyingStep } from '../TidyingStep';
import { LIST_NOT_READ_AGAIN } from '../../tidying/plans';
import { useOnboardingController, type OnboardingController } from '../useOnboardingController';
import { claudePick, codexPick, scanResult, stateDto } from './fixtures';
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
    mount(() => OnboardingFlow({ mode, state, dark: false, onToggleTheme, onDone: (r) => done.push(r) }));

  const step = (flow: Mounted) => byAttr(flow.view(), 'data-onb-step')['data-onb-step'];

  const mountRun = (state: OnboardingStateDto = stateDto()) => mount(() => OnboardingFlow({
    mode: 'first-run', state, dark: false, onToggleTheme, onDone: (r) => done.push(r),
    thisDevice: { name: 'build-host', status: 'online' },
  }));
  const tidying = (flow: Mounted) => byType(flow.view(), TidyingStep);
  /** From the first screen to the one that asks for a plan. */
  async function toTidying(flow: Mounted) {
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
  }
  /** From the screen after the plan to the end. Returns what was committed. */
  async function finishFrom5(flow: Mounted) {
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    return sent('POST /api/onboarding/complete')[0] as { preferences: Record<string, unknown> };
  }
  const agreedTo = (plan = codexPick, profile = 'env-A') => ({ maintenanceModel: plan, maintenanceConsent: { plan, profile } });
  const agreedState = (currentStep: number, plan = codexPick) =>
    stateDto({ status: 'in_progress', currentStep, preferences: { ...defaultOnboardingPreferences(), ...agreedTo(plan) } });

  it('walks a first run through all six screens and commits every choice once', async () => {
    vi.useFakeTimers();
    const flow = await mountRun();
    expect(flow.markup()).toContain('1 of 6');
    expect(flow.markup()).toContain('Sample inbox');

    await call(byType(flow.view(), SampleInboxStep).onContinue);
    expect(step(flow)).toBe(2);
    // With this device paired, the scan starts on the connect screen and asks for raw workspaces.
    expect(sent('POST /api/onboarding/scan-preview')).toEqual([{ workspaceOverrides: [], refresh: false }]);
    await settle();

    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    // The scan picks no plan for the person, so only the step is saved.
    expect(sent('PATCH /api/onboarding/state')).toEqual([{ currentStep: 2, expectedVersion: 1 }]);

    await call(byType(flow.view(), ConnectT3Step).onContinue);
    const importStep = byType(flow.view(), ImportPreviewStep);
    expect(importStep.scan).toMatchObject({ status: 'ready' });
    await call(importStep.onPrefsChange, { workspaceOverrides: [{ clusterId: 'ws:design-system', mergeInto: 'ws:payments-api' }] });
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(step(flow)).toBe(4);

    // Picking a card is no agreement: it saves nothing and does not move on.
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    const saves = sent('PATCH /api/onboarding/state').length;
    await call(tidying(flow).onPick, codexPick);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(step(flow)).toBe(4);
    expect(sent('PATCH /api/onboarding/state')).toHaveLength(saves);
    // The button is: the plan, the agreement to it and the next step leave in one save.
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(5);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(sent('PATCH /api/onboarding/state').slice(saves)).toEqual([{ currentStep: 5, ...agreedTo(), expectedVersion: 1 }]);

    await call(byType(flow.view(), ConnectorsStep).onContinue);
    expect(flow.markup()).toContain('6 of 6');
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

  it('does not pass the tidying step until a plan is picked, by its button, by Enter or by a dash', async () => {
    vi.useFakeTimers();
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(4);
    await act(async () => vi.advanceTimersByTime(PLAN_SEEN_MS));
    expect(await press(win, 'keydown', { key: 'Enter', target: target('none') })).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
    for (const n of [5, 6]) expect(byAttr(flow.view(), 'data-onb-dash', n).disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    expect(sent('PATCH /api/onboarding/state').some((body) => 'maintenanceModel' in body || 'maintenanceConsent' in body)).toBe(false);
  });

  it('a double-click moves one screen, so the second click on Import never skips the plan', async () => {
    const flow = await mountRun();
    // A screen keeps its buttons while it animates out, so the second click lands on the old one.
    const sample = byType(flow.view(), SampleInboxStep).onContinue;
    await call(sample);
    await call(sample);
    expect(step(flow)).toBe(2);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    const importing = byType(flow.view(), ImportPreviewStep).onContinue;
    await call(importing);
    await call(importing);
    expect(step(flow)).toBe(4);
    await call(tidying(flow).onPick, codexPick);
    const agreeing = tidying(flow).onContinue;
    await call(agreeing);
    await call(agreeing);
    expect(step(flow)).toBe(5);
    const back = byType(flow.view(), ConnectorsStep).onBack;
    await call(back);
    await call(back);
    expect(step(flow)).toBe(4);
    // Nor does the last screen's button finish setup for someone who has just gone back from it.
    await call(tidying(flow).onContinue);
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    const last = byType(flow.view(), QuietHoursMobileStep);
    await call(last.onBack);
    await call(last.onFinish);
    await settle();
    expect(step(flow)).toBe(5);
    expect(sent('POST /api/onboarding/complete')).toEqual([]);
    expect(done).toEqual([]);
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
    expect(step(flow)).toBe(5);
    // The dashes lead back and forth again, since the step was answered.
    await click(byAttr(flow.view(), 'data-onb-dash', 4));
    await click(byAttr(flow.view(), 'data-onb-dash', 5));
    expect(step(flow)).toBe(5);
    expect((await finishFrom5(flow)).preferences).toMatchObject({ maintenanceModel: null, maintenanceConsent: null });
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
      expect(step(flow)).toBe(5);
      expect((await finishFrom5(flow)).preferences).toMatchObject(kept ? agreedTo() : { maintenanceModel: null, maintenanceConsent: null });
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
    await click(byAttr(later.view(), 'data-onb-dash', 4));
    expect(later.markup()).toContain('Tidy with Codex');
    await click(byAttr(later.view(), 'data-onb-dash', 6));
    expect(step(later)).toBe(6);
  });

  it('a card picked after going back keeps the dashes shut until its button is pressed', async () => {
    const flow = await mountRun(agreedState(6));
    await settle();
    await click(byAttr(flow.view(), 'data-onb-dash', 4));
    await call(tidying(flow).onPick, claudePick);
    expect(byAttr(flow.view(), 'data-onb-dash', 6).disabled).toBe(true);
    await call(tidying(flow).onContinue);
    expect((await finishFrom5(flow)).preferences).toMatchObject(agreedTo(claudePick));
  });

  it('reads the plans again as the step opens when the last read failed, and asks T3 again only when told to', async () => {
    let fail = true;
    route({
      'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
      'POST /api/onboarding/scan-preview': () => (fail ? reply({ ok: false, error: 'down' }, 500) : reply({ ok: true, preview: scanResult() })),
    });
    const flow = await mountRun();
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(byType(flow.view(), ImportPreviewStep).scan).toMatchObject({ status: 'error' });
    fail = false;
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    await settle();
    expect(flow.markup()).toContain('Pick a plan first');
    const scans = () => sent('POST /api/onboarding/scan-preview');
    expect(scans().some((body) => body.freshPlans)).toBe(false);
    // "Check again" is the person's word that something changed in T3.
    await call(tidying(flow).onCheckAgain);
    await settle();
    expect(scans().at(-1)).toEqual({ workspaceOverrides: [], refresh: true, freshPlans: true });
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
    expect(step(flow)).toBe(5);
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
    expect(step(flow)).toBe(5);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    // The first plan saved stands, so this window's is not sent again, and the person sees which counts.
    expect(step(flow)).toBe(4);
    expect(flow.markup()).toContain('You picked Claude in another window.');
    expect(flow.markup()).toContain('Tidy with Claude');
    expect(sent('PATCH /api/onboarding/state')).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(SAVE_DELAY_MS));
    await settle();
    expect(sent('PATCH /api/onboarding/state').slice(1)).toEqual([{ currentStep: 4, expectedVersion: 7 }]);
    // Pressing the button for the other card now replaces it, on top of that save.
    await call(tidying(flow).onPick, codexPick);
    expect(flow.markup()).toContain('Press the button below to use Codex instead.');
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(5);
    expect((await finishFrom5(flow)).preferences).toMatchObject(agreedTo());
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
    expect(step(flow)).toBe(4);
    expect(flow.markup()).toContain('You picked Claude in another window.');
    refuse = false;
    await call(tidying(flow).onContinue);
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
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
    expect(step(flow)).toBe(4);
    expect(flow.markup()).toContain('You picked Claude in another window.');
    // The step answers, and setup finishes with that plan and the choice made here.
    await call(tidying(flow).onContinue);
    const finished = await finishFrom5(flow);
    expect(finished.preferences).toMatchObject({ ...agreedTo(claudePick), alerts: { urgentFailures: false } });
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  /** A page whose tidying foot sits at `top`, in a window `height` tall. */
  function page(height: number) {
    const at = { top: 883 };
    const box = (h: number) => () => ({ top: at.top, bottom: at.top + h, left: 20, right: 600, width: 580, height: h });
    const sentence = { getBoundingClientRect: box(40), parentElement: null, closest: () => foot };
    const button = { getBoundingClientRect: () => ({ ...box(40)(), top: at.top + 48, bottom: at.top + 88 }), parentElement: null, focus: vi.fn() };
    const foot = { scrollIntoView: vi.fn() };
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
    expect(view.foot.scrollIntoView).not.toHaveBeenCalled();
    await call(tidying(flow).onPick, codexPick);
    // The foot starts 883 pixels down in a window 600 tall: nothing is recorded and the step stays.
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(4);
    expect(view.foot.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(view.button.focus).toHaveBeenCalledTimes(1);
    await wait(SAVE_DELAY_MS);
    expect(sent('PATCH /api/onboarding/state').some((body) => body.maintenanceConsent)).toBe(false);
    // Now in view: the same press agrees to the plan on screen.
    view.at.top = 400;
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(5);
    expect((await finishFrom5(flow)).preferences).toMatchObject(agreedTo());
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
    expect(step(flow)).toBe(4);
    expect(view.foot.scrollIntoView).toHaveBeenCalledTimes(1);
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(5);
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
    expect(step(flow)).toBe(4);
    // On the focused main button a repeat would click it: it is cancelled too.
    expect(await enter('main', true)).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
    // A fresh press still moves one step.
    await enter();
    expect(step(flow)).toBe(5);
    expect(await enter('none', true)).toEqual({ prevented: true });
    expect(step(flow)).toBe(5);
  });

  it('after a reveal, Enter waits 600 ms, so the plan is on screen before it can be agreed to', async () => {
    vi.useFakeTimers();
    const view = page(600);
    const flow = await mountRun();
    await toTidying(flow);
    await call(tidying(flow).onPick, codexPick);
    await look();
    await enter();
    expect(view.foot.scrollIntoView).toHaveBeenCalledTimes(1);
    view.at.top = 400;
    // A second press 55 ms later, on the main button that now has focus, does nothing.
    await wait(55);
    expect(await enter('main')).toEqual({ prevented: true });
    await wait(400);
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
    await wait(200);
    await enter();
    expect(step(flow)).toBe(5);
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
    expect(step(flow)).toBe(4);
    await look();
    await call(tidying(flow).onPick, claudePick);
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
    await look();
    await enter();
    expect(step(flow)).toBe(5);
    expect((await finishFrom5(flow)).preferences).toMatchObject(agreedTo(claudePick));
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
    expect(step(flow)).toBe(4);
    await look();
    await enter();
    expect((await finishFrom5(flow)).preferences).toMatchObject(agreedTo(claudePick));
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
    expect(view.foot.scrollIntoView).not.toHaveBeenCalled();
    expect(view.button.focus).not.toHaveBeenCalled();
    expect(step(flow)).toBe(4);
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
    expect(step(flow)).toBe(4);
    await wait(PLAN_SEEN_MS);
    expect(await enter('picked')).toEqual({ prevented: true });
    expect(step(flow)).toBe(5);
    expect((await finishFrom5(flow)).preferences).toMatchObject(agreedTo());
  });

  it('coming back to the step starts the wait again, so a quick second Enter from the import does not agree', async () => {
    vi.useFakeTimers();
    const view = page(860);
    view.at.top = 400;
    const flow = await mountRun(agreedState(4));
    await settle();
    await look();
    await call(tidying(flow).onBack);
    expect(step(flow)).toBe(3);
    // Two presses in a row: the first leaves the import, the second must not answer for the plan.
    await enter();
    expect(step(flow)).toBe(4);
    await wait(55);
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
    await look();
    await enter();
    expect(step(flow)).toBe(5);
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
      expect(step(flow)).toBe(4);
      await wait(1000);
      await enter();
      expect(step(flow)).toBe(5);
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
    expect(step(flow)).toBe(4);
    await look();
    await enter();
    expect(step(flow)).toBe(5);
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
    expect(step(flow)).toBe(4);
    await wait(PLAN_SEEN_MS + 10);
    // The foot arrives in view: the press right then does not count the time it was missing.
    vi.stubGlobal('document', { querySelector: shown });
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
    expect(view.foot.scrollIntoView).not.toHaveBeenCalled();
    await look();
    await enter();
    expect(step(flow)).toBe(5);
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
    expect(step(flow)).toBe(5);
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
    // A quick second Enter from the import screen must not answer for a screen nobody has read.
    expect(await enter()).toEqual({ prevented: true });
    expect(step(flow)).toBe(4);
    await look();
    await enter();
    expect(step(flow)).toBe(5);
  });

  it('replays without saving anything', async () => {
    vi.useFakeTimers();
    const flow = await mountFlow('preview', { ...agreedState(6), status: 'completed', shouldAutoStart: false });
    expect(flow.markup()).toContain('Preview');
    for (const screen of [SampleInboxStep, ConnectT3Step, ImportPreviewStep, TidyingStep, ConnectorsStep]) {
      await settle();
      // The plan in use is marked, and not picked for the person here either.
      if (screen === TidyingStep) {
        expect(flow.markup()).toContain('Pick a plan first');
        await call(tidying(flow).onPick, claudePick);
      }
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
    const saved = stateDto({ status: 'in_progress', currentStep: 5 });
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
    // The second click of a double-click lands on the screen that is leaving, and pairs nothing.
    const without = byType(flow.view(), ConnectT3Step).onContinue;
    await call(without);
    await call(without);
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
      connecting: true, clusters: [], totals: { userThreads: 0, buriedAsks: null, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
      machines: [{ id: 'env-A', name: 'build-host', thisDevice: true, threads: 0, state: 'sending' }],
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
    // The counts wait for the machine: no sample, no zeros, only its line.
    expect(flow.markup()).toContain('Scanning T3');
    expect(flow.markup()).toContain('Still sending its threads');
    expect(flow.markup()).not.toContain('You opened');

    await act(async () => vi.advanceTimersByTime(CONNECTING_RESCAN_MS));
    // The server reads T3 again as long as a machine is sending, so nothing has to ask it to.
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: false }, { workspaceOverrides: [], refresh: false }]);
    // The read is quiet: the screen keeps the line until the answer comes.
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

  it('reads again for one minute of waiting however slow each read is, then says so and offers the scan, and reads nothing once the plan is chosen', async () => {
    vi.useFakeTimers();
    const waiting = scanResult({
      connecting: true, clusters: [], totals: { userThreads: 0, buriedAsks: null, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
      machines: [{ id: 'env-A', name: 'build-host', thisDevice: true, threads: 0, state: 'sending' }],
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
    expect(preview().scan).toMatchObject({ status: 'error', error: CONNECTING_GAVE_UP });
    const ended = flow.markup();
    expect(ended).toContain(CONNECTING_GAVE_UP);
    expect(ended).toContain('No threads were read. Nothing is changed.');
    expect(ended).toMatch(/data-onb-retry[^>]*>.*Scan again<\/button>/);
    for (const busy of ['aria-busy="true"', 'Scanning T3', 'Still sending', 'Reading your T3 threads']) expect(ended).not.toContain(busy);
    // The machine keeps its line, which says why there is nothing to show.
    expect(ended).toContain('Threads not here yet');
    expect(ended).toContain('You can go on. The threads of build-host come in by themselves.');
    const afterEnd = scans();
    await wait(10_000);
    expect(scans()).toBe(afterEnd);

    // Only the threads never came: the plans that read brought still stand on the next screen.
    await call(preview().onContinue);
    expect(flow.markup()).toContain('Pick a plan first');
    expect(flow.markup()).not.toContain(LIST_NOT_READ_AGAIN);
    await call(tidying(flow).onBack);

    // Scan again reads for a new minute. The next screen goes on reading, so a machine that connects
    // now still brings the room of its plans.
    await call(preview().onRescan);
    await wait(4_000);
    expect(preview().scan).toMatchObject({ status: 'ready', result: { connecting: true } });
    await call(preview().onContinue);
    expect(step(flow)).toBe(4);
    const atFour = scans();
    await wait(CONNECTING_RESCAN_MS + 4_000);
    expect(scans()).toBe(atFour + 1);
    // The next read is a second away when the operator leaves with a plan: it never goes.
    await call(tidying(flow).onPick, codexPick);
    await call(tidying(flow).onContinue);
    expect(step(flow)).toBe(5);
    await wait(25_000);
    expect(scans()).toBe(atFour + 1);

    // Coming back to a scan still waiting reads again; leaving for the connect screen stops it too.
    await click(byAttr(flow.view(), 'data-onb-dash', 3));
    expect(step(flow)).toBe(3);
    await wait(CONNECTING_RESCAN_MS + 4_000);
    expect(scans()).toBe(atFour + 2);
    await click(byAttr(flow.view(), 'data-onb-dash', 2));
    expect(step(flow)).toBe(2);
    await wait(25_000);
    expect(scans()).toBe(atFour + 2);
  });

  describe('while a second machine is still sending its threads', () => {
    const machine = (name: string, threads: number, state: ScanMachine['state'] = 'read'): ScanMachine =>
      ({ id: `env-${name}`, name, thisDevice: name === 'Laptop', threads, state });
    const early = scanResult({ machines: [machine('Laptop', 15), machine('Studio', 0, 'sending')] });
    const both = scanResult({
      machines: [machine('Laptop', 15), machine('Studio', 4)],
      clusters: [...early.clusters, { id: machineClusterId('ws:studio'), label: 'Studio', suggestedLabel: 'Studio', threadCount: 4, buriedAskCount: 0, projectCount: 0, mergedFrom: [] }],
    });
    const scans = () => sent('POST /api/onboarding/scan-preview').length;
    const preview = (flow: Mounted) => byType(flow.view(), ImportPreviewStep);
    const wait = async (ms: number) => {
      for (let t = 0; t < ms; t += 500) await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    };
    const mountImport = async (answers: (() => Response)[], last: () => Response) => {
      vi.useFakeTimers();
      route({
        'PATCH /api/onboarding/state': () => reply({ ok: true, state: stateDto({ status: 'in_progress' }) }),
        'POST /api/onboarding/scan-preview': () => (answers.shift() ?? last)(),
      });
      const flow = await mountRun(stateDto({ status: 'in_progress', currentStep: 3 }));
      await settle();
      return flow;
    };

    it('shows the others and brings its threads in by itself, whatever was renamed or failed meanwhile', async () => {
      const flow = await mountImport([
        () => reply({ ok: true, preview: early }), () => reply({ ok: false, error: 'busy' }, 503), () => reply({ ok: true, preview: early }),
      ], () => reply({ ok: true, preview: both }));
      expect(flow.markup()).toContain('Payments API');
      expect(flow.markup()).toContain('Still sending its threads');
      await call(preview(flow).onPrefsChange, { workspaceOverrides: [{ clusterId: 'ws:payments-api', label: 'Payments Core' }] });

      // A read of setup's own that fails takes nothing away and says nothing.
      await wait(CONNECTING_RESCAN_MS);
      expect(scans()).toBe(2);
      expect(preview(flow).scan).toMatchObject({ status: 'ready', error: null });
      for (const kept of ['Payments Core', 'Still sending its threads']) expect(flow.markup()).toContain(kept);

      await wait(CONNECTING_RESCAN_MS * 2);
      expect(scans()).toBe(4);
      const html = flow.markup();
      expect(html).toContain('4 threads');
      expect(html).not.toContain('Still sending');
      expect(html).toContain('Payments Core');
      expect(html).not.toContain('Payments API');
      // Everything is here, so nothing more is read.
      await wait(CONNECTING_RESCAN_MS * 5);
      expect(scans()).toBe(4);
    });

    it('waits on when the connection drops for a moment', async () => {
      const dropped = scanResult({ machines: [machine('Laptop', 15), machine('Studio', 0, 'offline')] });
      const flow = await mountImport([
        () => reply({ ok: true, preview: early }), () => reply({ ok: true, preview: dropped }), () => reply({ ok: true, preview: early }),
      ], () => reply({ ok: true, preview: both }));
      await wait(CONNECTING_RESCAN_MS);
      expect(flow.markup()).toContain('The threads of Studio come in once it is back online.');
      await wait(CONNECTING_RESCAN_MS);
      expect(flow.markup()).toContain('Still sending its threads');
      await wait(CONNECTING_RESCAN_MS);
      expect(flow.markup()).toContain('4 threads');
      expect(scans()).toBe(4);
    });

    it('waits on when a read fails before the first thread is here', async () => {
      const none = scanResult({ connecting: true, clusters: [], machines: [machine('Laptop', 0, 'sending')] });
      const flow = await mountImport([
        () => reply({ ok: true, preview: none }), () => reply({ ok: false, error: 'busy' }, 503),
      ], () => reply({ ok: true, preview: both }));
      await wait(CONNECTING_RESCAN_MS);
      expect(scans()).toBe(2);
      expect(flow.markup()).toContain('Still sending its threads');
      expect(flow.markup()).not.toContain('data-onb-retry');
      await wait(CONNECTING_RESCAN_MS);
      expect(scans()).toBe(3);
      expect(flow.markup()).toContain('Payments API');
    });

    it('stops after a minute, keeps what it has and says that one can go on', async () => {
      const flow = await mountImport([], () => reply({ ok: true, preview: early }));
      await wait(CONNECTING_RESCAN_FOR_MS + 5_000);
      const ended = scans();
      expect(ended).toBeGreaterThan(30);
      const html = flow.markup();
      for (const kept of ['Payments API', '15 threads', 'Threads not here yet', 'You can go on. The threads of Studio come in by themselves.', 'Scan again']) expect(html).toContain(kept);
      for (const gone of ['Still sending', CONNECTING_GAVE_UP, 'aria-busy="true"']) expect(html).not.toContain(gone);
      await wait(20_000);
      expect(scans()).toBe(ended);

      // The person scans again: one more minute, in which the line says that they are coming.
      await call(preview(flow).onRescan);
      await wait(CONNECTING_RESCAN_MS);
      expect(scans()).toBe(ended + 2);
      expect(flow.markup()).toContain('Still sending its threads');
      expect(flow.markup()).not.toContain('You can go on');
      // The plans on the next screen come from this computer's T3, so another machine is not waited for there.
      await call(preview(flow).onContinue);
      expect(step(flow)).toBe(4);
      await wait(20_000);
      expect(scans()).toBe(ended + 2);
    });
  });

  it('saves what was picked on the tools screen before it moves on, and stays there when that fails', async () => {
    const flow = await mountFlow('first-run', stateDto({ status: 'in_progress', currentStep: 5 }));
    const save = vi.fn(async () => false);
    (byType(flow.view(), ConnectorsStep).saver as { current: unknown }).current = save;
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await press(win, 'keydown', { key: 'Enter' });
    expect(save).toHaveBeenCalledTimes(2);
    expect(step(flow)).toBe(5);
    save.mockResolvedValue(true);
    await press(win, 'keydown', { key: 'Enter' });
    expect(step(flow)).toBe(6);
  });

  it('jumps back through the step dashes but not ahead', async () => {
    const flow = await mountFlow('first-run');
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(byAttr(flow.view(), 'data-onb-dash', 4).disabled).toBe(true);
    await click(byAttr(flow.view(), 'data-onb-dash', 1));
    expect(flow.markup()).toContain('1 of 6');
    await click(byAttr(flow.view(), 'data-onb-dash', 3));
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
      demo.dispatch({ type: 'teach' });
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
