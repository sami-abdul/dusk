import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, type MachineConnection, type RouteKind, type SetupMap, type SetupMapMachine } from '@dusk/shared';
import { MACHINES_MOVING_MS, MACHINES_RECHECK_MS, useMachines, type Machines, type MachinesApi } from '@/hooks/use-machines';
import { ApiError } from '@/lib/api';
import { connectedCount, findMachines, isRead, machineButton, machineText } from '@/lib/machines';
import { NoAnswerError } from '@/lib/reach';
import { connectPlan, EXAMPLE_MACHINES } from '../connect-step';
import { CONNECT_COPY, ConnectT3Step } from '../ConnectT3Step';
import { ConnectorsStep } from '../ConnectorsStep';
import { TIDYING_STEP, TOOLS_STEP } from '../flow-state';
import { ImportPreviewStep } from '../ImportPreviewStep';
import { CONNECTING_RESCAN_FOR_MS, CONNECTING_RESCAN_MS, OnboardingFlow, READ_ONLY_NOTE, UNPAIRED_NOTE } from '../OnboardingFlow';
import type { OnboardingMode } from '../onboarding-types';
import { PairMachine } from '../PairMachine';
import { SampleInboxStep } from '../SampleInboxStep';
import { T3SetupMap } from '../T3SetupMap';
import { TidyingStep } from '../TidyingStep';
import { codexPick, linkedMachine, machine, pushStatus, scanResult, setupMap, stateDto } from './fixtures';
import { byAttr, byType, call, click, findAll, hasAttr, key, mount, press, reply, settle, stubWindow, target, type, unmountAll, type Mounted } from './harness';

const ready: Partial<MachineConnection> = { state: 'ready', route: null, fix: 'press' };
const working: Partial<MachineConnection> = { state: 'connecting', route: null, fix: null, reason: null };
const joined: Partial<MachineConnection> = { state: 'connected', route: 'tailscale', fix: null, reason: null };
const asleep: Partial<MachineConnection> = { state: 'asleep', route: null, fix: 'press', reason: 'Asleep, offline, or T3 is closed there. Check it, then try again.' };
const readOnly: Partial<MachineConnection> = { state: 'read_only', route: 'tailscale', fix: 'press', reason: 'It can be read, but not answered.' };
/** This device while its T3 is closed. */
const closed: Partial<MachineConnection> = {
  state: 'history', route: null, fix: 'press', reason: 'Its threads show, but cannot be answered yet. Open T3, then try again.',
};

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
    // Another one that is on its way by itself, as after Tailscale came on, holds up none that can be connected now.
    expect(plan([here, withState(attic, working), studio])).toEqual({
      main: { kind: 'connect', ids: ['env-studio'], label: 'Connect Studio' }, without: 'Go on without 2 machines',
    });
    expect(plan([here, withState(attic, working), withState(studio, asleep)])).toMatchObject({ main: { kind: 'wait' } });
    // One that has not been tried yet comes first, and the failed one keeps its own button.
    expect(plan([here, studio, withState(attic, asleep)])).toMatchObject({
      main: { ids: ['env-studio'], label: 'Connect Studio' }, without: 'Go on without 2 machines',
    });
    expect(plan([here, withState(studio, joined)])).toEqual({ main: { kind: 'continue', label: 'Continue' }, without: null });
  });

  it('does not go on by itself while one can be read and not answered, and says what is left out', () => {
    expect(plan([here, withState(studio, readOnly)])).toEqual({
      main: { kind: 'connect', ids: ['env-studio'], label: 'Allow replies on Studio' }, without: 'Go on without replies to Studio',
    });
    expect(plan([here, withState(studio, readOnly), withState(attic, readOnly)])).toMatchObject({
      main: { ids: ['env-studio', 'env-attic'], label: 'Allow replies on 2 machines' }, without: 'Go on without replies to 2 machines',
    });
    // One press connects a new machine and allows replies on the other.
    expect(plan([here, withState(studio, readOnly), attic])).toMatchObject({
      main: { ids: ['env-studio', 'env-attic'], label: 'Connect 2 machines' }, without: 'Go on as they are',
    });
    // Its T3 gives the right to answer only with a link, so going on without it is the choice left.
    expect(plan([here, withState(studio, { ...readOnly, fix: 'link' })])).toEqual({
      main: { kind: 'without', label: 'Go on without replies to Studio' }, without: null,
    });
    // This device, while its T3 is closed and only its history can be read.
    expect(plan([withState(here, closed)])).toEqual({
      main: { kind: 'connect', ids: ['env-here'], label: 'Try again' }, without: 'Go on without replies to this device',
    });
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
    expect(say(ready)).toEqual(['Connects over Tailscale. After that, T3 Connect works too, if it is on there.', 'Connect']);
    expect(say(working)).toEqual(['Connecting…', null]);
    expect(say(joined, true)).toEqual(['Connected over Tailscale', null]);
    expect(say({ ...joined, route: 't3_connect' }, true)).toEqual(['Connected over T3 Connect', null]);
    expect(say(asleep)).toEqual(['Asleep, offline, or T3 is closed there. Check it, then try again.', 'Try again']);
    expect(say(readOnly, true)).toEqual(['It can be read, but not answered.', 'Allow replies']);
    expect(say(closed, true)).toEqual(['Its threads show, but cannot be answered yet. Open T3, then try again.', 'Try again']);
    expect(say({ state: 'refused', route: null, reason: 'Its T3 ended the connection.', fix: 'press' }, true))
      .toEqual(['Its T3 ended the connection.', 'Connect again']);
    expect(say({ state: 'refused', route: null, reason: 'Its T3 refused.', fix: 'press' })).toEqual(['Its T3 refused.', 'Try again']);
    expect(say({ ...ready, fix: 'link' })).toEqual(['Not connected yet', 'Pair with a link']);
    expect(say({ state: 'off', route: null, fix: null }, true)).toEqual(['Turned off.', null]);
    // This device needs no route name, because there is only one.
    expect(machineText(here)).toBe('Connected');
    expect(machineText(newHere)).toBe('Not connected yet');
  });

  it('says before a press which way it goes, and what T3 Connect does afterwards', () => {
    const way = (...kinds: RouteKind[]) => machineText({ ...studio, routes: kinds.map((kind) => ({ kind, origin: null })) });
    const after = 'After that, T3 Connect works too, if it is on there.';
    expect(way('tailscale')).toBe(`Connects over Tailscale. ${after}`);
    expect(way('lan', 'tailscale')).toBe(`Connects over Tailscale or LAN. ${after}`);
    // T3 has its T3 Connect address already, so the first connection needs nothing else.
    expect(way('t3_connect', 'tailscale')).toBe('Connects over Tailscale or T3 Connect.');
    expect(way('t3_connect')).toBe('Connects over T3 Connect.');
    // T3 only named it so far.
    expect(way()).toBe('Not connected yet');
  });

  it('says what takes over when the route in use stops, and which better one it switches to', () => {
    const uses = (connection: Partial<MachineConnection>) => machineText(withState(studio, { ...joined, ...connection }));
    expect(uses({ reserve: ['t3_connect'] })).toBe('Connected over Tailscale. T3 Connect takes over if that stops.');
    expect(uses({ reserve: ['lan', 't3_connect'] })).toBe('Connected over Tailscale. LAN or T3 Connect takes over if that stops.');
    expect(uses({ route: 't3_connect', better: 'tailscale' })).toBe('Connected over T3 Connect. Switches to Tailscale when that answers.');
    expect(uses({ route: 'lan', reserve: ['t3_connect'], better: 'tailscale' }))
      .toBe('Connected over LAN. T3 Connect takes over if that stops. Switches to Tailscale when that answers.');
    // LAN answers already, so for the moment until it is in use it is also the one that would take over.
    expect(uses({ route: 't3_connect', reserve: ['lan'], better: 'lan' })).toBe('Connected over T3 Connect. Switches to LAN when that answers.');
  });

  it('counts the connected ones, and finds a machine by its name or by the one that links to it', () => {
    // One that cannot be answered does not count.
    expect(connectedCount([here, withState(studio, readOnly), attic])).toBe('1 of 3 connected');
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
  const state = {
    map: setupMap(machines, looking), refuse: null as Error | null,
    /** Machines that can be read, and whose threads a read of T3 does not find yet. */
    sending: [] as string[],
    /** A read of T3 fails. */
    unread: false,
  };
  const set = (id: string, connection: Partial<MachineConnection>) => {
    state.map = { ...state.map, machines: state.map.machines.map((m) => (m.environmentId === id ? withState(m, connection) : m)) };
  };
  const api: MachinesApi = {
    setupMap: vi.fn(async () => {
      calls.push('map');
      if (state.refuse) throw state.refuse;
      return state.map;
    }),
    connect: vi.fn(async (ids) => {
      calls.push(`connect ${ids.join(' ')}`);
      if (state.refuse) throw state.refuse;
      for (const id of ids) set(id, working);
      return state.map;
    }),
    scanTailnet: vi.fn(async () => state.map),
    pair: vi.fn(async () => ({ environment: { name: 'Studio' }, canReply: true })),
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
    kept.refuse = new TypeError('fetch failed');
    await act(async () => shown.connect(['env-studio']));
    await settle();
    // The browser's words mean nothing to a person.
    expect(shown.note).toBe('Dusk did not answer. Try again.');
    expect(state('env-studio')).toBe('ready');
    await later(MACHINES_RECHECK_MS);
    expect(shown.lost).toBe(true);
    expect(shown.machines).toHaveLength(2);
    // When nothing answers at all, the line on top of the page says so, and this list says no more.
    kept.refuse = new NoAnswerError(null);
    await later(MACHINES_RECHECK_MS);
    expect(shown.lost).toBe(false);
    expect(shown.machines).toHaveLength(2);
    kept.refuse = new TypeError('fetch failed');
    await later(MACHINES_RECHECK_MS);
    expect(shown.lost).toBe(true);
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

  it('keeps what went wrong with a press until something about its machines changes, and never takes the word of a look for it', async () => {
    vi.useFakeTimers();
    const { api, state: kept, set } = server([here, studio, attic]);
    await open(api);
    const fail = async (words: string, ...ids: string[]) => {
      kept.refuse = new ApiError(words, 404);
      await act(async () => shown.connect(ids));
      await settle();
      kept.refuse = null;
      expect(shown.note).toBe(words);
    };
    await fail('Machine not found.', 'env-studio', 'env-attic');
    // Another machine moves, so the page asks every second.
    set('env-here', working);
    await later(MACHINES_RECHECK_MS);
    await later(MACHINES_MOVING_MS);
    expect([state('env-here'), shown.note]).toEqual(['connecting', 'Machine not found.']);
    // T3 no longer links to one of the two.
    kept.map = { ...kept.map, machines: kept.map.machines.filter((m) => m.environmentId !== 'env-attic') };
    await later(MACHINES_MOVING_MS);
    expect(shown.note).toBeNull();

    let look!: (map: SetupMap) => void;
    api.scanTailnet = () => new Promise((resolve) => { look = resolve; });
    await act(async () => shown.scan());
    await fail('Dusk did not answer. Try again.', 'env-studio');
    await act(async () => look(kept.map));
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect([state('env-studio'), shown.note]).toEqual(['connected', 'No other T3 found through Tailscale.']);
  });

  it('says what a pairing link gave: the machine, or only a look at its threads', async () => {
    const { api } = server([here]);
    await open(api);
    const said = async () => {
      let done = '';
      await act(async () => { done = await shown.pair({ mode: 'direct', link: 'x' }); });
      return done;
    };
    expect(await said()).toBe('Connected Studio.');
    api.pair = async () => ({ environment: { name: 'Studio' }, canReply: false });
    expect(await said()).toBe('Studio can now be read, but not answered.');
  });

  it('looks through Tailscale only when asked, and says when it finds nothing', async () => {
    const { api } = server([here]);
    await open(api);
    expect(api.scanTailnet).not.toHaveBeenCalled();
    await act(async () => shown.scan());
    await settle();
    expect(shown.note).toBe('No other T3 found through Tailscale.');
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

  const tidying = (flow: Mounted) => byType(flow.view(), TidyingStep) as unknown as Parameters<typeof TidyingStep>[0];
  /** From the plans to the tools, with a plan picked. */
  async function pickAPlan(flow: Mounted) {
    await call(tidying(flow).onPick, codexPick);
    await call(tidying(flow).onContinue);
  }
  /** From the plans to the screen that shows what came in. */
  async function toWork(flow: Mounted) {
    await pickAPlan(flow);
    await call(byType(flow.view(), ConnectorsStep).onContinue);
    await settle();
  }

  /** Setup at step 2 of a first run, over a server that keeps the machines. */
  async function atConnect(machines: SetupMapMachine[], { mode = 'first-run' as OnboardingMode, looking = false } = {}) {
    vi.useFakeTimers();
    const kept = server(machines, looking);
    /** A machine stays paired once it was connected, so a scan names it while it is away too. */
    const paired = new Set<string>();
    http.mockImplementation(async (url, init) => {
      const name = `${init?.method ?? 'GET'} ${String(url)}`;
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (name === 'GET /api/environments/setup-map') return reply(await kept.api.setupMap());
      if (name === 'POST /api/environments/connect') return reply(await kept.api.connect(body.environmentIds as string[]));
      if (name === 'POST /api/onboarding/scan-preview') {
        if (kept.state.unread) return reply({ ok: false, error: 'T3 could not be read.' }, 500);
        const found = kept.state.map.machines.flatMap((machine) => {
          const { environmentId: id, label: name, source } = machine;
          const here = isRead(machine);
          if (here) paired.add(id);
          const state = !here ? 'offline' : kept.state.sending.includes(id) ? 'sending' : 'read';
          return paired.has(id) ? [{ id, name, thisDevice: source === 'this_device', threads: state === 'read' ? 5 : 0, state } as const] : [];
        });
        return reply({ ok: true, preview: scanResult({ machines: found }) });
      }
      if (name === 'PATCH /api/onboarding/state') return reply({ ok: true, state: stateDto({ status: 'in_progress' }) });
      throw new Error(`Unexpected request ${name}`);
    });
    const flow = await mount(() => OnboardingFlow({
      mode, state: stateDto({ status: 'in_progress', currentStep: 2 }), pushStatus: pushStatus(),
      dark: false, onToggleTheme: () => {}, onDone: () => {},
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
    // T3 is read again, so the new machine's threads are there.
    expect(scans()).toEqual([{ refresh: false }, { refresh: true }]);
  });

  it('stays until T3 has said which machines it links to, however long that takes', async () => {
    const { flow, state, set } = await atConnect([newHere], { looking: true });
    await call(main(flow).onContinue);
    set('env-here', { ...joined, route: 'local' });
    await later(90_000);
    expect(step(flow)).toBe(2);
    expect(main(flow).plan).toEqual({ main: { kind: 'wait', label: 'Looking for machines…' }, without: 'Go on without looking' });
    state.map = { ...state.map, looking: false, machines: [...state.map.machines, studio] };
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(2);
    expect(main(flow).plan.main.label).toBe('Connect Studio');
  });

  it('moves on once all are connected, also when one came to the list meanwhile and was connected from its row', async () => {
    const { flow, state, set } = await atConnect([newHere]);
    await call(main(flow).onContinue);
    state.map = { ...state.map, machines: [...state.map.machines, studio] };
    await later(MACHINES_MOVING_MS);
    expect(main(flow).plan.main.label).toBe('Connect Studio');
    await call(() => main(flow).machines.connect(['env-studio']));
    set('env-here', { ...joined, route: 'local' });
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(2);
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(3);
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
    expect(flow.markup()).toContain('Asleep, offline, or T3 is closed there. Check it, then try again.');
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
    await call(tidying(flow).onBack);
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
    expect(scans().slice(reads)).toEqual([{ refresh: true }]);
    expect(tidying(flow).flow.scan).toMatchObject({ status: 'ready' });
    expect(step(flow)).toBe(3);
  });

  it('brings the plans of this device to the tidying step when it connects only then, and keeps the pick', async () => {
    const { flow, set } = await atConnect([newHere]);
    await call(main(flow).onContinue);
    await call(main(flow).onWithout);
    await settle();
    expect(step(flow)).toBe(TIDYING_STEP);
    await call(tidying(flow).onPick, codexPick);
    const reads = scans().length;
    set('env-here', { ...joined, route: 'local' });
    await later(MACHINES_MOVING_MS);
    expect(scans().slice(reads)).toEqual([{ refresh: true }]);
    expect(flow.markup()).toContain('Tidy with Codex');
    expect(flow.markup()).not.toContain(UNPAIRED_NOTE);
    expect(step(flow)).toBe(TIDYING_STEP);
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
    const { flow, set } = await atConnect([here, studio]);
    await act(async () => main(flow).machines.connect(['env-studio']));
    await settle();
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(main(flow).plan.main.kind).toBe('continue');
    expect(step(flow)).toBe(2);
  });

  it('stays with a machine that cannot be answered, and says where its right to answer comes from', async () => {
    const { flow, set, presses } = await atConnect([here, withState(studio, readOnly)]);
    expect(flow.markup()).toContain('1 of 2 connected');
    expect(main(flow).plan.main.label).toBe('Allow replies on Studio');
    await call(main(flow).onContinue);
    await settle();
    expect(presses()).toEqual(['connect env-studio']);
    // T3 paired it again and still lets this app read alone.
    const reason = 'It can be read, but not answered. In its T3, create a pairing link with Standard permissions.';
    set('env-studio', { ...readOnly, reason, fix: 'link' });
    await later(MACHINES_MOVING_MS * 2);
    expect(step(flow)).toBe(2);
    expect(flow.markup()).toContain(reason);
    expect(flow.markup()).toContain('aria-label="Pair with a link, Studio"');
    expect(main(flow).plan).toEqual({ main: { kind: 'without', label: 'Go on without replies to Studio' }, without: null });
    await call(main(flow).onContinue);
    expect(step(flow)).toBe(3);
  });

  it('does not go on by itself while T3 is closed here and only its history can be read', async () => {
    const { flow, set, presses } = await atConnect([withState(here, closed)]);
    expect(flow.markup()).toContain('0 of 1 connected');
    // Its threads are read, for the import screen.
    expect(scans()).toEqual([{ refresh: false }]);
    await call(main(flow).onContinue);
    set('env-here', closed);
    await later(MACHINES_MOVING_MS * 2);
    expect(presses()).toEqual(['connect env-here']);
    expect(step(flow)).toBe(2);
    expect(flow.markup()).toContain('Open T3, then try again.');
    await call(main(flow).onWithout);
    expect(step(flow)).toBe(3);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
    expect(scans()).toHaveLength(1);
    // T3 opens and this device connects by itself, so T3 is read again, now with its plans.
    set('env-here', { ...joined, route: 'local' });
    await later(MACHINES_RECHECK_MS);
    expect(flow.markup()).not.toContain(UNPAIRED_NOTE);
    expect(scans().slice(1)).toEqual([{ refresh: true }]);
    set('env-here', { ...readOnly, route: 'local' });
    await later(MACHINES_RECHECK_MS);
    expect(flow.markup()).toContain(READ_ONLY_NOTE);
  });

  it('asks the same question from the marker of every later step, and then opens that step', async () => {
    const { flow, set, presses } = await atConnect([here, withState(studio, asleep)]);
    await call(main(flow).onWithout);
    await pickAPlan(flow);
    expect(step(flow)).toBe(TOOLS_STEP);
    await click(byAttr(flow.view(), 'data-onb-dash', 2));
    await click(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP));
    await settle();
    expect(presses()).toEqual(['connect env-studio']);
    expect(step(flow)).toBe(2);
    set('env-studio', asleep);
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(2);
    await click(byAttr(flow.view(), 'data-onb-dash', TOOLS_STEP));
    await settle();
    set('env-studio', joined);
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(TOOLS_STEP);
  });

  describe('a machine whose threads come late', () => {
    /** Time as it passes, with every answer on its way. */
    const pass = async (ms: number) => {
      for (let t = 0; t < ms; t += 500) await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    };
    const preview = (flow: Mounted) => byType(flow.view(), ImportPreviewStep) as unknown as Parameters<typeof ImportPreviewStep>[0];
    const shown = (flow: Mounted) => {
      const { status, result } = preview(flow).scan;
      return { status, read: result?.machines.filter((m) => m.state === 'read').map((m) => m.name) };
    };

    it('shows them on the import screen once it wakes up, though another machine brought its own', async () => {
      const { flow, set, state } = await atConnect([here, withState(studio, asleep)]);
      await call(main(flow).onWithout);
      await toWork(flow);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop'] });
      const before = scans().length;
      await pass(MACHINES_RECHECK_MS * 3);
      expect(scans()).toHaveLength(before);
      // It wakes up, and sends its threads a little later than T3 is read.
      set('env-studio', joined);
      state.sending = ['env-studio'];
      await pass(MACHINES_RECHECK_MS + CONNECTING_RESCAN_MS * 3);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop'] });
      state.sending = [];
      await pass(CONNECTING_RESCAN_MS * 2);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop', 'Studio'] });
      // Then nothing more is read on its own.
      const all = scans().length;
      await pass(MACHINES_RECHECK_MS * 2);
      expect(scans()).toHaveLength(all);
    });

    it('waits for them a minute at most, then says they come in by themselves', async () => {
      const { flow, state } = await atConnect([here, withState(studio, joined)]);
      await call(main(flow).onContinue);
      await toWork(flow);
      state.sending = ['env-studio'];
      await call(preview(flow).onRescan);
      await settle();
      await pass(CONNECTING_RESCAN_FOR_MS + CONNECTING_RESCAN_MS * 2);
      const all = scans().length;
      expect(all).toBeGreaterThan(CONNECTING_RESCAN_FOR_MS / CONNECTING_RESCAN_MS / 2);
      await pass(MACHINES_RECHECK_MS * 4);
      expect(scans()).toHaveLength(all);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop'] });
      expect(flow.markup()).toContain('You can go on. The threads of Studio come in by themselves.');
      // Asked for by the person, it is read again, and the threads are there.
      state.sending = [];
      await call(preview(flow).onRescan);
      await settle();
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop', 'Studio'] });
    });

    it('brings them when the machine comes back long after that minute, though T3 cannot be read just then', async () => {
      const { flow, set, state } = await atConnect([here, withState(studio, joined)]);
      await call(main(flow).onContinue);
      await toWork(flow);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop', 'Studio'] });
      set('env-studio', asleep);
      await pass(MACHINES_RECHECK_MS);
      await call(preview(flow).onRescan);
      await pass(CONNECTING_RESCAN_FOR_MS + MACHINES_RECHECK_MS);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop'] });
      const all = scans().length;
      await pass(MACHINES_RECHECK_MS * 4);
      expect(scans()).toHaveLength(all);
      set('env-studio', joined);
      state.unread = true;
      await pass(MACHINES_RECHECK_MS);
      expect(scans().length).toBeGreaterThan(all);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop'] });
      state.unread = false;
      await pass(CONNECTING_RESCAN_MS * 2);
      expect(shown(flow)).toEqual({ status: 'ready', read: ['Laptop', 'Studio'] });
    });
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
    expect(scans()).toEqual([{ refresh: false }]);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
    await pickAPlan(flow);
    expect(flow.markup()).toContain(UNPAIRED_NOTE);
    // The person opens T3, comes back and presses Try again.
    await click(byAttr(flow.view(), 'data-onb-dash', 2));
    await call(main(flow).onContinue);
    set('env-here', { ...joined, route: 'local' });
    await later(MACHINES_MOVING_MS);
    expect(step(flow)).toBe(3);
    expect(flow.markup()).not.toContain(UNPAIRED_NOTE);
    expect(scans().at(-1)).toEqual({ refresh: true });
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
    machines: [here, studio], pressed: [], looking: false, tailscale: true, lost: false, note: null, scanning: false,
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
    expect(html).toContain('Asleep, offline, or T3 is closed there. Check it, then try again.');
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
    expect(await show({ note: 'No other T3 found through Tailscale.' })).toContain('No other T3 found through Tailscale.');
    expect(await show({ machines: null, lost: true })).toContain('Dusk does not answer.');
    expect(await show({ scanning: true })).toContain('Looking through Tailscale…');
  });

  it('offers the look through Tailscale only where Tailscale is on', async () => {
    const show = async (tailscale: boolean) => (await mount(() => T3SetupMap({ machines: machines({ tailscale }), live: true }))).markup();
    expect(await show(true)).toContain('Look for more through Tailscale');
    expect(await show(false)).not.toContain('data-onb-scan-tailnet');
    // The server says so with the list.
    const { api, state } = server([here]);
    let shown!: Machines;
    await mount(() => { shown = useMachines(true, api); return null; });
    await settle();
    expect(shown.tailscale).toBe(true);
    const turn = async (tailscale: boolean) => {
      state.map = { ...state.map, tailscale };
      await act(async () => shown.reload());
      await settle();
    };
    await turn(false);
    expect(shown.tailscale).toBe(false);
    await turn(true);
    // Tailscale goes off while a look runs. The pressed button keeps the keyboard's place, then and after it.
    let found!: (map: SetupMap) => void;
    api.scanTailnet = () => new Promise((resolve) => { found = resolve; });
    await act(async () => shown.scan());
    await turn(false);
    expect(shown).toMatchObject({ tailscale: true, scanning: true });
    await act(async () => found(state.map));
    await settle();
    expect(shown).toMatchObject({ tailscale: true, scanning: false });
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
    expect(form.markup()).toContain('In T3 on Studio, open Settings, Sharing &amp; access, and create a pairing link with Standard permissions.');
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
      machines: [here], pressed: [], looking: false, tailscale: true, lost: false, note: null, scanning: false,
      connect: vi.fn(), scan: vi.fn(), reload: vi.fn(), pair: vi.fn(async () => ''),
    };
    const props = {
      machines, plan: connectPlan(machines), touch: false, onContinue: vi.fn(), onWithout: vi.fn(), onBack: vi.fn(),
    };
    const screen = await mount(() => ConnectT3Step({ live: true, ...props }));
    expect(screen.markup()).toContain(CONNECT_COPY);
    expect(CONNECT_COPY).toBe(`${BRAND.name} pairs with the T3 on this machine so it can read your threads and send your replies. ` +
      'Machines your T3 links to show up here too.');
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
