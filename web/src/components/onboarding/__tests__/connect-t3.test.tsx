import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineConnection, SetupMap, SetupMapMachine } from '@dusk/shared';
import { MACHINES_MOVING_MS, MACHINES_RECHECK_MS, useMachines, type Machines, type MachinesApi } from '@/hooks/use-machines';
import { ApiError } from '@/lib/api';
import { connectedCount, findMachines, machineButton, machineText } from '@/lib/machines';
import { connectPlan, EXAMPLE_MACHINES } from '../connect-step';
import { CONNECT_COPY, ConnectT3Step } from '../ConnectT3Step';
import { ImportPreviewStep } from '../ImportPreviewStep';
import { OnboardingFlow, UNPAIRED_NOTE } from '../OnboardingFlow';
import type { OnboardingMode } from '../onboarding-types';
import { PairMachine } from '../PairMachine';
import { SampleInboxStep } from '../SampleInboxStep';
import { T3SetupMap } from '../T3SetupMap';
import { TidyingStep } from '../TidyingStep';
import { codexPick, linkedMachine, machine, scanResult, setupMap, stateDto } from './fixtures';
import { byAttr, byType, call, click, findAll, hasAttr, key, mount, press, reply, settle, stubWindow, target, type, unmountAll, type Mounted } from './harness';

const ready: Partial<MachineConnection> = { state: 'ready', route: null, fix: 'press' };
const working: Partial<MachineConnection> = { state: 'connecting', route: null, fix: null, reason: null };
const joined: Partial<MachineConnection> = { state: 'connected', route: 'tailscale', fix: null, reason: null };
const asleep: Partial<MachineConnection> = { state: 'asleep', route: null, fix: 'press', reason: 'Asleep or offline. Wake it, then try again.' };

const here = machine();
const newHere = machine({ paired: false, connection: ready });
const studio = linkedMachine('Studio');
const attic = linkedMachine('Attic');
const withState = (m: SetupMapMachine, connection: Partial<MachineConnection>): SetupMapMachine =>
  ({ ...m, paired: m.paired || connection.state === 'connected', connection: { ...m.connection, ...connection } });

const http = vi.fn<typeof fetch>();
let win: ReturnType<typeof stubWindow>;

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
});

afterEach(async () => {
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what step 2\'s buttons do', () => {
  const plan = (machines: SetupMapMachine[] | null, over: Partial<{ looking: boolean; lost: boolean }> = {}) =>
    connectPlan({ machines, looking: false, lost: false, ...over });

  it('connects every machine that can be, and names what going on would leave out', () => {
    expect(plan([newHere])).toEqual({
      main: { kind: 'connect', ids: ['env-here'], label: 'Connect this device' }, without: 'Go on without connecting',
    });
    expect(plan([here, studio])).toEqual({
      main: { kind: 'connect', ids: ['env-studio'], label: 'Connect Studio' }, without: 'Go on without Studio',
    });
    expect(plan([newHere, studio, attic])).toMatchObject({
      main: { ids: ['env-here', 'env-studio', 'env-attic'], label: 'Connect 3 machines' }, without: 'Go on without connecting',
    });
    expect(plan([here, studio, attic])).toMatchObject({ main: { label: 'Connect 2 machines' }, without: 'Go on without 2 machines' });
  });

  it('waits while one connects, tries again what failed, and only then goes on', () => {
    expect(plan([here, withState(studio, working)])).toEqual({ main: { kind: 'wait', label: 'Connecting…' }, without: 'Go on without Studio' });
    expect(plan([here, withState(studio, joined), withState(attic, asleep)])).toEqual({
      main: { kind: 'connect', ids: ['env-attic'], label: 'Try again' }, without: 'Go on without Attic',
    });
    // One that has not been tried yet comes first, and the failed one keeps its own button.
    expect(plan([here, studio, withState(attic, asleep)])).toMatchObject({
      main: { ids: ['env-studio'], label: 'Connect Studio' }, without: 'Go on without 2 machines',
    });
    expect(plan([here, withState(studio, joined)])).toEqual({ main: { kind: 'continue', label: 'Continue' }, without: null });
  });

  it('says it goes on without a machine when nothing here can connect it', () => {
    const refused = { state: 'refused' as const, route: null, reason: 'Its T3 refused.', fix: 'link' as const };
    expect(plan([here, withState(studio, refused)])).toEqual({ main: { kind: 'without', label: 'Go on without Studio' }, without: null });
    expect(plan([machine({ paired: false, connection: { state: 'refused', route: null, reason: 'Another T3.', fix: null } })]))
      .toEqual({ main: { kind: 'without', label: 'Go on without connecting' }, without: null });
  });

  it('does not wait for a machine only a scan or another machine knows, or one turned off', () => {
    const byLink = { state: 'ready' as const, route: null, fix: 'link' as const };
    const found = machine({ environmentId: 'env-found', label: 'Shelf', source: 'tailnet', paired: false, connection: byLink });
    const viaStudio = machine({ environmentId: 'env-via', label: 'Barn', source: 'linked', via: 'Studio', paired: false, connection: byLink });
    const off = machine({ environmentId: 'env-off', label: 'Old laptop', source: 'paired', connection: { state: 'off', route: null } });
    expect(plan([here, found, viaStudio, off])).toEqual({ main: { kind: 'continue', label: 'Continue' }, without: null });
  });

  it('does not go on while machines may still come, or before the server has answered', () => {
    expect(plan([here], { looking: true })).toEqual({ main: { kind: 'wait', label: 'Looking for machines…' }, without: 'Go on without looking' });
    // This device can be connected while its links are still being read.
    expect(plan([newHere], { looking: true })).toMatchObject({ main: { kind: 'connect', label: 'Connect this device' } });
    expect(plan(null)).toEqual({ main: { kind: 'wait', label: 'Looking for your T3…' }, without: 'Go on without connecting' });
    expect(plan(null, { lost: true })).toEqual({ main: { kind: 'reload', label: 'Try again' }, without: 'Go on without connecting' });
  });
});

describe('how a machine stands, in words', () => {
  it('names the route in use, or the server\'s reason, and one button for what puts it right', () => {
    const say = (connection: Partial<MachineConnection>, paired = false) => {
      const m = { ...withState(studio, connection), paired };
      return [machineText(m), machineButton(m)];
    };
    expect(say(ready)).toEqual(['Not connected yet', 'Connect']);
    expect(say(working)).toEqual(['Connecting…', null]);
    expect(say(joined, true)).toEqual(['Connected over Tailscale', null]);
    expect(say({ ...joined, route: 't3_connect' }, true)).toEqual(['Connected over T3 Connect', null]);
    expect(say(asleep)).toEqual(['Asleep or offline. Wake it, then try again.', 'Try again']);
    expect(say({ state: 'read_only', route: 'lan', reason: 'It can be read, but not answered.', fix: 'press' }, true))
      .toEqual(['It can be read, but not answered.', 'Allow replies']);
    expect(say({ state: 'refused', route: null, reason: 'Its T3 ended the connection.', fix: 'press' }, true))
      .toEqual(['Its T3 ended the connection.', 'Connect again']);
    expect(say({ state: 'refused', route: null, reason: 'Its T3 refused.', fix: 'press' })).toEqual(['Its T3 refused.', 'Try again']);
    expect(say({ ...ready, fix: 'link' })).toEqual(['Not connected yet', 'Pair with a link']);
    expect(say({ state: 'off', route: null, fix: null }, true)).toEqual(['Turned off.', null]);
    // This device needs no route name, because there is only one.
    expect(machineText(here)).toBe('Connected');
  });

  it('counts the connected ones, and finds a machine by its name or by the one that links to it', () => {
    const readable = withState(studio, { state: 'read_only', route: 'lan' });
    expect(connectedCount([here, readable, attic])).toBe('2 of 3 connected');
    const barn = machine({ environmentId: 'env-barn', label: 'Barn', source: 'linked', via: 'Studio', paired: false, connection: ready });
    const all = [here, studio, barn];
    expect(findMachines(all, ' STUD ')).toEqual([studio, barn]);
    expect(findMachines(all, 'laptop')).toEqual([here, studio]);
    expect(findMachines(all, '')).toEqual(all);
  });
});

/** A server that keeps the machines and what was asked of it. */
function server(machines: SetupMapMachine[], looking = false) {
  const calls: string[] = [];
  const state = { map: setupMap(machines, looking), refuse: null as string | null };
  const set = (id: string, connection: Partial<MachineConnection>) => {
    state.map = { ...state.map, machines: state.map.machines.map((m) => (m.environmentId === id ? withState(m, connection) : m)) };
  };
  const api: MachinesApi = {
    setupMap: vi.fn(async () => {
      calls.push('map');
      if (state.refuse) throw new TypeError(state.refuse);
      return state.map;
    }),
    connect: vi.fn(async (ids) => {
      calls.push(`connect ${ids.join(' ')}`);
      if (state.refuse) throw new TypeError(state.refuse);
      for (const id of ids) set(id, working);
      return state.map;
    }),
    scanTailnet: vi.fn(async () => state.map),
    pair: vi.fn(async () => ({ environment: { name: 'Studio' } })),
  };
  return { state, set, api, calls };
}

const later = async (ms: number) => {
  await act(async () => vi.advanceTimersByTime(ms));
  await settle();
};

describe('the machines a screen shows', () => {
  let shown: Machines;
  const open = async (api: MachinesApi, isOpen = () => true) => {
    const screen = await mount(() => { shown = useMachines(isOpen(), api); return null; });
    await settle();
    return screen;
  };
  const state = (id: string) => shown.machines?.find((m) => m.environmentId === id)?.connection.state;

  it('shows a press at once, follows it every second, and rests once it has ended', async () => {
    vi.useFakeTimers();
    const { api, calls, set } = server([here, studio]);
    await open(api);
    let answer!: (map: SetupMap) => void;
    api.connect = () => new Promise((resolve) => { answer = resolve; });
    await act(async () => shown.connect(['env-studio']));
    expect(state('env-studio')).toBe('connecting');
    // No answer from before the press may say that nothing happened, so none is asked for.
    const before = calls.length;
    await later(MACHINES_RECHECK_MS * 2);
    expect(calls).toHaveLength(before);
    expect(state('env-studio')).toBe('connecting');

    set('env-studio', working);
    await act(async () => answer(setupMap([here, withState(studio, working)])));
    await later(MACHINES_MOVING_MS);
    expect(calls).toHaveLength(before + 1);
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(state('env-studio')).toBe('connected');
    const settled = calls.length;
    await later(MACHINES_MOVING_MS * 2);
    expect(calls).toHaveLength(settled);
    await later(MACHINES_RECHECK_MS);
    expect(calls.length).toBeGreaterThan(settled);
  });

  it('keeps following a press after the screen closed, and stops asking when nothing moves', async () => {
    vi.useFakeTimers();
    const { api, calls, set } = server([here, studio]);
    let isOpen = true;
    let rerender!: () => void;
    const { useState } = await import('react');
    await mount(() => {
      const [, setTick] = useState(0);
      rerender = () => setTick((n) => n + 1);
      shown = useMachines(isOpen, api);
      return null;
    });
    await settle();
    await act(async () => shown.connect(['env-studio']));
    await settle();
    isOpen = false;
    await act(async () => rerender());
    await settle();
    const closed = calls.length;
    await later(MACHINES_MOVING_MS);
    expect(calls.length).toBeGreaterThan(closed);
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(state('env-studio')).toBe('connected');
    const settled = calls.length;
    await later(MACHINES_RECHECK_MS * 3);
    expect(calls).toHaveLength(settled);
  });

  it('never lets a late answer replace a newer one', async () => {
    const { api } = server([here, studio]);
    const answers: Array<(map: SetupMap) => void> = [];
    api.setupMap = () => new Promise((resolve) => answers.push(resolve));
    await open(api);
    await act(async () => shown.reload());
    await act(async () => answers.at(-1)!(setupMap([here, withState(studio, joined)])));
    await act(async () => answers[0](setupMap([here, studio])));
    expect(state('env-studio')).toBe('connected');
  });

  it('says when the server does not answer, keeps the list, and gives its own words when it has some', async () => {
    vi.useFakeTimers();
    const { api, state: kept } = server([here, studio]);
    await open(api);
    kept.refuse = 'fetch failed';
    await act(async () => shown.connect(['env-studio']));
    await settle();
    // The browser's words mean nothing to a person.
    expect(shown.note).toBe('Dusk did not answer. Try again.');
    expect(state('env-studio')).toBe('ready');
    await later(MACHINES_RECHECK_MS);
    expect(shown.lost).toBe(true);
    expect(shown.machines).toHaveLength(2);
    kept.refuse = null;
    await later(MACHINES_RECHECK_MS);
    expect(shown.lost).toBe(false);

    const refusal = async (error: Error) => {
      api.pair = async () => { throw error; };
      let said = '';
      await act(async () => shown.pair({ mode: 'direct', link: 'x' }).then(() => {}, (err: Error) => { said = err.message; }));
      return said;
    };
    expect(await refusal(new ApiError('That code has expired.', 400))).toBe('That code has expired.');
    expect(await refusal(new TypeError('fetch failed'))).toBe('Dusk did not answer. Try again.');
  });

  it('looks on the tailnet only when asked, and says when it finds nothing', async () => {
    const { api } = server([here]);
    await open(api);
    expect(api.scanTailnet).not.toHaveBeenCalled();
    await act(async () => shown.scan());
    await settle();
    expect(shown.note).toBe('No other T3 found on your tailnet.');
    const found = machine({ environmentId: 'env-found', label: 'Shelf', source: 'tailnet', paired: false, connection: { ...ready, fix: 'link' } });
    api.scanTailnet = async () => setupMap([here, found]);
    await act(async () => shown.scan());
    await settle();
    expect(shown.note).toBeNull();
    expect(shown.machines).toHaveLength(2);
  });
});

describe('step 2 in setup', () => {
  const step = (flow: Mounted) => byAttr(flow.view(), 'data-onb-step')['data-onb-step'];
  const main = (flow: Mounted) => byType(flow.view(), ConnectT3Step) as unknown as Parameters<typeof ConnectT3Step>[0];
  const scans = () => http.mock.calls.filter(([url]) => String(url) === '/api/onboarding/scan-preview').map(([, init]) => JSON.parse(String(init?.body)) as { refresh: boolean });

  /** Setup at step 2 of a first run, over a server that keeps the machines. */
  async function atConnect(machines: SetupMapMachine[], { mode = 'first-run' as OnboardingMode, looking = false } = {}) {
    vi.useFakeTimers();
    const kept = server(machines, looking);
    http.mockImplementation(async (url, init) => {
      const name = `${init?.method ?? 'GET'} ${String(url)}`;
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (name === 'GET /api/environments/setup-map') return reply(await kept.api.setupMap());
      if (name === 'POST /api/environments/connect') return reply(await kept.api.connect(body.environmentIds as string[]));
      if (name === 'POST /api/onboarding/scan-preview') return reply({ ok: true, preview: scanResult() });
      if (name === 'PATCH /api/onboarding/state') return reply({ ok: true, state: stateDto({ status: 'in_progress' }) });
      throw new Error(`Unexpected request ${name}`);
    });
    const flow = await mount(() => OnboardingFlow({
      mode, state: stateDto({ status: 'in_progress', currentStep: 2 }), dark: false, onToggleTheme: () => {}, onDone: () => {},
    }));
    await settle();
    return { ...kept, flow, presses: () => kept.calls.filter((c) => c.startsWith('connect')) };
  }

  it('stays while a listed machine is not connected, connects it, and moves on once it is', async () => {
    const { flow, set, presses } = await atConnect([here, studio]);
    expect(main(flow).plan.main.label).toBe('Connect Studio');
    await call(main(flow).onContinue);
    await settle();
    expect(presses()).toEqual(['connect env-studio']);
    expect(step(flow)).toBe(2);
    expect(main(flow).plan.main).toEqual({ kind: 'wait', label: 'Connecting…' });
    // Pressing again while it connects starts nothing more and goes nowhere.
    await call(main(flow).onContinue);
    await later(MACHINES_MOVING_MS * 3);
    expect(presses()).toHaveLength(1);
    expect(step(flow)).toBe(2);

    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(3);
    // The import screen reads T3 again, so the new machine's threads are there.
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: false }, { workspaceOverrides: [], refresh: true }]);
  });

  it('keeps what failed on screen with its reason, and goes on without it only by the button that says so', async () => {
    const { flow, set, presses } = await atConnect([newHere, studio, attic]);
    expect(main(flow).plan.main.label).toBe('Connect 3 machines');
    await call(main(flow).onContinue);
    expect(presses()).toEqual(['connect env-here env-studio env-attic']);
    set('env-here', { ...joined, route: 'local' });
    set('env-studio', joined);
    set('env-attic', asleep);
    await later(MACHINES_MOVING_MS * 2);
    expect(step(flow)).toBe(2);
    expect(flow.markup()).toContain('Asleep or offline. Wake it, then try again.');
    expect(flow.markup()).toContain('2 of 3 connected');
    expect(main(flow).plan).toEqual({ main: { kind: 'connect', ids: ['env-attic'], label: 'Try again' }, without: 'Go on without Attic' });
    // It woke up by itself later. Nothing moves without a press.
    set('env-attic', joined);
    await later(MACHINES_RECHECK_MS);
    expect(step(flow)).toBe(2);
    expect(main(flow).plan.main.label).toBe('Continue');
    set('env-attic', asleep);
    await later(MACHINES_RECHECK_MS);
    // The second click of a double-click lands on the screen that is leaving, and skips nothing.
    const without = main(flow).onWithout;
    await call(without);
    await call(without);
    expect(step(flow)).toBe(3);
    expect(presses()).toHaveLength(1);
    expect(flow.markup()).not.toContain(UNPAIRED_NOTE);
  });

  it('does the same from Enter and from the marker of step 3', async () => {
    const { flow, set, presses } = await atConnect([here, studio]);
    await press(win, 'keydown', { key: 'Enter', target: target('none') });
    await settle();
    expect(presses()).toHaveLength(1);
    expect(step(flow)).toBe(2);
    set('env-studio', asleep);
    await later(MACHINES_MOVING_MS);
    await call(main(flow).onWithout);
    expect(step(flow)).toBe(3);
    // Coming back later, the marker connects as the button does, whatever was chosen before.
    await call(byType(flow.view(), ImportPreviewStep).onBack);
    await click(byAttr(flow.view(), 'data-onb-dash', 3));
    await settle();
    expect(presses()).toHaveLength(2);
    expect(step(flow)).toBe(2);
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(3);
  });

  it('follows a press after the person went on, and reads T3 again quietly when the machine connects', async () => {
    const { flow, set } = await atConnect([here, studio]);
    await call(main(flow).onContinue);
    await settle();
    await call(main(flow).onWithout);
    expect(step(flow)).toBe(3);
    const reads = scans().length;
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(scans().slice(reads)).toEqual([{ workspaceOverrides: [], refresh: true }]);
    expect(byType(flow.view(), ImportPreviewStep).scan).toMatchObject({ status: 'ready' });
    expect(step(flow)).toBe(3);
  });

  it('brings the threads of a machine that is connected in another window while the import step is open', async () => {
    const { flow, set, calls } = await atConnect([here, withState(studio, asleep)]);
    await call(main(flow).onWithout);
    expect(step(flow)).toBe(3);
    const reads = scans().length;
    await later(MACHINES_RECHECK_MS * 2);
    expect(scans()).toHaveLength(reads);
    set('env-studio', joined);
    await later(MACHINES_RECHECK_MS);
    expect(scans().slice(reads)).toEqual([{ workspaceOverrides: [], refresh: true }]);
    expect(byType(flow.view(), ImportPreviewStep).scan).toMatchObject({ status: 'ready' });
    expect(step(flow)).toBe(3);
    // Past the import step nobody asks any more.
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    await settle();
    const asked = calls.length;
    await later(MACHINES_RECHECK_MS * 3);
    expect(calls).toHaveLength(asked);
  });

  it('reads T3 again for a machine that was connected as setup opened, went away and comes back', async () => {
    const { flow, set } = await atConnect([here, withState(studio, joined)]);
    await call(main(flow).onContinue);
    expect(step(flow)).toBe(3);
    const reads = scans().length;
    set('env-studio', asleep);
    await later(MACHINES_RECHECK_MS);
    expect(scans()).toHaveLength(reads);
    set('env-studio', joined);
    await later(MACHINES_RECHECK_MS);
    expect(scans().slice(reads)).toEqual([{ workspaceOverrides: [], refresh: true }]);
    expect(step(flow)).toBe(3);
  });

  it('brings the plans of this device to the tidying step when it connects only then, and keeps the pick', async () => {
    const { flow, set } = await atConnect([newHere]);
    await call(main(flow).onContinue);
    await call(main(flow).onWithout);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    await settle();
    expect(step(flow)).toBe(4);
    await call(byType(flow.view(), TidyingStep).onPick, codexPick);
    const reads = scans().length;
    set('env-here', { ...joined, route: 'local' });
    await later(MACHINES_MOVING_MS);
    expect(scans().slice(reads)).toEqual([{ workspaceOverrides: [], refresh: true }]);
    expect(flow.markup()).toContain('Tidy with Codex');
    expect(flow.markup()).not.toContain(UNPAIRED_NOTE);
    expect(step(flow)).toBe(4);
  });

  it('stays where the person went when a press ends after they left', async () => {
    const { flow, set } = await atConnect([here, studio]);
    await call(main(flow).onContinue);
    await call(main(flow).onBack);
    expect(step(flow)).toBe(1);
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(1);
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await later(MACHINES_RECHECK_MS);
    expect(step(flow)).toBe(2);
  });

  it('leaves going on to the person after a row\'s own button', async () => {
    const { flow, set } = await atConnect([here, withState(studio, { state: 'read_only', route: 'tailscale', reason: 'It can be read, but not answered.', fix: 'press' })]);
    // Readable is connected, so setup does not wait for it.
    expect(main(flow).plan.main.kind).toBe('continue');
    await act(async () => main(flow).machines.connect(['env-studio']));
    await settle();
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(2);
  });

  it('says on every later screen that this device is not connected, until it is', async () => {
    const { flow, set } = await atConnect([newHere]);
    // Nothing is read before it is connected, because only the sample threads are there.
    expect(scans()).toEqual([]);
    await call(main(flow).onContinue);
    set('env-here', { state: 'refused', route: null, fix: 'press', reason: 'T3 is not answering on this device. Open T3, then try again.' });
    await later(MACHINES_MOVING_MS);
    expect(flow.markup()).toContain('T3 is not answering on this device. Open T3, then try again.');
    await call(main(flow).onWithout);
    expect(step(flow)).toBe(3);
    expect(scans()).toEqual([{ workspaceOverrides: [], refresh: false }]);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
    await call(byType(flow.view(), ImportPreviewStep).onContinue);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
    // The person opens T3, comes back and presses Try again.
    await click(byAttr(flow.view(), 'data-onb-dash', 2));
    await call(main(flow).onContinue);
    set('env-here', { ...joined, route: 'local' });
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(3);
    expect(flow.markup()).not.toContain(UNPAIRED_NOTE);
    expect(scans().at(-1)).toEqual({ workspaceOverrides: [], refresh: true });
  });

  it('changes nothing in a replay, and marks its examples', async () => {
    const { flow, presses } = await atConnect([here], { mode: 'preview' });
    await call(byType(flow.view(), SampleInboxStep).onContinue);
    await settle();
    const html = flow.markup();
    expect(html).toContain('1 of 1 connected');
    for (const example of EXAMPLE_MACHINES) expect(html).toContain(example.label);
    expect(html.match(/>Example</g)).toHaveLength(EXAMPLE_MACHINES.length);
    expect(html).not.toContain('data-onb-machine-button');
    expect(html).not.toContain('data-onb-pair-toggle');
    expect(html).not.toContain('data-onb-scan-tailnet');
    await call(main(flow).onContinue);
    expect(step(flow)).toBe(3);
    expect(presses()).toEqual([]);
    await unmountAll();

    // With real machines beside this device it needs no examples, and connects none of them.
    const more = await atConnect([here, studio], { mode: 'preview' });
    await call(byType(more.flow.view(), SampleInboxStep).onContinue);
    await settle();
    expect(more.flow.markup()).toContain('1 of 2 connected');
    expect(more.flow.markup()).not.toContain('Example');
    await call(main(more.flow).onContinue);
    expect(step(more.flow)).toBe(3);
    expect(more.presses()).toEqual([]);
  });
});

describe('the list of machines', () => {
  const machines = (over: Partial<Machines> = {}): Machines => ({
    machines: [here, studio], looking: false, lost: false, note: null, scanning: false,
    connect: vi.fn(), scan: vi.fn(), reload: vi.fn(), pair: vi.fn(async () => 'Connected Studio.'), ...over,
  });
  const focus = vi.fn();
  /** A press as the browser sends it, from a button inside a row. */
  const pressRow = (props: ReturnType<typeof byAttr>) =>
    call(props.onClick, { currentTarget: { closest: () => ({ focus }) } });

  it('shows each machine with its state and one button that says what it does', async () => {
    const list = machines({ machines: [here, studio, withState(attic, asleep)] });
    const screen = await mount(() => T3SetupMap({ machines: list, live: true }));
    const html = screen.markup();
    expect(html).toContain('1 of 3 connected');
    expect(html).toContain('This device');
    expect(html).toContain('Asleep or offline. Wake it, then try again.');
    expect(findAll(screen.view(), (el) => el.props['data-onb-machine-button'] !== undefined)).toHaveLength(2);
    const connect = byAttr(screen.view(), 'data-onb-machine-button', 'env-studio');
    expect(connect['aria-label']).toBe('Connect, Studio');
    focus.mockClear();
    await pressRow(connect);
    expect(list.connect).toHaveBeenCalledWith(['env-studio']);
    // The button is gone after the press, so its row keeps the keyboard's place.
    expect(focus).toHaveBeenCalledTimes(1);
    await click(byAttr(screen.view(), 'data-onb-scan-tailnet', true));
    expect(list.scan).toHaveBeenCalledTimes(1);
  });

  it('asks for a pairing link in the row of a machine that needs one, and no code goes to its found address', async () => {
    const found = machine({ environmentId: 'env-found', label: 'Shelf', source: 'tailnet', paired: false, connection: { ...ready, fix: 'link' } });
    const list = machines({ machines: [here, found] });
    const screen = await mount(() => T3SetupMap({ machines: list, live: true }));
    expect(byAttr(screen.view(), 'data-onb-machine-button', 'env-found')['aria-label']).toBe('Pair with a link, Shelf');
    await pressRow(byAttr(screen.view(), 'data-onb-machine-button', 'env-found'));
    expect(list.connect).not.toHaveBeenCalled();
    expect(hasAttr(screen.view(), 'data-onb-machine-button', 'env-found')).toBe(false);
    expect(byType(screen.view(), PairMachine).machine).toBe(found);
    focus.mockClear();
    await call(byType(screen.view(), PairMachine).onClose, { closest: () => ({ focus }) });
    expect(hasAttr(screen.view(), 'data-onb-machine-button', 'env-found')).toBe(true);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('says it is looking, and what went wrong', async () => {
    const show = async (over: Partial<Machines>) => (await mount(() => T3SetupMap({ machines: machines(over), live: true }))).markup();
    expect(await show({ machines: null })).toContain('Looking for your T3…');
    expect(await show({ looking: true })).toContain('Looking for the machines your T3 links to…');
    expect(await show({ note: 'No other T3 found on your tailnet.' })).toContain('No other T3 found on your tailnet.');
    expect(await show({ machines: null, lost: true })).toContain('Dusk does not answer.');
    expect(await show({ scanning: true })).toContain('Looking on your tailnet…');
  });
});

describe('pairing with a link or a code', () => {
  it('takes a link, or an address and a code, and says what happened', async () => {
    const onPair = vi.fn(async () => 'Connected Studio.');
    const onClose = vi.fn();
    const form = await mount(() => PairMachine({ onPair, onClose }));
    await click(byAttr(form.view(), 'data-onb-pair-submit'));
    expect(form.markup()).toContain('Paste a pairing link first.');
    // The longest link the server takes fits.
    expect(byAttr(form.view(), 'data-onb-pair-input').maxLength).toBe(8192);
    await type(byAttr(form.view(), 'data-onb-pair-input'), ' https://studio.example/pair#token=abc ');
    expect(await key(byAttr(form.view(), 'data-onb-pair-input'), 'Enter')).toMatchObject({ prevented: true });
    expect(onPair).toHaveBeenLastCalledWith({ mode: 'direct', link: 'https://studio.example/pair#token=abc' });
    expect(form.markup()).toContain('Connected Studio.');

    await click(byAttr(form.view(), 'data-onb-pair-kind', 'code'));
    await type(byAttr(form.view(), 'data-onb-pair-input'), ' K7Q2-9XPA ');
    await click(byAttr(form.view(), 'data-onb-pair-submit'));
    expect(form.markup()).toContain('Enter the machine&#x27;s address first.');
    expect(onPair).toHaveBeenCalledTimes(1);
    // The example address is an https one, the scheme a machine across the network should use.
    expect(byAttr(form.view(), 'data-onb-pair-url').placeholder).toBe('Machine address, such as https://192.168.1.20:3773');
    await type(byAttr(form.view(), 'data-onb-pair-url'), ' https://192.168.1.20:3773 ');
    await click(byAttr(form.view(), 'data-onb-pair-submit'));
    expect(onPair).toHaveBeenLastCalledWith({ mode: 'direct', code: 'K7Q2-9XPA', url: 'https://192.168.1.20:3773' });
    // Escape closes the form, not setup.
    expect(await key(byAttr(form.view(), 'data-onb-pair-input'), 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('expects the machine it was opened for, and keeps the link when it is refused', async () => {
    const onPair = vi.fn(async (): Promise<string> => { throw new Error('That code has expired.'); });
    const form = await mount(() => PairMachine({ machine: studio, onPair, onClose: vi.fn() }));
    expect(hasAttr(form.view(), 'data-onb-pair-kind')).toBe(false);
    expect(form.markup()).toContain('In T3 on Studio, open Settings, Sharing &amp; access, and create a pairing link.');
    await type(byAttr(form.view(), 'data-onb-pair-input'), 'https://studio.example/pair#token=abc');
    await click(byAttr(form.view(), 'data-onb-pair-submit'));
    expect(onPair).toHaveBeenCalledWith({ mode: 'direct', link: 'https://studio.example/pair#token=abc', environmentId: 'env-studio' });
    expect(form.markup()).toContain('That code has expired.');
    expect(byAttr(form.view(), 'data-onb-pair-input').value).toBe('https://studio.example/pair#token=abc');
  });
});

describe('the connect screen', () => {
  it('says what connecting does, and offers a pairing link only in a first run', async () => {
    const machines: Machines = {
      machines: [here], looking: false, lost: false, note: null, scanning: false,
      connect: vi.fn(), scan: vi.fn(), reload: vi.fn(), pair: vi.fn(async () => ''),
    };
    const props = {
      machines, plan: connectPlan(machines), touch: false, onContinue: vi.fn(), onWithout: vi.fn(), onBack: vi.fn(),
    };
    const screen = await mount(() => ConnectT3Step({ live: true, ...props }));
    expect(screen.markup()).toContain(CONNECT_COPY);
    expect(hasAttr(screen.view(), 'data-onb-without')).toBe(false);
    await click(byAttr(screen.view(), 'data-onb-pair-toggle'));
    expect(byType(screen.view(), PairMachine).machine).toBeUndefined();
    const waiting = await mount(() => ConnectT3Step({
      live: true, ...props, plan: { main: { kind: 'wait', label: 'Connecting…' }, without: 'Go on without Studio' },
    }));
    const button = byAttr(waiting.view(), 'data-onb-continue');
    // It keeps the keyboard's place while it waits, so it is not `disabled`.
    expect(button).toMatchObject({ 'aria-disabled': true, 'aria-busy': true, 'data-onb-continue-kind': 'wait' });
    expect(button.disabled).toBeUndefined();
    await click(byAttr(waiting.view(), 'data-onb-without'));
    expect(props.onWithout).toHaveBeenCalledTimes(1);
  });
});
