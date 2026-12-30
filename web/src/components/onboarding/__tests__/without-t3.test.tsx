import { act } from 'react';
import { savedStep, type SetupMap, type SetupMapMachine, type T3InstallState } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MACHINES_RECHECK_MS } from '@/hooks/use-machines';
import { ConnectorsStep } from '../ConnectorsStep';
import { ConnectT3Step } from '../ConnectT3Step';
import { initialFlowState, TIDYING_STEP, TOOLS_STEP, WORK_STEP } from '../flow-state';
import { OnboardingFlow, UNPAIRED_NOTE } from '../OnboardingFlow';
import { ONBOARDING_STEPS, type OnboardingFinish, type OnboardingMode, type OnboardingStateDto } from '../onboarding-types';
import { QuietHoursMobileStep } from '../QuietHoursMobileStep';
import { SampleInboxStep } from '../SampleInboxStep';
import { TidyingStep } from '../TidyingStep';
import { WorkstreamsStep } from '../WorkstreamsStep';
import { linkedMachine, machine, pushStatus, scanResult, setupMap, stateDto } from './fixtures';
import { byAttr, byType, call, click, findAll, hasAttr, mount, press, reply, settle, stubWindow, target, unmountAll, type Mounted } from './harness';
import { foundWork } from './work-server';

// Setup as somebody goes through it who has no T3 on the computer that Dusk runs on.

const LAST = ONBOARDING_STEPS.length;
/** The places of the screens that are left, among all of them. */
const LEFT = [1, 2, TOOLS_STEP, WORK_STEP, LAST];
/** This device before there is a T3 on it. */
const bare = machine({ paired: false, connection: { state: 'absent', route: null, reason: 'No T3 Code here.' } });
const studio = { ...linkedMachine('Studio', { state: 'connected', route: 'tailscale', fix: null }), paired: true };

const http = vi.fn<typeof fetch>();
let win: ReturnType<typeof stubWindow>;
let map: SetupMap;
let done: OnboardingFinish[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
  done = [];
  map = setupMap([bare], false, false, 'not_installed');
  http.mockImplementation(async (url, init) => {
    const name = `${init?.method ?? 'GET'} ${String(url)}`;
    if (name === 'GET /api/environments/setup-map') return reply(map);
    if (name === 'GET /api/workstreams') return reply(foundWork({ finding: { by: 'rules', plan: null, reason: 'no_t3' } }));
    if (name === 'POST /api/onboarding/scan-preview') return reply({ ok: true, preview: scanResult() });
    if (name === 'PATCH /api/onboarding/state') return reply({ ok: true, state: saved(1) });
    if (name === 'POST /api/onboarding/complete') return reply({ ok: true, state: saved(LAST, { status: 'completed' }), applied: true, applyError: null });
    throw new Error(`Unexpected request ${name}`);
  });
});

afterEach(async () => {
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A setup that was left on the screen at this place, on a computer whose T3 is set up this far. */
const saved = (place: number, over: Partial<OnboardingStateDto> = {}, t3: T3InstallState = 'not_installed') => stateDto({
  status: 'in_progress', currentStep: savedStep(ONBOARDING_STEPS[place - 1].id), environment: { localT3Detected: false, hostLabel: 'build-host', t3 }, ...over,
});
const sent = (name: string) => http.mock.calls
  .filter(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}` === name)
  .map(([, init]) => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
const reads = () => sent('POST /api/onboarding/scan-preview');
const later = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await settle(); };
/** What the server says of the machines from now on, as setup hears it with its next question. */
async function say(t3: T3InstallState, ...machines: SetupMapMachine[]) {
  map = setupMap(machines, false, false, t3);
  await later(MACHINES_RECHECK_MS);
}

async function open(state = saved(1), mode: OnboardingMode = 'first-run') {
  const flow = await mount(() => OnboardingFlow({ mode, state, pushStatus: pushStatus(), dark: false, onToggleTheme: () => {}, onDone: (how) => done.push(how) }));
  await settle();
  return flow;
}
const at = (flow: Mounted) => byAttr(flow.view(), 'data-onb-step')['data-onb-step'];
const count = (flow: Mounted) => /data-onb-count="true">(.*?)<\/span>/.exec(flow.markup())?.[1].replace(/<!-- -->/g, '');
const spoken = (flow: Mounted) => /aria-live="polite">(Step \d.*?)<\/p>/.exec(flow.markup())?.[1].replace(/<!-- -->/g, '');
const dashes = (flow: Mounted) => findAll(flow.view(), ({ props }) => props['data-onb-dash'] !== undefined).map(({ props }) => props);
const layers = (flow: Mounted) => findAll(flow.view(), ({ type }) => (type as { name?: string }).name === 'ScreenInHistory');
/** The back gesture of a phone, or the browser's own button. */
const goBack = (flow: Mounted) => call(layers(flow).at(-1)!.props.onBack);
const enter = async () => { await press(win, 'keydown', { key: 'Enter', target: target('none') }); await settle(); };
const continues = [
  (flow: Mounted) => byType(flow.view(), SampleInboxStep).onContinue, (flow: Mounted) => byType(flow.view(), ConnectT3Step).onWithout,
  (flow: Mounted) => byType(flow.view(), ConnectorsStep).onContinue, (flow: Mounted) => byType(flow.view(), WorkstreamsStep).onContinue,
];
/** From where the flow stands to this place, with the button of each screen. */
async function walkTo(flow: Mounted, place: number) {
  while (at(flow) !== place) {
    await call(continues[LEFT.indexOf(at(flow) as number)](flow));
    await settle();
  }
}

describe('setup without a T3 on this computer', () => {
  it('goes on with six screens and its warning when the T3 that was connected here is gone', async () => {
    const gone = machine({ connection: { state: 'asleep', route: null, reason: 'T3 Code is not installed on this machine.', fix: 'press' } });
    map = setupMap([gone], false, false, 'not_installed');
    const flow = await open(saved(TOOLS_STEP));
    expect([at(flow), count(flow)]).toEqual([TOOLS_STEP, '4 of 6']);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
  });

  it('says on the screen for the plan that T3 has gone from it, and goes on', async () => {
    const maintenance = { candidates: [], inUse: null, profile: 'local', notes: [], noT3: true as const };
    const { prefs, pick, elsewhere } = initialFlowState(saved(1).preferences);
    const screen = await mount(() => TidyingStep({ flow: { scan: { status: 'ready', stale: false, result: scanResult({ maintenance }) } as never, prefs, pick, elsewhere },
      touch: false, onPick: vi.fn(), onCheckAgain: vi.fn(), onContinue: vi.fn(), onWithoutPlan: vi.fn(), onBack: vi.fn() }));
    expect(screen.markup()).toContain('No plan to pick yet');
    expect(screen.markup()).toContain('Pick a plan later');
    expect(screen.markup()).not.toContain('data-onb-without-plan');
  });

  it('has five screens, reads no plan, and warns on none of them', async () => {
    const flow = await open();
    for (const [i, place] of LEFT.entries()) {
      await walkTo(flow, place);
      await later(MACHINES_RECHECK_MS);
      expect(count(flow)).toBe(`${i + 1} of 5`);
      expect(spoken(flow)).toBe(`Step ${i + 1} of 5: ${ONBOARDING_STEPS[place - 1].crumb}`);
      expect(dashes(flow).map((dash) => [dash['data-onb-dash'], dash['aria-label'], dash['data-state'], dash.disabled]))
        .toEqual(LEFT.map((other, j) => [other, `Step ${j + 1}: ${ONBOARDING_STEPS[other - 1].crumb}`, j === i ? 'active' : j < i ? 'done' : undefined, j > i]));
      expect(layers(flow)).toHaveLength(i);
      expect(flow.markup()).not.toContain('data-onb-unpaired');
    }
    expect(reads()).toEqual([]);
    await call(byType(flow.view(), QuietHoursMobileStep).onFinish);
    await settle();
    expect(sent('POST /api/onboarding/complete')).toMatchObject([{ preferences: { maintenanceModel: null, maintenanceConsent: null } }]);
    expect(done).toMatchObject([{ outcome: 'completed' }]);
  });

  it('goes back over the place of the plan, by the button, the back gesture and the mark', async () => {
    const flow = await open(saved(TOOLS_STEP));
    const again = async () => { expect(at(flow)).toBe(2); await walkTo(flow, TOOLS_STEP); };
    await call(byType(flow.view(), ConnectorsStep).onBack);
    await again();
    await goBack(flow);
    await again();
    await click(byAttr(flow.view(), 'data-onb-dash', 2));
    await again();
    // And all the way from the end, one screen for each time.
    await walkTo(flow, LAST);
    // The marks lead back to what was seen, and T3 is not asked for again.
    for (const place of [2, WORK_STEP, 2, LAST]) {
      await click(byAttr(flow.view(), 'data-onb-dash', place));
      await settle();
      expect(at(flow)).toBe(place);
    }
    const seen = [];
    while (at(flow) !== 1) {
      await goBack(flow);
      await settle();
      seen.push(at(flow));
    }
    expect(seen).toEqual([WORK_STEP, TOOLS_STEP, 2, 1]);
  });

  it('goes on with Enter from the tools to the end', async () => {
    const flow = await open(saved(TOOLS_STEP));
    for (const place of [WORK_STEP, LAST]) {
      await enter();
      expect(at(flow)).toBe(place);
    }
  });

  it.each(ONBOARDING_STEPS.map(({ crumb }, i) => [crumb, i + 1] as const))('continues where it was left: %s', async (_, place) => {
    const flow = await open(saved(place));
    // Before the plan's place comes the screen that says what is missing.
    const opens = place === TIDYING_STEP ? 2 : place;
    expect(at(flow)).toBe(opens);
    expect(count(flow)).toBe(`${LEFT.indexOf(opens) + 1} of 5`);
    expect(layers(flow)).toHaveLength(LEFT.indexOf(opens));
    expect(flow.markup()).not.toContain('data-onb-unpaired');
  });

  it('leaves the plan out of a replay too', async () => {
    const flow = await open(saved(LAST, { status: 'completed' }), 'preview');
    expect(count(flow)).toBe('1 of 5');
    for (const [i, place] of LEFT.slice(1).entries()) {
      await call([SampleInboxStep, ConnectT3Step, ConnectorsStep, WorkstreamsStep].map((one) => findAll(flow.view(), ({ type }) => type === one)[0]?.props.onContinue)[i]);
      await settle();
      expect(at(flow)).toBe(place);
    }
    expect(count(flow)).toBe('5 of 5');
    expect(reads()).toEqual([]);
    expect(sent('PATCH /api/onboarding/state')).toEqual([]);
  });

  it('is the same with its program alone, and with a computer elsewhere that is connected', async () => {
    const flow = await open(saved(2, {}, 'not_opened'));
    await say('not_opened', bare, studio);
    expect(count(flow)).toBe('2 of 5');
    await call(byType(flow.view(), ConnectT3Step).onWithout);
    expect(at(flow)).toBe(TOOLS_STEP);
    expect(reads()).toEqual([]);
    await walkTo(flow, WORK_STEP);
    expect(flow.markup()).not.toContain('data-onb-unpaired');
    expect(byType(flow.view(), WorkstreamsStep).t3).toBe('elsewhere');
    // Turned off or gone again, its threads do not count.
    await say('not_opened', bare);
    expect(byType(flow.view(), WorkstreamsStep).t3).toBe('none');
  });
});

describe('a T3 that turns up during setup', () => {
  const here = machine();

  it('brings the screen for the plan next while the connect screen is open', async () => {
    const flow = await open(saved(2));
    expect(count(flow)).toBe('2 of 5');
    await say('ready', here);
    expect(count(flow)).toBe('2 of 6');
    // Its plans are read before the screen opens.
    expect(reads()).toHaveLength(1);
    await call(byType(flow.view(), ConnectT3Step).onContinue);
    expect(at(flow)).toBe(TIDYING_STEP);
    expect(byType(flow.view(), TidyingStep)).toBeTruthy();
    await goBack(flow);
    expect(at(flow)).toBe(2);
  });

  it('leaves the person where they are on a later screen, and shows the way to the plan', async () => {
    const flow = await open(saved(2));
    await walkTo(flow, WORK_STEP);
    expect([count(flow), layers(flow).length]).toEqual(['4 of 5', 3]);
    await say('ready', { ...here, paired: false, connection: { state: 'connecting', route: null, reason: null, fix: null } });
    expect([at(flow), count(flow), layers(flow).length]).toEqual([WORK_STEP, '5 of 6', 4]);
    expect(dashes(flow).map((dash) => dash.disabled)).toEqual([false, false, false, false, false, true]);
    expect(byType(flow.view(), WorkstreamsStep).t3).toBe('here');
    await say('ready', here);
    // Read once as T3 turned up, and again as it was connected.
    expect(reads()).toEqual([{ refresh: false }, { refresh: true }]);
    // Back leads through it now.
    await goBack(flow);
    await settle();
    await goBack(flow);
    expect(at(flow)).toBe(TIDYING_STEP);
    expect(hasAttr(flow.view(), 'data-onb-unpaired')).toBe(false);
  });

  it('that is there and not connected is said, as ever', async () => {
    const flow = await open(saved(TOOLS_STEP));
    await say('ready', machine({ paired: false, connection: { state: 'ready', route: null, fix: 'press' } }));
    expect(count(flow)).toBe('4 of 6');
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
  });
});
