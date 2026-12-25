import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, savedStep, T3_DOWNLOAD, type MachineConnection, type SetupMap, type SetupMapMachine, type T3InstallState } from '@dusk/shared';
import { MACHINES_RECHECK_MS, type Machines } from '@/hooks/use-machines';
import { waitPlan } from '../connect-step';
import { ConnectorsStep } from '../ConnectorsStep';
import { CONNECT_COPY, ConnectT3Step } from '../ConnectT3Step';
import { TIDYING_STEP, TOOLS_STEP } from '../flow-state';
import { MissingT3Card, missingT3Words } from '../MissingT3';
import { OnboardingFlow } from '../OnboardingFlow';
import { ONBOARDING_STEPS, type OnboardingMode } from '../onboarding-types';
import { PairMachine } from '../PairMachine';
import { SampleInboxStep } from '../SampleInboxStep';
import { StepLayout } from '../StepLayout';
import { T3SetupMap } from '../T3SetupMap';
import { OPENING_MS } from '../use-missing-t3';
import { linkedMachine, machine, pushStatus, scanResult, setupMap, stateDto } from './fixtures';
import { byAttr, byType, call, click, findAll, hasAttr, mount, press, reply, settle, stubWindow, target, unmountAll, type Mounted } from './harness';

// Step 2 on a computer that has no T3 yet: it waits for one, and connects this computer alone once it is there.

const without = (reason: string) => machine({ paired: false, connection: { state: 'absent', route: null, reason } });
const none = without('No T3 Code here.');
const unopened = without('T3 Code is here, but it has not been opened yet.');
const here = (connection: Partial<MachineConnection> = {}, over: Partial<Omit<SetupMapMachine, 'connection'>> = {}) =>
  machine({ paired: false, ...over, connection: { state: 'ready', route: null, fix: 'press', ...connection } });
const closed = here({ state: 'asleep', reason: 'T3 Code is not running on this machine. Open T3 Code, then try again.' }, { opening: true });
const refused = here({ state: 'refused', reason: 'Its T3 refused.' });
const studio = linkedMachine('Studio');
const theirs = { ...linkedMachine('Studio', { state: 'connected', route: 'tailscale', fix: null }), paired: true };

const http = vi.fn<typeof fetch>();
let win: ReturnType<typeof stubWindow>;
let open: ReturnType<typeof vi.fn>;
let map: SetupMap;
/** What the server makes of a press. */
let answer: (ids: string[]) => SetupMap;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  open = vi.fn();
  // The page is open on the computer the app runs on, unless a test says otherwise.
  win = stubWindow({ open, location: { search: '', href: 'http://localhost/', hostname: 'localhost' } });
  map = setupMap([none], false, false, 'not_installed');
  answer = (ids) => ({ ...map, machines: map.machines.map((one) => (ids.includes(one.environmentId) ? { ...machine(), label: one.label } : one)) });
  http.mockImplementation(async (url, init) => {
    const name = `${init?.method ?? 'GET'} ${String(url)}`;
    // Each answer is one of its own, also when nothing has changed.
    if (name === 'GET /api/environments/setup-map') return reply(structuredClone(map));
    if (name === 'POST /api/environments/connect') return reply(map = answer((JSON.parse(String(init?.body)) as { environmentIds: string[] }).environmentIds));
    if (name === 'POST /api/onboarding/scan-preview') return reply({ ok: true, preview: scanResult() });
    if (name === 'PATCH /api/onboarding/state') return reply({ ok: true, state: saved() });
    throw new Error(`Unexpected request ${name}`);
  });
});

afterEach(async () => {
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const saved = () => stateDto({
  status: 'in_progress', currentStep: savedStep('connect'), environment: { localT3Detected: false, hostLabel: 'build-host', t3: map.t3 },
});
const asked = (name: string) => http.mock.calls.filter(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}` === name);
/** The parsed body of each connect request. */
const connectBodies = () => asked('POST /api/environments/connect').map(([, init]) => JSON.parse(String(init?.body)) as { environmentIds: string[]; automatic?: boolean });
/** The machines that were connected, for each press or what stands for one. */
const connected = () => connectBodies().map((body) => body.environmentIds);
const looks = () => asked('GET /api/environments/setup-map').length;
const later = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await settle(); };
/** What the server says from now on, as the screen hears it with its next question. */
async function say(t3: T3InstallState, ...machines: SetupMapMachine[]) {
  map = setupMap(machines, false, false, t3);
  await later(MACHINES_RECHECK_MS);
}
/** The same while T3 here has yet to name the computers it links to. */
async function sayLooking(...machines: SetupMapMachine[]) {
  map = setupMap(machines, true, false, 'ready');
  await later(MACHINES_RECHECK_MS);
}
/** The person looks at the page again, and it asks at once. */
async function lookBack() {
  await act(async () => { for (const look of win.listeners.get('focus')!) look({}); });
  await settle();
}

async function setup(mode: OnboardingMode = 'first-run', state = saved()) {
  const flow = await mount(() => OnboardingFlow({ mode, state, pushStatus: pushStatus(), dark: false, onToggleTheme: () => {}, onDone: () => {} }));
  await settle();
  return flow;
}
type Step = Parameters<typeof ConnectT3Step>[0];
const step = (flow: Mounted) => byType(flow.view(), ConnectT3Step) as unknown as Step;
const at = (flow: Mounted) => byAttr(flow.view(), 'data-onb-step')['data-onb-step'];
/** What the screen waits for, and what its two buttons say. */
const shows = (flow: Mounted) => { const { missing, plan } = step(flow); return [missing?.state ?? null, plan.main.label, plan.without]; };
const enter = async () => { await press(win, 'keydown', { key: 'Enter', target: target('none') }); await settle(); };

const WAITING = ['Waiting for T3 Code…', 'Go on without T3'] as const;

describe('step 2 without a T3 on this computer', () => {
  it('opens the page of T3 with its button or Enter, waits, and never holds anybody up', async () => {
    const flow = await setup();
    expect(shows(flow)).toEqual(['get', 'Get T3 Code', 'Go on without T3']);
    await enter();
    expect(open.mock.calls).toEqual([[T3_DOWNLOAD, '_blank', 'noopener,noreferrer']]);
    expect(shows(flow)).toEqual(['get', ...WAITING]);
    // Nothing is left to press, and Enter opens no second page.
    await enter();
    await call(step(flow).onContinue);
    expect([at(flow), open.mock.calls.length]).toEqual([2, 1]);
    await call(step(flow).onWithout);
    expect(at(flow)).toBe(TOOLS_STEP);
    expect(connected()).toEqual([]);
  });

  it('follows T3 as it is installed and opened, and connects this computer without a press, and no other one', async () => {
    const flow = await setup();
    await call(step(flow).onContinue);
    await say('not_opened', unopened);
    expect(shows(flow)).toEqual(['open', ...WAITING]);
    // Its files are there before it answers.
    await say('ready', closed);
    expect(shows(flow)).toEqual(['opening', 'Connecting…', 'Go on without T3']);
    expect(connected()).toEqual([]);
    await say('ready', here(), studio);
    expect(connected()).toEqual([['env-here']]);
    expect(shows(flow)).toEqual([null, 'Connect Studio', 'Go on without Studio']);
    // It stays, because nobody pressed anything, and the linked computer waits for a press.
    await later(MACHINES_RECHECK_MS * 3);
    expect([at(flow), connected().length]).toEqual([2, 1]);
  });

  it('looks again at once when the person comes back to the window', async () => {
    const flow = await setup();
    const before = looks();
    map = setupMap([unopened], false, false, 'not_opened');
    await lookBack();
    expect(looks()).toBe(before + 1);
    expect(shows(flow)[0]).toBe('open');
  });

  it('tries once by itself, and leaves the rest to the row that says why it was refused', async () => {
    const flow = await setup();
    answer = () => setupMap([refused], false, false, 'ready');
    await say('ready', here());
    expect(connectBodies()).toEqual([{ environmentIds: ['env-here'], automatic: true }]);
    expect(shows(flow)).toEqual([null, 'Try again', 'Go on without connecting']);
    await later(MACHINES_RECHECK_MS);
    expect(connected()).toHaveLength(1);
    await call(step(flow).onContinue);
    expect(connectBodies()).toEqual([
      { environmentIds: ['env-here'], automatic: true },
      { environmentIds: ['env-here'] },
    ]);
  });

  it('repeats no press that came to nothing, and offers it', async () => {
    const flow = await setup();
    answer = () => map;
    await say('ready', here());
    await later(MACHINES_RECHECK_MS);
    expect(connected()).toHaveLength(1);
    expect(shows(flow)).toEqual([null, 'Connect this device', 'Go on without connecting']);
    await flow.unmount();
    // The same with another computer connected, which has kept the button on Continue until then.
    map = setupMap([none, theirs], false, false, 'not_installed');
    const other = await setup();
    await say('ready', here(), theirs);
    await later(MACHINES_RECHECK_MS);
    expect(connected()).toHaveLength(2);
    expect(shows(other)).toEqual([null, 'Connect this device', 'Go on without this device']);
  });

  it('connects one that is closed and opened again, also after it was refused', async () => {
    const flow = await setup();
    answer = () => setupMap([refused], false, false, 'ready');
    await say('ready', here());
    expect(connected()).toHaveLength(1);
    // It has answered before, so it is not opening now, and the list says how it stands.
    await say('ready', closed);
    expect(shows(flow)).toEqual([null, 'Try again', 'Go on without connecting']);
    await say('ready', here());
    expect(connected()).toEqual([['env-here'], ['env-here']]);
    // Closed and opened again between two looks of this page. T3 runs anew, so what it refused before is over.
    await say('ready', here());
    expect(connected()).toHaveLength(3);
  });

  it('undoes no disconnect that was made in another window', async () => {
    const flow = await setup();
    await say('ready', here());
    await say('ready', machine());
    expect(shows(flow)).toEqual([null, 'Continue', null]);
    // T3 is closed, this computer is disconnected in Connections, and T3 is opened again.
    await say('ready', machine({ connection: { ...closed.connection } }));
    await say('ready', closed);
    await say('ready', here());
    expect(shows(flow)).toEqual([null, 'Connect this device', 'Go on without connecting']);
    expect(connected()).toHaveLength(1);
  });

  it('undoes no disconnect in a hidden second tab, nor one that happens before step 2 sees paired', async () => {
    // Hidden second tab stayed on 'waits' while tab 1 connected and Connections disconnected this device.
    const hiddenTab = await setup();
    await say('ready', here({}, { disconnected: true }));
    expect(shows(hiddenTab)).toEqual([null, 'Connect this device', 'Go on without connecting']);
    expect(connected()).toEqual([]);
    await say('ready', here(closed.connection, { disconnected: true }));
    await say('ready', here({}, { disconnected: true }));
    expect(connected()).toEqual([]);
    await hiddenTab.unmount();

    // Single tab: disconnected while connecting, before step 2 ever polls paired: true.
    map = setupMap([none], false, false, 'not_installed');
    answer = () => setupMap([here({ state: 'connecting', fix: null })], false, false, 'ready');
    const single = await setup();
    await say('ready', here());
    expect(connected()).toEqual([['env-here']]);
    await say('ready', here({}, { disconnected: true }));
    expect(shows(single)).toEqual([null, 'Connect this device', 'Go on without connecting']);
    await say('ready', here(closed.connection, { disconnected: true }));
    await say('ready', here({}, { disconnected: true }));
    expect(connected()).toEqual([['env-here']]);
  });

  it('counts for somebody who comes back to the screen, also when T3 comes while they look at another page', async () => {
    const flow = await setup();
    const again = async () => {
      await call(step(flow).onWithout);
      await call(byAttr(flow.view(), 'data-onb-dash', 2).onClick);
    };
    const before = looks();
    await again();
    await settle();
    // It has asked anew at once, and not only with its next look.
    expect([looks(), ...shows(flow)]).toEqual([before + 1, 'get', 'Get T3 Code', 'Go on without T3']);
    map = setupMap([closed], false, false, 'ready');
    await lookBack();
    expect(shows(flow)[0]).toBe('opening');

    // The answer to that is still out as the page of T3 opens.
    await say('not_installed', none);
    http.mockImplementationOnce(() => new Promise(() => {}));
    await again();
    await call(step(flow).onContinue);
    map = setupMap([here()], false, false, 'ready');
    await lookBack();
    expect(connected()).toEqual([['env-here']]);
  });

  it('waits a minute for a T3 that was opened, and then says what is wrong with it', async () => {
    const flow = await setup();
    await say('ready', closed);
    await later(OPENING_MS - 1);
    expect(shows(flow)[0]).toBe('opening');
    await later(1);
    expect(shows(flow)).toEqual([null, 'Try again', 'Go on without connecting']);
    expect(connected()).toEqual([]);
    // One that answers after all is still the one the screen said it would connect.
    await say('ready', here());
    expect(connected()).toEqual([['env-here']]);
  });

  it('gives it that minute also while its files are there and its command is not', async () => {
    const flow = await setup();
    const early = here({ state: 'refused', reason: 'T3 Code is here, but its command is missing.' }, { opening: true });
    await say('ready', early);
    expect(shows(flow)).toEqual(['opening', 'Connecting…', 'Go on without T3']);
    await say('ready', closed);
    expect(shows(flow)[0]).toBe('opening');
    await say('ready', early);
    await later(OPENING_MS);
    expect(shows(flow)).toEqual([null, 'Try again', 'Go on without connecting']);
    await flow.unmount();
    // One that only takes a link says so at once.
    map = setupMap([none], false, false, 'not_installed');
    const other = await setup();
    await say('ready', here({ state: 'refused', reason: 'Pair with a link from T3.', fix: 'link' }));
    expect(shows(other)[0]).toBeNull();
    expect(connected()).toEqual([]);
  });

  it('shows a refusal or missing T3_CLI_BIN at once instead of waiting a minute, alone or beside another computer', async () => {
    const states = async (flow: Mounted) => findAll((await mount(() => T3SetupMap({ machines: step(flow).machines, live: true }))).view(), ({ type }) => type === 'li')
      .map(({ props: { 'data-state': state } }) => state);

    // Second window polls straight from absent to refused after window 1's pairing failed.
    const flow = await setup();
    await say('ready', refused);
    expect(shows(flow)).toEqual([null, 'Try again', 'Go on without connecting']);
    expect(connected()).toEqual([]);
    await flow.unmount();

    // Configured T3_CLI_BIN pointing to a missing file (no opening flag).
    map = setupMap([none], false, false, 'not_installed');
    const configured = await setup();
    await say('ready', here({ state: 'refused', reason: 'No t3 command was found at /missing/t3, the path set in T3_CLI_BIN or the settings file.' }));
    expect(shows(configured)).toEqual([null, 'Try again', 'Go on without connecting']);
    expect(connected()).toEqual([]);
    await configured.unmount();

    // Beside another connected computer, this device's row stays refused instead of showing a spinner.
    map = setupMap([none, theirs], false, false, 'not_installed');
    const beside = await setup();
    await say('ready', refused, theirs);
    expect(shows(beside)).toEqual([null, 'Try again', 'Go on without this device']);
    expect(await states(beside)).toEqual(['refused', 'connected']);
    expect(connected()).toEqual([]);
  });

  it('skips tidying to Connectors when clicking Go on without T3 while T3 is opening, and Back returns to step 2', async () => {
    const flow = await setup();
    await say('ready', closed);
    expect(shows(flow)).toEqual(['opening', 'Connecting…', 'Go on without T3']);
    await call(step(flow).onWithout);
    expect(at(flow)).toBe(TOOLS_STEP);
    expect(hasAttr(flow.view(), 'data-onb-unpaired')).toBe(false);
    expect(connected()).toEqual([]);
    // Pressing Back on Connectors returns straight to step 2 instead of landing on step 3 (tidying).
    await call(byType(flow.view(), ConnectorsStep).onBack);
    expect(at(flow)).toBe(2);
  });

  it('ignores an older absent setup-map response from step 1 or a later step after entering step 2', async () => {
    // 1. In-flight absent response started on step 1 resolves after moving to step 2 with T3 already open.
    let resolveStale!: (res: Response) => void;
    let resolveFresh!: (res: Response) => void;
    const baseImpl = http.getMockImplementation()!;
    let mapCalls = 0;
    http.mockImplementation(async (url, init) => {
      if (`${init?.method ?? 'GET'} ${String(url)}` === 'GET /api/environments/setup-map') {
        mapCalls += 1;
        if (mapCalls === 1) return new Promise<Response>((resolve) => { resolveStale = resolve; });
        if (mapCalls === 2) return new Promise<Response>((resolve) => { resolveFresh = resolve; });
      }
      return baseImpl(url, init);
    });
    const fromStep1 = await setup('first-run', { ...saved(), currentStep: savedStep(ONBOARDING_STEPS[0].id) });
    map = setupMap([here()]);
    await call(byType(fromStep1.view(), SampleInboxStep).onContinue);
    await act(async () => { resolveStale(reply(setupMap([none], false, false, 'not_installed'))); });
    await settle();
    await act(async () => { resolveFresh(reply(setupMap([here()]))); });
    await settle();
    expect([at(fromStep1), ...shows(fromStep1)]).toEqual([2, null, 'Connect this device', 'Go on without connecting']);
    expect(connected()).toEqual([]);
    await fromStep1.unmount();

    // 2. In-flight absent poll started on Connectors resolves after returning to step 2 with T3 already open.
    http.mockImplementation(baseImpl);
    map = setupMap([none], false, false, 'not_installed');
    const fromTools = await setup();
    await call(step(fromTools).onWithout);
    expect(at(fromTools)).toBe(TOOLS_STEP);
    let resolvePoll!: (res: Response) => void;
    let resolveReturn!: (res: Response) => void;
    let laterCalls = 0;
    http.mockImplementation(async (url, init) => {
      if (`${init?.method ?? 'GET'} ${String(url)}` === 'GET /api/environments/setup-map') {
        laterCalls += 1;
        if (laterCalls === 1) return new Promise<Response>((resolve) => { resolvePoll = resolve; });
        if (laterCalls === 2) return new Promise<Response>((resolve) => { resolveReturn = resolve; });
      }
      return baseImpl(url, init);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(MACHINES_RECHECK_MS); });
    map = setupMap([here()]);
    await call(byAttr(fromTools.view(), 'data-onb-dash', 2).onClick);
    await act(async () => { resolvePoll(reply(setupMap([none], false, false, 'not_installed'))); });
    await settle();
    await act(async () => { resolveReturn(reply(setupMap([here()]))); });
    await settle();
    expect([at(fromTools), ...shows(fromTools)]).toEqual([2, null, 'Connect this device', 'Go on without connecting']);
    expect(connected()).toEqual([]);
  });

  it('asks for a press as ever where T3 was there from the start, or came while another screen was open', async () => {
    map = setupMap([here()]);
    const flow = await setup();
    expect(shows(flow)).toEqual([null, 'Connect this device', 'Go on without connecting']);
    await later(MACHINES_RECHECK_MS);
    expect(connected()).toEqual([]);

    map = setupMap([none], false, false, 'not_installed');
    const other = await setup();
    // The screen that goes away still takes a press for a moment.
    const { onAsk, onWithout } = step(other);
    await call(onWithout);
    await call(onAsk);
    await say('ready', here());
    await call(byAttr(other.view(), 'data-onb-dash', 2).onClick);
    await later(MACHINES_RECHECK_MS);
    expect([at(other), ...shows(other)]).toEqual([2, null, 'Connect this device', 'Go on without connecting']);
    expect(connected()).toEqual([]);
  });

  it('promises nothing to somebody whose T3 came before the screen was there', async () => {
    const flow = await setup('first-run', { ...saved(), currentStep: savedStep(ONBOARDING_STEPS[0].id) });
    // Setup read the machines as it opened, and T3 came while somebody looked at the first screen.
    map = setupMap([here()]);
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    expect([at(flow), ...shows(flow)]).toEqual([2, null, 'Connect this device', 'Go on without connecting']);
    await later(MACHINES_RECHECK_MS);
    expect(connected()).toEqual([]);
  });

  it('shows the list once a T3 on another computer is connected, and asks for none here', async () => {
    const flow = await setup();
    await say('not_installed', none, theirs);
    expect(shows(flow)).toEqual([null, 'Continue', null]);
    const { markup } = await mount(() => ConnectT3Step(step(flow)));
    expect(markup()).toContain(`${BRAND.name} shows what needs you in T3 on Studio. This computer needs no T3 Code for that.`);
    expect(markup()).toContain('1 of 1 connected');
    await call(step(flow).onContinue);
    expect(at(flow)).toBe(TOOLS_STEP);
  });

  it('goes on with that one while T3 opens here too, which is connected by itself', async () => {
    const states = async (flow: Mounted) => findAll((await mount(() => T3SetupMap({ machines: step(flow).machines, live: true }))).view(), ({ type }) => type === 'li')
      .map(({ props: { 'data-state': state } }) => state);
    const go = [null, 'Continue', null];
    // As it is linked on this screen, and for somebody who had linked it before the screen was open.
    for (const at of ['linked now', 'linked before']) {
      http.mockClear();
      map = setupMap(at === 'linked now' ? [none] : [none, theirs], false, false, 'not_installed');
      const flow = await setup();
      await say('not_installed', none, theirs);
      await sayLooking(closed, theirs);
      expect([at, ...shows(flow)]).toEqual([at, ...go]);
      expect(await states(flow)).toEqual(['connecting', 'connected']);
      // Nothing takes the button away while it connects, nor while T3 is asked for the computers it links to.
      answer = () => setupMap([here({ state: 'connecting', fix: null }), theirs], true, false, 'ready');
      await sayLooking(here(), theirs);
      expect(connected()).toEqual([['env-here']]);
      expect(shows(flow)).toEqual(go);
      await sayLooking(machine(), theirs);
      expect(shows(flow)).toEqual(go);
      expect(await states(flow)).toEqual(['connected', 'connected']);
      // One of them that waits for a press is offered as ever.
      await say('ready', machine(), theirs, linkedMachine('Attic'));
      expect(shows(flow)).toEqual([null, 'Connect Attic', 'Go on without Attic']);
      expect(connected()).toHaveLength(1);
      await flow.unmount();
    }

    // One that never answers is what the list always says of it.
    map = setupMap([none], false, false, 'not_installed');
    const other = await setup();
    await say('not_installed', none, theirs);
    await say('ready', closed, theirs);
    await later(OPENING_MS);
    expect(shows(other)).toEqual([null, 'Try again', 'Go on without this device']);
  });

  it('leaves a press of the person its time, with another computer connected too', async () => {
    map = setupMap([none, theirs], false, false, 'not_installed');
    const flow = await setup();
    await say('not_installed', none, theirs);
    answer = () => setupMap([refused, theirs], false, false, 'ready');
    await say('ready', here(), theirs);
    expect(shows(flow)).toEqual([null, 'Try again', 'Go on without this device']);
    answer = () => setupMap([here({ state: 'connecting', fix: null }), theirs], false, false, 'ready');
    await call(step(flow).onContinue);
    expect(shows(flow)).toEqual([null, 'Connecting…', 'Go on without this device']);
    // A second press by mistake does nothing.
    await call(step(flow).onContinue);
    // Setup goes on by itself after that press, once T3 here has named the machines it links to.
    await sayLooking(machine(), theirs);
    expect([at(flow), ...shows(flow)]).toEqual([2, null, 'Continue', null]);
    await say('ready', machine(), theirs, linkedMachine('Attic'));
    expect([at(flow), ...shows(flow)]).toEqual([2, null, 'Connect Attic', 'Go on without Attic']);
    expect(connected()).toHaveLength(2);
    await call(step(flow).onContinue);
    await say('ready', machine(), theirs, { ...linkedMachine('Attic', { state: 'connected', route: 'tailscale', fix: null }), paired: true });
    expect(at(flow)).toBe(TIDYING_STEP);
  });

  it('goes to a later screen again by its mark, for somebody who went on without T3 before', async () => {
    const flow = await setup();
    await call(step(flow).onWithout);
    await call(byAttr(flow.view(), 'data-onb-dash', 2).onClick);
    expect(shows(flow)).toEqual(['get', 'Get T3 Code', 'Go on without T3']);
    await call(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP).onClick);
    expect(at(flow)).toBe(TOOLS_STEP);
    expect(open).not.toHaveBeenCalled();
  });

  it('shows the same in a replay, where the main button goes on and nothing is connected', async () => {
    const flow = await setup('preview');
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    expect(at(flow)).toBe(2);
    expect(shows(flow)).toEqual(['get', 'Continue', null]);
    await say('ready', here());
    expect(shows(flow)[0]).toBeNull();
    await later(MACHINES_RECHECK_MS);
    expect(connected()).toEqual([]);
    await enter();
    expect([at(flow), open.mock.calls.length]).toEqual([TIDYING_STEP, 0]);

    // Nothing says that it connects either, also with another computer connected.
    map = setupMap([none, theirs], false, false, 'not_installed');
    const other = await setup('preview');
    await call(byType(other.view(), SampleInboxStep).onContinue);
    await say('not_installed', none, theirs);
    await say('ready', closed, theirs);
    expect(step(other).machines.machines!.map(({ connection }) => connection.state)).toEqual(['asleep', 'connected']);
  });
});

describe('what the screen says while there is no T3', () => {
  const words = (state: 'get' | 'open' | 'opening', there: string | null = null, asked = false) => missingT3Words({ state, asked }, there);
  const machines = (over: Partial<Machines> = {}): Machines => ({
    machines: [none], pressed: [], looking: false, tailscale: false, t3: 'not_installed', lost: false, note: null, scanning: false,
    connect: vi.fn(), scan: vi.fn(), reload: vi.fn(), pair: vi.fn(async () => ''), ...over,
  });
  const props = (over: Partial<Step> = {}): Step => {
    const missing = over.missing === undefined ? { state: 'get' as const, asked: false } : over.missing;
    return {
      live: true, machines: machines(), missing, plan: missing ? waitPlan(missing) : { main: { kind: 'continue', label: 'Continue' }, without: null },
      touch: false, onAsk: vi.fn(), onContinue: vi.fn(), onWithout: vi.fn(), onBack: vi.fn(), ...over,
    };
  };

  it('says what T3 Code is for, and what is waited for', () => {
    expect(words('get')).toEqual({
      title: 'Get T3 Code first', copy: `T3 Code is the free app that runs your coding agents, and ${BRAND.name} reads it to show you which of them need you.`,
    });
    expect(words('get', null, true).copy).toBe(`Waiting for T3 Code. Install it and open it once, ${BRAND.name} connects by itself.`);
    expect(words('open')).toEqual({
      title: 'Open T3 Code once', copy: `T3 Code is on this computer, but it has not run yet. Open it, ${BRAND.name} connects by itself.`,
    });
    // A page that is open on another computer
    expect(words('open', 'Studio Mac').copy).toBe(`T3 Code is on Studio Mac, but it has not run yet. Open it there, ${BRAND.name} connects by itself.`);
    expect(words('opening').title).toBe('T3 Code is opening');
  });

  it('marks how far T3 has come, and keeps the way to its page once it was opened', async () => {
    const card = (state: 'get' | 'open' | 'opening', over: Partial<Parameters<typeof MissingT3Card>[0]> = {}) =>
      MissingT3Card({ machines: machines(), missing: { state, asked: false }, name: 'Laptop', there: null, live: true, onAsk: vi.fn(), ...over });
    const marks = (node: ReturnType<typeof card>) => findAll(node, ({ type }) => type === 'li').map(({ props: { 'data-state': state } }) => state);
    expect(marks(card('get'))).toEqual(['now', 'later', 'later']);
    expect(marks(card('open'))).toEqual(['done', 'now', 'later']);
    expect(marks(card('opening'))).toEqual(['done', 'done', 'now']);
    const link = async (over: Partial<Parameters<typeof MissingT3Card>[0]>) => {
      const { markup } = await mount(() => card('get', over));
      return /<a [^>]*data-onb-get[^>]*>([^<]*)/.exec(markup())?.[1].trim() ?? null;
    };
    // The main button is that way at first, and in a replay it is not.
    expect(await link({})).toBeNull();
    expect(await link({ missing: { state: 'get', asked: true } })).toBe('Open the page again');
    expect(await link({ live: false })).toBe('Get T3 Code');
    expect(await link({ missing: { state: 'open', asked: true } })).toBeNull();
  });

  it('names the computer that T3 belongs on when the page is open on another one', async () => {
    const markup = async (hostname: string) => {
      Object.assign(win.location, { hostname });
      return (await mount(() => ConnectT3Step(props()))).markup();
    };
    const line = `T3 Code belongs on Laptop, the computer ${BRAND.name} runs on.`;
    expect(await markup('laptop.example.ts.net')).toContain(line);
    expect(await markup('127.0.0.1')).not.toContain(line);
    // The name setup knows until the machines have been read
    Object.assign(win.location, { hostname: 'phone.example' });
    expect((await mount(() => ConnectT3Step(props({ machines: machines({ machines: null }), hostName: 'build-host' })))).markup())
      .toContain('T3 Code belongs on build-host,');
    // The one that needs no T3 is not the phone.
    expect((await mount(() => ConnectT3Step(props({ missing: null, machines: machines({ machines: [none, theirs] }) })))).markup())
      .toContain(`${BRAND.name} shows what needs you in T3 on Studio. Laptop needs no T3 Code for that.`);
  });

  it('takes a pairing link of another computer right there, and says where that comes from', async () => {
    const screen = await mount(() => ConnectT3Step(props()));
    const toggles = () => findAll(screen.view(), ({ props: { 'data-onb-pair-toggle': toggle } }) => toggle !== undefined);
    expect(toggles()).toHaveLength(1);
    expect(screen.markup()).toContain('My T3 is on another computer');
    const link = { isConnected: true, focus: vi.fn() };
    const next = { focus: vi.fn() };
    vi.stubGlobal('document', { activeElement: {}, body: {}, querySelector: (name: string) => (name === '[data-onb-pair-toggle]' ? next : null) });
    const open = () => call(toggles()[0].props.onClick, { currentTarget: link });
    await open();
    expect(byType(screen.view(), PairMachine)).toMatchObject({ elsewhere: true });
    expect(screen.markup()).toMatch(/In T3 on that computer, open Settings, Sharing &amp; access, .*run <code>t3 pair<\/code> in its terminal\. Paste the link here\./s);
    const close = () => call(byType(screen.view(), PairMachine).onClose);
    await close();
    expect(hasAttr(screen.view(), 'data-onb-pair-panel')).toBe(false);
    // The keyboard is back at the link that opened it, or at the one in its place once T3 came meanwhile.
    expect([link.focus.mock.calls.length, next.focus.mock.calls.length]).toEqual([1, 0]);
    await open();
    link.isConnected = false;
    await close();
    expect([link.focus.mock.calls.length, next.focus.mock.calls.length]).toEqual([1, 1]);
  });

  it('offers that too while T3 is closed here, next to the usual way, and nothing in a replay', async () => {
    const both = await mount(() => ConnectT3Step(props({ missing: null, machines: machines({ machines: [closed], t3: 'ready' }) })));
    expect(findAll(both.view(), ({ props: { 'data-onb-pair-toggle': toggle } }) => toggle !== undefined)).toHaveLength(2);
    expect(both.markup()).toContain(CONNECT_COPY);
    expect(both.markup()).toContain('Add a machine with a pairing link');
    const usual = await mount(() => ConnectT3Step(props({ missing: null, machines: machines({ machines: [machine()], t3: 'ready' }) })));
    expect(usual.markup()).not.toContain('My T3 is on another computer');
    expect((await mount(() => ConnectT3Step(props({ live: false })))).markup()).not.toContain('data-onb-pair-toggle');
  });

  it('says a change aloud that nobody pressed for, and gives the keyboard its place at the title', async () => {
    let now = props();
    const screen = await mount(() => ConnectT3Step(now));
    const aloud = () => /class="sr-only" role="status">([^<]*)</.exec(screen.markup())![1];
    expect(aloud()).toBe('');
    now = props({ missing: { state: 'open', asked: true } });
    await click(byAttr(screen.view(), 'data-onb-pair-toggle'));
    expect(aloud()).toMatch(/^Open T3 Code once\. T3 Code is on this computer/);

    // What had the focus went with the words it stood for.
    const body = {};
    const focus = vi.fn();
    vi.stubGlobal('document', { activeElement: body, body });
    let retitle!: (title: string) => void;
    await mount(() => {
      const [title, set] = useState('One');
      retitle = set;
      return StepLayout({ step: 2, title, copy: '', children: null });
    }, (view) => {
      (findAll(view, ({ type }) => type === 'h1')[0].props.ref as { current: unknown }).current = { focus, closest: () => null };
      return null;
    });
    focus.mockClear();
    await call(retitle, 'Two');
    expect(focus).toHaveBeenCalledTimes(1);
    // A field that somebody writes in keeps it.
    vi.stubGlobal('document', { activeElement: {}, body });
    await call(retitle, 'Three');
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('has a way to T3 in the row of this computer, and nothing to press, once another one is in the list', async () => {
    const row = (one: SetupMapMachine, t3: T3InstallState) => T3SetupMap({ machines: machines({ machines: [one, theirs], t3 }), live: true });
    const { markup } = await mount(() => row(none, 'not_installed'));
    expect(markup()).toContain('No T3 Code here.');
    expect(markup()).toMatch(new RegExp(`<a class="onb-btn"[^>]*href="${T3_DOWNLOAD}"[^>]*>Get T3 Code`));
    const there = await mount(() => row(unopened, 'not_opened'));
    expect(there.markup()).toContain('T3 Code is here, but it has not been opened yet.');
    expect(there.markup()).not.toContain(T3_DOWNLOAD);
    for (const { view } of [await mount(() => row(none, 'not_installed')), there]) expect(hasAttr(view(), 'data-onb-machine-button')).toBe(false);
  });
});
