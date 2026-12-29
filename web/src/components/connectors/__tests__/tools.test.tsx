import {
  OAUTH_COMPLETE_CHANNEL, type ClosedSignIns, type ConnectorProbeResponse, type ConnectorSetupResponse, type ConnectorSetupService, type ToolIntake,
} from '@dusk/shared';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  byAttr, byType, call, click, comeBack, findAll, hasAttr, json, key, mount, settle, stubWindow, unmountAll, type Mounted,
} from '../../onboarding/__tests__/harness';
import * as access from '@/lib/access-api';
import { clearLiveEventListeners, notifyLiveSnapshot } from '@/lib/live-events';
import { NoAnswerError, unreachable } from '@/lib/reach';
import type { DashboardSnapshot } from '@/lib/types';
import { ConnectPanel } from '../ConnectPanel';
import { ClosedNotice, ServiceRow, ToolList } from '../ToolRow';
import { ToolScan } from '../ToolScan';
import { closedWords, computerWords, disconnectWords, listWords, onDuskComputer, scanWords, toolWords } from '../tool-words';
import { FIRST_SCAN_WAIT_MS, useTools, type Tools, type ToolsApi } from '../useTools';

const service = (patch: Partial<ConnectorSetupService> = {}): ConnectorSetupService => ({
  id: 'linear', name: 'Linear', blurb: 'Issues assigned to you and due', sendPolicy: 'read_only',
  status: 'disconnected', authMode: null, accountLabel: null, methods: ['api_key'],
  apiKey: { fields: [{ id: 'apiKey', label: 'Personal API key', secret: true, placeholder: 'lin_api_…' }], helpUrl: 'https://linear.app/settings/account/security', helpText: 'Make a key.' },
  ghLogin: null, usedBy: [], intake: null, ...patch,
});
const github = (patch: Partial<ConnectorSetupService> = {}) => service({ id: 'github', name: 'GitHub', blurb: 'Pull requests and reviews that wait on you', ...patch });
const foundGitHub = (patch: Partial<ConnectorSetupService> = {}) => github({ methods: ['gh_cli', 'api_key'], ghLogin: 'dana-reyes', ...patch });
const connectedGitHub = (intake: ToolIntake | null = { state: 'reading', line: 'Reading what waits on you…' }) =>
  foundGitHub({ status: 'connected', authMode: 'gh_cli', accountLabel: 'dana-reyes', intake });
const setupOf = (services: ConnectorSetupService[], patch: Partial<ConnectorSetupResponse> = {}): ConnectorSetupResponse => ({
  services, scanAllowed: true, scanDue: false, computer: { name: 'Studio', mac: true },
  lastCheck: { checkedAt: '2026-12-23T09:00:00.000Z', sources: [{ source: 'gh_cli', label: 'GitHub CLI', state: 'none', summary: 'Not signed in' }] },
  ...patch,
});
const unscanned = (services: ConnectorSetupService[]) => setupOf(services, { scanDue: true, lastCheck: null });
/** The person has not said yes to the scan yet. */
const unasked = (services: ConnectorSetupService[]) => setupOf(services, { scanAllowed: false, lastCheck: null });

/** A promise the test settles when it wants to. */
function held<T>() {
  let give!: (value: T) => void;
  let refuse!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => ([give, refuse] = [resolve, reject]));
  return { promise, give, refuse };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ location: { search: '', href: 'http://localhost/', origin: 'http://localhost', hostname: 'localhost' }, open: vi.fn() });
  vi.useFakeTimers();
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function open(patch: Partial<ToolsApi>, preview: string | null = null) {
  const api: ToolsApi = {
    getSetup: vi.fn(async () => setupOf([service()])), runMachineCheck: vi.fn(async () => setupOf([service()])),
    connect: vi.fn(), revoke: vi.fn(), probe: vi.fn(), startOAuth: vi.fn(), startNewFile: vi.fn(), ...patch,
  };
  let tools!: Tools;
  const screen: Mounted = await mount(() => {
    tools = useTools({ api, preview });
    return ToolList({ tools, place: 'this Mac' });
  });
  await settle();
  const rowProps = (id: string) => findAll(screen.view(), (el) => el.type === ServiceRow && (el.props.service as ConnectorSetupService).id === id)[0].props;
  /** The row itself, so its buttons can be pressed. */
  const row = (id: string) => mount(() => ServiceRow(rowProps(id) as Parameters<typeof ServiceRow>[0]));
  return {
    api, screen, row, tools: () => tools,
    ids: () => findAll(screen.view(), (el) => el.type === ServiceRow).map((el) => (el.props.service as ConnectorSetupService).id),
    press: async (id: string, button: string) => {
      const mounted = await row(id);
      await click(byAttr(mounted.view(), button, id));
      await settle();
    },
    html: async (id: string) => (await row(id)).markup(),
  };
}

describe('the words of a tool in each state', () => {
  const words = (patch: Partial<ConnectorSetupService>) => toolWords(service(patch), 'this Mac');

  it('says as whom it is connected, and leaves what came in to the count', () => {
    expect(toolWords(connectedGitHub(), 'this Mac')).toMatchObject({
      state: 'connected', pill: { text: 'Connected' }, line: 'As dana-reyes, through the GitHub CLI', note: null, main: null, other: null,
    });
    expect(words({ status: 'connected', authMode: 'settings_file', accountLabel: 'linear.env' }).line).toBe('With the key in linear.env');
    // No account in the answer, and nothing counted: what the tool is for.
    expect(words({ status: 'connected', authMode: 'oauth_pkce' })).toMatchObject({ line: null, note: 'Issues assigned to you and due' });
    const unchecked = { status: 'error', authMode: 'api_key', accountLabel: 'dana@northwind.example' } as const;
    expect(words(unchecked)).toMatchObject({
      state: 'connected', line: 'As dana@northwind.example', note: 'The last check of this account did not work.',
    });
    // Its line already says that it could not be read.
    expect(words({ ...unchecked, intake: { state: 'failed', line: 'Dusk could not read Linear just now.' } }).note).toBeNull();
  });

  it('connects what it found with one press, and names a second way', () => {
    expect(toolWords(foundGitHub(), 'this Mac')).toMatchObject({
      pill: { text: 'Found on this Mac' }, line: 'Signed in to GitHub as dana-reyes', note: null,
      main: { text: 'Use this sign-in', press: { kind: 'connect', method: 'gh_cli' } }, other: 'Use another account',
    });
    // Signed in with a token from the environment: nobody but GitHub can say whose it is.
    expect(toolWords(foundGitHub({ ghLogin: null }), 'this Mac').line).toBe('The GitHub CLI is signed in to GitHub');
    expect(words({ methods: ['settings_file', 'api_key'] })).toMatchObject({
      line: 'Its key is in linear.env', main: { text: 'Use this key', press: { kind: 'connect', method: 'settings_file' } }, other: 'Use another key',
    });
  });

  it('says what is still needed when only an agent uses the tool', () => {
    expect(words({ usedBy: ['Claude Code', 'Codex'] })).toMatchObject({
      state: 'found', line: 'Your agents in Claude Code and Codex use it', note: 'Dusk needs a key of its own.',
      main: { text: 'Connect', press: { kind: 'open' } }, other: null,
    });
    expect(words({ usedBy: ['Codex'], methods: ['oauth'] }).note).toBe('Dusk needs a sign-in of its own.');
  });

  it('says what stopped working and gives the shortest way back', () => {
    const expired = (patch: Partial<ConnectorSetupService>) => words({ status: 'expired', ...patch });
    expect(toolWords(github({ status: 'expired', authMode: 'gh_cli', accountLabel: 'dana-reyes' }), 'this Mac')).toMatchObject({
      pill: { text: 'Sign in again' }, line: 'The GitHub CLI sign-in stopped working', note: 'Run gh auth login in a terminal, then connect again.',
      main: { text: 'Connect again', press: { kind: 'connect', method: 'gh_cli' } }, other: 'Use another account',
    });
    const cliNow = (ghLogin: string) => toolWords(foundGitHub({ status: 'expired', authMode: 'gh_cli', accountLabel: 'dana-reyes', ghLogin }), 'this Mac').note;
    expect(cliNow('northwind-bot')).toBe('It is signed in as northwind-bot now.');
    // Its settings still name the account that GitHub turned down.
    expect(cliNow('dana-reyes')).toBe('Run gh auth login in a terminal, then connect again.');
    expect(expired({ authMode: 'api_key' })).toMatchObject({ line: 'Linear no longer accepts this key', main: { press: { kind: 'open' } }, other: null });
    expect(expired({ authMode: 'oauth_pkce', methods: ['api_key', 'oauth'] })).toMatchObject({ line: 'Your Linear sign-in ran out', main: { press: { kind: 'sign_in' } }, other: 'Use a key' });
    expect(expired({ authMode: 'settings_file', methods: ['settings_file', 'api_key'] })).toMatchObject({
      line: 'Dusk could not read Linear with the key in linear.env', main: { press: { kind: 'connect', method: 'settings_file' } }, other: 'Use another key',
    });
    expect(expired({ authMode: 'settings_file' })).toMatchObject({ line: 'There is no key in linear.env any more', main: { press: { kind: 'open' } }, other: null });
    // A tool this install cannot connect again says so, and offers no button that does nothing.
    expect(expired({ authMode: 'oauth_pkce', methods: [] })).toMatchObject({ note: 'Dusk cannot sign in to Linear on this computer.', main: null });
  });

  it('says what a tool brings when it is not connected', () => {
    expect(words({})).toMatchObject({ state: 'not_connected', pill: null, line: 'Issues assigned to you and due', main: { text: 'Connect' }, other: null });
  });

  it('names the computer on a page that is open somewhere else', () => {
    expect(computerWords({ name: 'Studio', mac: true }, true)).toBe('this Mac');
    expect(computerWords({ name: 'Studio', mac: false }, true)).toBe('this computer');
    expect(computerWords({ name: 'Studio', mac: true }, false)).toBe('Studio');
    expect(computerWords({ name: '', mac: true }, false)).toBe('the computer Dusk runs on');
    expect(['localhost', '127.0.0.1', '[::1]', 'studio.example.ts.net', '127.example.com', undefined].map((h) => onDuskComputer(h ?? ''))).toEqual([true, true, true, false, false, false]);
    expect([listWords([]), listWords(['A']), listWords(['A', 'B']), listWords(['A', 'B', 'C'])]).toEqual(['', 'A', 'A and B', 'A, B and C']);
  });

  it('says what the scan looks at, and that nothing leaves the computer it is on', () => {
    expect(scanWords('this Mac', true)).toBe(
      'Dusk looks at your GitHub CLI sign-in and at the tools set up in Claude Code, Codex, Cursor and Claude Desktop. It keeps names, never keys, and nothing leaves this Mac.'
    );
    // On a phone the names do leave Studio, for the person who looks at them.
    expect(scanWords('Studio', false)).toMatch(/It keeps names, never keys, and shows them only to you\.$/);
  });

  it('says before a disconnect what stops and what stays', () => {
    const asked = (authMode: ConnectorSetupService['authMode'], patch: Partial<ConnectorSetupService> = {}) =>
      disconnectWords(service({ status: 'connected', authMode, ...patch }));
    expect([asked('gh_cli'), asked('settings_file'), asked('api_key'), asked('oauth_pkce')]).toEqual([
      'Dusk stops reading Linear. The GitHub CLI stays signed in.', 'Dusk stops reading Linear. The key stays in linear.env.',
      'Dusk stops reading Linear and deletes its key.', 'Dusk stops reading Linear and signs out.',
    ]);
    // Nothing is read any more with a sign-in that stopped working.
    const over = { status: 'expired' } as const;
    expect([asked('gh_cli', over), asked('settings_file', over), asked('settings_file', { ...over, methods: ['settings_file'] }), asked('api_key', over), asked('oauth_pkce', over)]).toEqual([
      'Dusk forgets this Linear account. Nothing changes in the GitHub CLI.', 'Dusk forgets this Linear account.',
      'Dusk forgets this Linear account. The key stays in linear.env.', 'Dusk forgets this Linear account and deletes its key.', 'Dusk forgets this Linear account.',
    ]);
    // There is no key left to delete.
    expect(asked('api_key', { ...over, gone: true })).toBe('Dusk forgets this Linear account.');
  });
});

describe('the list and its scan', () => {
  it('waits for the yes with the list on screen, and after it shows what the scan found', async () => {
    const list = await open({
      getSetup: vi.fn(async () => unasked([service(), github()])),
      runMachineCheck: vi.fn(async () => setupOf([foundGitHub(), service()])),
    });
    await later(60_000);
    expect(list.api.runMachineCheck).not.toHaveBeenCalled();
    expect(list.ids()).toEqual(['linear', 'github']);
    await call(list.tools().scan);
    expect(list.api.runMachineCheck).toHaveBeenCalledWith(true);
    expect(list.ids()).toEqual(['github', 'linear']);
    expect(await list.html('github')).toContain('Found on this Mac');
  });

  it('scans by itself after that when the last scan is old, and shows the rows once it has the answer', async () => {
    const scan = held<ConnectorSetupResponse>();
    const list = await open({ getSetup: vi.fn(async () => unscanned([github(), service()])), runMachineCheck: vi.fn(() => scan.promise) });
    // Not a press, so it does not pass for the person's yes.
    expect(vi.mocked(list.api.runMachineCheck).mock.calls).toEqual([[false]]);
    expect(hasAttr(list.screen.view(), 'data-onb-tools-loading', true)).toBe(true);
    await act(async () => scan.give(setupOf([service({ usedBy: ['Codex'] }), github()])));
    await settle();
    expect(list.ids()).toEqual(['linear', 'github']);
    expect(list.tools().scanning).toBe(false);
  });

  const slowScan = async () => {
    const scan = held<ConnectorSetupResponse>();
    const plane = service({ id: 'plane', name: 'Plane' });
    const list = await open({ getSetup: vi.fn(async () => unscanned([plane, github()])), runMachineCheck: () => scan.promise });
    await later(FIRST_SCAN_WAIT_MS);
    expect(list.ids()).toEqual(['plane', 'github']);
    expect(await list.html('github')).not.toContain('Found on');
    return { list, end: async () => { await act(async () => scan.give(setupOf([foundGitHub(), plane]))); await settle(); } };
  };

  it('does not wait long for a slow scan, and puts what it found first when it ends', async () => {
    const { list, end } = await slowScan();
    await end();
    expect(list.ids()).toEqual(['github', 'plane']);
    expect(await list.html('github')).toContain('Found on this Mac');
  });

  it('moves no row while the pointer or the keyboard is in the list', async () => {
    const { list, end } = await slowScan();
    const inList = vi.fn(() => ({}));
    vi.stubGlobal('document', { querySelector: inList, hidden: false });
    await end();
    expect(inList).toHaveBeenCalledWith('.onb-svc-list:is(:hover, :focus-within)');
    expect(list.ids()).toEqual(['plane', 'github']);
    expect(await list.html('github')).toContain('Found on this Mac');
  });

  it('does not scan when the last one is fresh, and puts the rows in a new order only on Scan again', async () => {
    const list = await open({
      getSetup: vi.fn(async () => setupOf([service(), github()])),
      runMachineCheck: vi.fn(async () => setupOf([foundGitHub(), service()])),
    });
    expect(list.api.runMachineCheck).not.toHaveBeenCalled();
    expect(list.ids()).toEqual(['linear', 'github']);
    await call(list.tools().scan);
    expect(list.ids()).toEqual(['github', 'linear']);
  });

  it('shows the list when the scan fails, with the reason', async () => {
    const list = await open({ getSetup: vi.fn(async () => unscanned([github()])), runMachineCheck: vi.fn(async () => Promise.reject(new Error('HTTP 500'))) });
    expect(list.ids()).toEqual(['github']);
    expect(list.tools().scanError).toBe('Could not look for tools. Dusk answered with an error, HTTP 500.');
  });

  it('loads the list by itself when Dusk is back', async () => {
    const getSetup = vi.fn(async () => setupOf([github()])).mockRejectedValueOnce(new NoAnswerError(null));
    const list = await open({ getSetup });
    expect(list.ids()).toEqual([]);
    await comeBack();
    expect([list.tools().loadError, list.ids()]).toEqual([null, ['github']]);
  });

  it('carries the first yes along when Dusk stopped before the scan', async () => {
    const getSetup = vi.fn(async () => unasked([github()]));
    const runMachineCheck = vi.fn(async () => setupOf([foundGitHub()])).mockRejectedValueOnce(new NoAnswerError(null));
    const list = await open({ getSetup, runMachineCheck });
    await call(list.tools().scan);
    expect(list.tools().scanError).toBe(`Could not look for tools. ${unreachable()}`);
    await comeBack();
    expect(runMachineCheck.mock.calls).toEqual([[true], [true]]);
    expect(list.tools().scanError).toBeNull();
    expect(await list.html('github')).toContain('Found on this Mac');
    // Later the page looks by itself again, without a press.
    getSetup.mockResolvedValue(unscanned([github()]));
    await call(list.tools().start);
    expect(runMachineCheck).toHaveBeenLastCalledWith(false);
  });

  it('looks once more when the scan hung while Dusk came back, and the list did not', async () => {
    const scan = held<ConnectorSetupResponse>();
    const getSetup = vi.fn(async () => setupOf([github()])).mockRejectedValueOnce(new NoAnswerError(null));
    const runMachineCheck = vi.fn(async () => setupOf([foundGitHub()])).mockReturnValueOnce(scan.promise);
    const list = await open({ getSetup, runMachineCheck });
    await act(async () => void list.tools().scan());
    await comeBack();
    expect(list.ids()).toEqual(['github']);
    await act(async () => scan.refuse(new NoAnswerError(null)));
    await settle();
    expect(runMachineCheck.mock.calls).toEqual([[true], [true]]);
    expect(list.tools().scanError).toBeNull();
  });

  it('says that the list could not be loaded, and loads it on Try again', async () => {
    let up = false;
    const list = await open({ getSetup: vi.fn(async () => (up ? setupOf([github()]) : Promise.reject(new NoAnswerError(null)))) });
    expect(list.screen.markup()).toContain(`Could not load your tools. ${unreachable()}`);
    // Nothing is being loaded, so nothing looks as if it were.
    expect(hasAttr(list.screen.view(), 'data-onb-tools-loading')).toBe(false);
    up = true;
    await click(byType(list.screen.view(), 'button'));
    await settle();
    expect([list.tools().loadError, list.ids()]).toEqual([null, ['github']]);
    expect(list.screen.markup()).not.toContain('Try again');
  });
});

describe('connecting from a row', () => {
  it('connects what was found with one press, in place, and then says what came in', async () => {
    let intake: ToolIntake = { state: 'reading', line: 'Reading what waits on you…' };
    let connected = false;
    const getSetup = vi.fn(async () => setupOf([service({ usedBy: ['Codex'] }), connected ? connectedGitHub(intake) : foundGitHub()]));
    const connect = vi.fn(async () => {
      connected = true;
      return { ok: true as const, service: connectedGitHub(intake) };
    });
    const list = await open({ getSetup, connect });
    expect(await list.html('github')).toContain('Use this sign-in');
    await list.press('github', 'data-onb-connect');
    expect(connect).toHaveBeenCalledWith('github', { method: 'gh_cli' });
    expect(list.ids()).toEqual(['linear', 'github']);
    expect(await list.html('github')).toContain('Reading what waits on you…');
    expect(list.tools().row('github').landed).toBeGreaterThan(0);
    // The page asks by itself until the read is done, and then stops.
    intake = { state: 'read', line: '4 pull requests wait on you' };
    await later(1500);
    expect(await list.html('github')).toContain('4 pull requests wait on you');
    const asked = getSetup.mock.calls.length;
    await later(60_000);
    expect(getSetup).toHaveBeenCalledTimes(asked);
  });

  it('is not undone by an answer from before the connect', async () => {
    const old = held<ConnectorSetupResponse>();
    let answers = 0;
    const getSetup = vi.fn(() => {
      answers += 1;
      if (answers === 1) return Promise.resolve(setupOf([service({ status: 'connected', authMode: 'api_key', intake: { state: 'reading', line: 'Reading…' } }), foundGitHub()]));
      return answers === 2 ? old.promise : new Promise<never>(() => {});
    });
    const list = await open({ getSetup, connect: vi.fn(async () => ({ ok: true as const, service: connectedGitHub() })) });
    await later(1500);
    expect(answers).toBe(2);
    await list.press('github', 'data-onb-connect');
    await act(async () => old.give(setupOf([service(), foundGitHub()])));
    await settle();
    expect(await list.html('github')).toContain('data-status="connected"');
  });

  it('asks again when a tool changed while the answer after a scan was out', async () => {
    const scan = held<ConnectorSetupResponse>();
    const old = held<ConnectorSetupResponse>();
    let asked = 0;
    const isOn = connectedGitHub({ state: 'read', line: 'Nothing waits on you now' });
    const getSetup = vi.fn(() => ((asked += 1) === 2 ? old.promise : Promise.resolve(setupOf([asked === 1 ? foundGitHub() : isOn, service()]))));
    const list = await open({
      getSetup, runMachineCheck: () => scan.promise,
      connect: vi.fn(async (id: string) => ({ ok: true as const, service: id === 'github' ? isOn : service({ status: 'connected', authMode: 'api_key' }) })),
    });
    let scanning!: Promise<void>;
    await act(async () => void (scanning = list.tools().scan()));
    await call(list.tools().connect, service(), { method: 'api_key', values: { apiKey: 'k' } });
    scan.give(setupOf([foundGitHub(), service()]));
    await settle();
    await list.press('github', 'data-onb-connect');
    old.give(setupOf([foundGitHub(), service()]));
    await act(async () => scanning);
    await settle();
    expect(asked).toBe(3);
    expect(await list.html('github')).toContain('data-status="connected"');
  });

  it('shows why one press failed under the row, and stops offering what is gone', async () => {
    let gone = false;
    const list = await open({
      getSetup: vi.fn(async () => setupOf([gone ? github() : foundGitHub()])),
      connect: vi.fn(async () => {
        gone = true;
        throw new Error('The GitHub CLI is not signed in.');
      }),
    });
    await list.press('github', 'data-onb-connect');
    const html = await list.html('github');
    expect(html).toContain('role="alert"');
    expect(html).toContain('The GitHub CLI is not signed in.');
    expect(html).not.toContain('Use this sign-in');
    expect(html).toContain('data-state="not_connected"');
  });

  it('says no more that a press got no answer once the tool is connected all the same', async () => {
    let connected = false;
    const list = await open({
      getSetup: vi.fn(async () => setupOf([connected ? connectedGitHub({ state: 'read', line: 'Nothing waits on you now' }) : foundGitHub()])),
      connect: vi.fn(async () => {
        connected = true;
        throw new TypeError('Failed to fetch');
      }),
    });
    await list.press('github', 'data-onb-connect');
    const html = await list.html('github');
    expect(html).toContain('data-status="connected"');
    expect(html).not.toContain('did not answer');
  });

  it('opens the key form under the row without the one-press ways, one row at a time', async () => {
    const connect = vi.fn(async () => ({ ok: true as const, service: service({ status: 'connected', authMode: 'api_key', accountLabel: 'dana@northwind.example' }) }));
    const list = await open({ getSetup: vi.fn(async () => setupOf([foundGitHub(), service()])), connect });
    await list.press('github', 'data-onb-other');
    expect((byType((await list.row('github')).view(), ConnectPanel).service as ConnectorSetupService).methods).toEqual(['api_key']);
    await list.press('linear', 'data-onb-connect');
    expect([list.tools().row('github').open, list.tools().row('linear').open]).toEqual([false, true]);
    await call(byType((await list.row('linear')).view(), ConnectPanel).onValues, { apiKey: 'lin_api_test' });
    await call(byType((await list.row('linear')).view(), ConnectPanel).onConnect, { method: 'api_key', values: { apiKey: 'lin_api_test' } });
    await settle();
    expect(await list.html('linear')).toContain('As dana@northwind.example');
    // The key leaves the page once it is stored.
    expect(list.tools().row('linear').values).toEqual({});
  });

  it('offers a sign-in on the computer when a pasted key stopped working', async () => {
    const list = await open({ getSetup: vi.fn(async () => setupOf([foundGitHub({ status: 'expired', authMode: 'api_key' })])) });
    await list.press('github', 'data-onb-connect');
    expect((byType((await list.row('github')).view(), ConnectPanel).service as ConnectorSetupService).methods).toEqual(['gh_cli', 'api_key']);
  });

  it('names the account on that button only when the GitHub CLI gives one', async () => {
    const button = async (ghLogin: string | null) => {
      const panel = await mount(() => ConnectPanel({
        id: 'panel', service: foundGitHub({ ghLogin }), values: {}, onValues: vi.fn(), busy: false, error: null, onConnect: vi.fn(), onSignIn: vi.fn(), onSignedIn: vi.fn(),
      }));
      return panel.markup();
    };
    expect(await button('dana-reyes')).toContain('Use the GitHub CLI, signed in as dana-reyes<');
    expect(await button(null)).toContain('Use the GitHub CLI&#x27;s sign-in<');
  });

  it('closes the panel on Escape, and leaves the key to the page when nothing is open', async () => {
    const list = await open({});
    expect(await key(byAttr((await list.row('linear')).view(), 'state'), 'Escape')).toEqual({ prevented: false, stopped: false });
    await list.press('linear', 'data-onb-connect');
    expect(await key(byAttr((await list.row('linear')).view(), 'state'), 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(list.tools().row('linear').open).toBe(false);
  });

  it('opens a sign-in page and turns the row connected by itself', async () => {
    let done = false;
    const signedIn = service({ status: 'connected', authMode: 'oauth_pkce', methods: ['oauth'] });
    const list = await open({
      getSetup: vi.fn(async () => setupOf([done ? signedIn : service({ status: 'expired', authMode: 'oauth_pkce', methods: ['oauth'] })])),
      startOAuth: vi.fn(async () => ({ authorizationUrl: 'https://linear.app/oauth/authorize?state=s' }) as Awaited<ReturnType<ToolsApi['startOAuth']>>),
    });
    await list.press('linear', 'data-onb-connect');
    expect(window.open).toHaveBeenCalledWith('https://linear.app/oauth/authorize?state=s', '_blank', 'noopener,noreferrer');
    expect(await list.html('linear')).toContain('This row changes by itself.');
    done = true;
    await later(1500);
    const html = await list.html('linear');
    expect(html).toContain('data-status="connected"');
    expect(html).not.toContain('This row changes by itself.');
  });

  it('asks the company to send the browser back to the address this page is open on', async () => {
    vi.useRealTimers();
    const fetched = vi.fn<typeof fetch>(async (url) =>
      json(String(url).endsWith('/oauth/start') ? { authorizationUrl: 'https://linear.app/oauth/authorize?state=s' } : setupOf([service({ status: 'expired', authMode: 'oauth_pkce', methods: ['oauth'] })]))
    );
    vi.stubGlobal('fetch', fetched);
    let tools!: Tools;
    await mount(() => ((tools = useTools()), null));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    await call(tools.signIn, tools.services![0]);
    const [url, init] = fetched.mock.calls.at(-1)!;
    expect([url, JSON.parse(String(init?.body))]).toEqual([
      '/api/connectors/linear/oauth/start', { redirectUri: 'http://localhost/api/connectors/linear/oauth/callback' },
    ]);
  });

  it("names the browser for a sign-in that cannot finish in T3's window", async () => {
    vi.useRealTimers();
    vi.spyOn(access, 'isSignedInT3').mockResolvedValue(true);
    const fetched = vi.fn<typeof fetch>(async () => json(setupOf([service({ status: 'expired', authMode: 'oauth_pkce', methods: ['oauth'] })])));
    vi.stubGlobal('fetch', fetched);
    let tools!: Tools;
    await mount(() => ((tools = useTools()), null));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    await call(tools.signIn, tools.services![0]);
    expect(fetched.mock.calls.some(([url]) => String(url).endsWith('/oauth/start'))).toBe(false);
    expect(tools.row('linear').error).toBe("Open Dusk in your browser to sign in to Linear. In T3's window it cannot finish.");
    vi.mocked(access.isSignedInT3).mockRestore();
  });

  it('asks for the list at once when a sign-in finished in its own window', async () => {
    const channels: { name: string; onmessage?: () => void }[] = [];
    vi.stubGlobal('BroadcastChannel', class {
      onmessage?: () => void;
      constructor(readonly name: string) {
        channels.push(this);
      }
      close() {}
    });
    let done = false;
    const list = await open({ getSetup: vi.fn(async () => setupOf([done ? service({ status: 'connected', authMode: 'oauth_pkce' }) : service()])) });
    done = true;
    expect(channels.map((channel) => channel.name)).toEqual([OAUTH_COMPLETE_CHANNEL]);
    await act(async () => channels[0].onmessage!());
    await settle();
    expect(await list.html('linear')).toContain('data-status="connected"');
  });

  it('says that Dusk does not answer after a few missed answers, and takes it back', async () => {
    let up = true;
    const reading = setupOf([connectedGitHub()]);
    const list = await open({ getSetup: vi.fn(async () => (up ? reading : Promise.reject(new Error('gone')))) });
    up = false;
    await later(3000);
    expect(list.tools().loadError).toBeNull();
    await later(1500);
    expect(list.tools().loadError).toBe('Dusk does not answer right now. This page tries again by itself.');
    up = true;
    await later(1500);
    expect(list.tools().loadError).toBeNull();
  });
});

describe('a list that stays open', () => {
  const linear = (patch: Partial<ConnectorSetupService>) => service({ authMode: 'remote_oauth', methods: ['sign_in', 'api_key'], ...patch });
  const connected = linear({ status: 'connected', accountLabel: 'Dana Reyes, Northwind', intake: { state: 'read', line: '3 open issues are assigned to you' } });
  const ranOut = linear({ status: 'expired', accountLabel: 'Dana Reyes, Northwind' });
  /** What the server sends to every open page: when it last checked, and what it found of each account. */
  const live = (syncedAt: string, state = 'ok', others: unknown[] = []) => act(async () => notifyLiveSnapshot({
    syncedAt, health: [{ id: 'connector:linear', category: 'connector', state, summary: `Linear is ${state}` }, ...others],
  } as unknown as DashboardSnapshot));
  const answers = (...rows: ConnectorSetupService[]) => {
    const now = { rows };
    return { now, getSetup: vi.fn(async () => setupOf(now.rows)) };
  };
  afterEach(clearLiveEventListeners);

  it('says that a sign-in ran out, and the tool keeps its place', async () => {
    const { now, getSetup } = answers(connected, github());
    const list = await open({ getSetup });
    await live('09:00:00');
    expect(await list.html('linear')).toContain('3 open issues are assigned to you');
    now.rows = [github(), ranOut];
    await live('09:00:00', 'broken');
    const html = await list.html('linear');
    expect(html).toContain('Sign in again');
    expect(html).toContain('Your Linear sign-in ran out');
    expect(html).not.toContain('3 open issues');
    expect(list.ids()).toEqual(['linear', 'github']);
  });

  it('shows a tool that was connected on another device', async () => {
    const { now, getSetup } = answers(linear({}));
    const list = await open({ getSetup });
    await live('09:00:00');
    now.rows = [connected];
    await live('09:00:30');
    expect(await list.html('linear')).toContain('data-status="connected"');
  });

  it('asks once for each check of the server, and for nothing else that changes on the page', async () => {
    const { getSetup } = answers(connected);
    await open({ getSetup });
    await live('09:00:00');
    const asked = getSetup.mock.calls.length;
    await live('09:00:00');
    await live('09:00:00', 'ok', [{ id: 'host:disk', category: 'host', state: 'broken', summary: 'The disk is full' }]);
    expect(getSetup).toHaveBeenCalledTimes(asked);
    await live('09:00:30');
    expect(getSetup).toHaveBeenCalledTimes(asked + 1);
  });

  it('waits until somebody looks at the page', async () => {
    const page = Object.assign(new EventTarget(), { hidden: true, querySelector: () => null, body: { nodeType: 1 } });
    vi.stubGlobal('document', page);
    const { now, getSetup } = answers(connected);
    const list = await open({ getSetup });
    const asked = getSetup.mock.calls.length;
    now.rows = [ranOut];
    await live('09:00:00', 'broken');
    await live('09:00:30', 'broken');
    expect(getSetup).toHaveBeenCalledTimes(asked);
    const look = async () => {
      page.hidden = false;
      await act(async () => void page.dispatchEvent(new Event('visibilitychange')));
      await settle();
    };
    await look();
    expect(await list.html('linear')).toContain('Sign in again');
    await look();
    expect(getSetup).toHaveBeenCalledTimes(asked + 1);
  });

  it('never goes back to an older answer that comes late', async () => {
    const late = held<ConnectorSetupResponse>();
    let now = setupOf([connected]);
    const getSetup = vi.fn(async () => now);
    const list = await open({ getSetup });
    getSetup.mockReturnValueOnce(late.promise);
    await live('09:00:00');
    now = setupOf([ranOut]);
    await live('09:00:00', 'broken');
    expect(await list.html('linear')).toContain('Sign in again');
    await act(async () => late.give(setupOf([connected])));
    await settle();
    expect(await list.html('linear')).toContain('Sign in again');
  });

  it('keeps what a scan found when an older answer comes late, and asks again for what that answer had', async () => {
    const [scan, late, again] = [held<ConnectorSetupResponse>(), held<ConnectorSetupResponse>(), held<ConnectorSetupResponse>()];
    const getSetup = vi.fn(async () => unscanned([github(), connected]));
    const list = await open({ getSetup, runMachineCheck: () => scan.promise });
    getSetup.mockReturnValueOnce(late.promise).mockReturnValueOnce(again.promise);
    await live('09:00:00');
    await act(async () => scan.give(setupOf([foundGitHub(), connected])));
    await act(async () => late.give(setupOf([github(), connected])));
    await settle();
    expect(await list.html('github')).toContain('Found on this Mac');
    await act(async () => again.give(setupOf([foundGitHub(), ranOut])));
    await settle();
    expect(await list.html('github')).toContain('Found on this Mac');
    expect(await list.html('linear')).toContain('Sign in again');
  });

  it('does not go back to what a scan brought when a newer answer was there before it', async () => {
    const scan = held<ConnectorSetupResponse>();
    let now = unscanned([foundGitHub(), connected]);
    const getSetup = vi.fn(async () => now);
    const list = await open({ getSetup, runMachineCheck: () => scan.promise });
    now = setupOf([foundGitHub(), ranOut]);
    await live('09:00:00', 'broken');
    await act(async () => scan.give(setupOf([foundGitHub(), connected])));
    await settle();
    expect(await list.html('linear')).toContain('Sign in again');
  });

  it('asks again with the next state when no answer came, though nothing new was checked', async () => {
    const { now, getSetup } = answers(connected);
    const list = await open({ getSetup });
    await live('09:00:00');
    now.rows = [ranOut];
    getSetup.mockRejectedValueOnce(new NoAnswerError(null));
    await live('09:00:00', 'broken');
    expect(await list.html('linear')).toContain('data-status="connected"');
    await live('09:00:00', 'broken');
    expect(await list.html('linear')).toContain('Sign in again');
  });

  it('asks again with the next state when a press here left an answer out', async () => {
    const late = held<ConnectorSetupResponse>();
    const { now, getSetup } = answers(connected, foundGitHub());
    const list = await open({ getSetup, connect: vi.fn(async () => ({ ok: true as const, service: connectedGitHub(null) })) });
    await live('09:00:00');
    now.rows = [ranOut, connectedGitHub(null)];
    getSetup.mockReturnValueOnce(late.promise);
    await live('09:00:00', 'broken');
    await list.press('github', 'data-onb-connect');
    await act(async () => late.give(setupOf([ranOut, foundGitHub()])));
    await settle();
    expect(await list.html('github')).toContain('data-status="connected"');
    await live('09:00:00', 'broken');
    expect(await list.html('linear')).toContain('Sign in again');
  });

  it('leaves a list that could not be loaded to Try again', async () => {
    const getSetup = vi.fn(async () => setupOf([connected])).mockRejectedValueOnce(new NoAnswerError(null));
    const list = await open({ getSetup });
    await live('09:00:00');
    expect(list.screen.markup()).toContain('Could not load your tools.');
    expect(hasAttr(list.screen.view(), 'data-onb-tools-loading')).toBe(false);
    await click(byType(list.screen.view(), 'button'));
    await settle();
    expect(await list.html('linear')).toContain('3 open issues are assigned to you');
  });
});

describe('disconnecting from a row', () => {
  it('asks once, and disconnects only on the second press', async () => {
    let connected = true;
    const revoke = vi.fn(async () => void (connected = false));
    const list = await open({
      getSetup: vi.fn(async () => setupOf([service(), connected ? connectedGitHub({ state: 'read', line: 'Nothing waits on you now' }) : foundGitHub()])), revoke,
    });
    await list.press('github', 'data-onb-disconnect');
    expect(await list.html('github')).toContain('Dusk stops reading GitHub. The GitHub CLI stays signed in.');
    await list.press('github', 'data-onb-keep');
    expect(list.tools().row('github').asking).toBe(false);
    await list.press('github', 'data-onb-disconnect');
    expect(await key(byAttr((await list.row('github')).view(), 'state'), 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(revoke).not.toHaveBeenCalled();
    await list.press('github', 'data-onb-disconnect');
    await list.press('github', 'data-onb-disconnect-now');
    expect(revoke).toHaveBeenCalledWith('github');
    expect(list.ids()).toEqual(['linear', 'github']);
    expect(await list.html('github')).toContain('Use this sign-in');
  });

  it('never says that it connects while it disconnects', async () => {
    const revoked = held<void>();
    let answers = 0;
    const on = connectedGitHub();
    // The list is asked for while the Disconnect is out, and says already that it is done. The next answer never comes.
    const getSetup = vi.fn(() => ((answers += 1) > 2 ? new Promise<never>(() => {}) : Promise.resolve(setupOf([answers === 1 ? on : foundGitHub()]))));
    const list = await open({ getSetup, revoke: vi.fn(() => revoked.promise) });
    await list.press('github', 'data-onb-disconnect');
    await list.press('github', 'data-onb-disconnect-now');
    // Too late to keep it, so nothing says that it was kept.
    await list.press('github', 'data-onb-keep');
    expect(await key(byAttr((await list.row('github')).view(), 'state'), 'Escape')).toEqual({ prevented: true, stopped: true });
    expect(list.tools().row('github').asking).toBe(true);
    await later(1500);
    expect(await list.html('github')).toContain('Disconnecting…');
    expect(await list.html('github')).not.toContain('Connecting…');
    await act(async () => revoked.give());
    await settle();
    const html = await list.html('github');
    expect(html).toContain('Use this sign-in');
    expect(html).not.toContain('onnecting…');
  });

  it('keeps the row connected when it could not be disconnected, with the reason', async () => {
    const list = await open({ getSetup: vi.fn(async () => setupOf([connectedGitHub(null)])), revoke: vi.fn(async () => Promise.reject(new Error('HTTP 500'))) });
    await list.press('github', 'data-onb-disconnect');
    await list.press('github', 'data-onb-disconnect-now');
    const html = await list.html('github');
    expect(html).toContain('data-status="connected"');
    expect(html).toContain('HTTP 500');
  });

  it('drops an account whose sign-in stopped working', async () => {
    let there = true;
    const list = await open({
      getSetup: vi.fn(async () => setupOf([there ? foundGitHub({ status: 'expired', authMode: 'gh_cli', accountLabel: 'dana-reyes' }) : github()])),
      revoke: vi.fn(async () => void (there = false)),
    });
    await list.press('github', 'data-onb-disconnect');
    const asking = await list.html('github');
    expect(asking).toContain('Dusk forgets this GitHub account. Nothing changes in the GitHub CLI.');
    expect(asking).not.toContain('Connect again');
    await list.press('github', 'data-onb-disconnect-now');
    expect(list.api.revoke).toHaveBeenCalledWith('github');
    expect(await list.html('github')).toContain('data-state="not_connected"');
  });

  it('connects and disconnects nothing in a replay of setup', async () => {
    const list = await open({ getSetup: vi.fn(async () => setupOf([foundGitHub(), service(), service({ id: 'slack', name: 'Slack', status: 'connected', authMode: 'api_key' })])) }, 'Nothing changes here.');
    await list.press('github', 'data-onb-connect');
    await list.press('linear', 'data-onb-connect');
    await list.press('slack', 'data-onb-disconnect');
    for (const id of ['github', 'linear', 'slack']) expect(await list.html(id)).toContain('Nothing changes here.');
    expect(list.api.connect).not.toHaveBeenCalled();
    expect(list.api.revoke).not.toHaveBeenCalled();
    expect([list.tools().row('linear').open, list.tools().row('slack').asking]).toEqual([false, false]);
  });
});

describe('an account that could not be checked or read', () => {
  const slack = (status: ConnectorSetupService['status'], intake: ToolIntake | null = null) =>
    service({ id: 'slack', name: 'Slack', status, authMode: 'api_key', accountLabel: 'Northwind', intake });
  const probed = (status: ConnectorSetupService['status']) => ({ ok: true, probe: { status } }) as ConnectorProbeResponse;

  it('is asked again on a press, and the row says so when that works', async () => {
    let status: ConnectorSetupService['status'] = 'error';
    const probe = vi.fn(async () => probed((status = 'connected')));
    const list = await open({ getSetup: vi.fn(async () => setupOf([slack(status)])), probe });
    expect(await list.html('slack')).toContain('The last check of this account did not work.');
    await list.press('slack', 'data-onb-check-tool');
    expect(probe).toHaveBeenCalledWith('slack');
    const html = await list.html('slack');
    expect(html).not.toContain('The last check of this account did not work.');
    // Nothing to check when all is well. The button is gone, so the row takes the keyboard.
    expect(html).not.toContain('data-onb-check-tool');
    expect(list.tools().row('slack').landed).toBeGreaterThan(0);
  });

  it('is checked and read again on a press when it could not be read', async () => {
    let intake: ToolIntake = { state: 'failed', line: 'Dusk could not read Slack just now. It tries again by itself.' };
    const older = held<ConnectorSetupResponse>();
    const getSetup = vi.fn(async () => setupOf([slack('connected', intake)]));
    const probe = vi.fn(async () => {
      intake = { state: 'reading', line: 'Reading what waits on you…' };
      return probed('connected');
    });
    const list = await open({ getSetup, probe });
    // The list is asked for by itself before the press, and that answer comes last.
    getSetup.mockImplementationOnce(() => older.promise);
    await later(10_000);
    await list.press('slack', 'data-onb-check-tool');
    older.give(setupOf([slack('connected', { state: 'failed', line: 'Dusk could not read Slack just now. It tries again by itself.' })]));
    await settle();
    expect(probe).toHaveBeenCalledTimes(1);
    const html = await list.html('slack');
    expect(html).toContain('Reading what waits on you…');
    expect(html).not.toContain('data-onb-check-tool');
  });

  it('says that the tool still does not answer, until a later read of it works', async () => {
    let now = slack('error', { state: 'read', line: '2 messages wait on your reply' });
    const list = await open({ getSetup: vi.fn(async () => setupOf([now])), probe: vi.fn(async () => probed('error')) });
    await list.press('slack', 'data-onb-check-tool');
    await later(10_000);
    expect(await list.html('slack')).toContain('Slack did not answer the check. Try again in a few minutes.');
    now = slack('connected', { state: 'read', line: 'Nothing waits on you now' });
    // The page asks by itself, as Dusk goes on reading.
    await later(10_000);
    const html = await list.html('slack');
    expect(html).toContain('Nothing waits on you now');
    expect(html).not.toMatch(/did not answer|did not work/);
  });
});

describe('saved keys and sign-ins that cannot be opened', () => {
  const CLOSED: ClosedSignIns = { reason: 'key_missing', why: 'The file connectors.key, which opens them, is missing.', folder: '/data/dusk/connectors' };
  const account = { authMode: 'api_key', accountLabel: 'dana@northwind.example' } as const;
  const locked = (id: string, name: string) => service({ id, name, status: 'connected', methods: [], locked: true, ...account });
  const gone = (id: string, name: string) => service({ id, name, status: 'expired', gone: true, ...account });
  const shut = () => setupOf([connectedGitHub(null), locked('linear', 'Linear'), locked('slack', 'Slack'), service({ id: 'jira', name: 'Jira', methods: [] })], { closed: CLOSED });
  const notice = (list: Awaited<ReturnType<typeof open>>) => mount(() => ClosedNotice({ tools: list.tools(), place: 'this Mac' }));

  it('leave every tool on the list, say why above it and name both ways back', async () => {
    const list = await open({ getSetup: vi.fn(async () => shut()) });
    expect(list.ids()).toEqual(['github', 'linear', 'slack', 'jira']);
    const html = (await notice(list)).markup();
    expect(html).toContain('Dusk cannot open your saved keys and sign-ins');
    expect(html).toContain('The file connectors.key, which opens them, is missing. Until that is put right, Linear and Slack are not read, and no new key or sign-in can be saved.');
    expect(html).toContain('If you have a copy of the folder <code>/data/dusk/connectors</code>, put it back on this Mac. This page then goes on by itself.');
    expect(html).toContain('Or start a new file and connect your tools again. The old one stays in that folder.');
    // It is above the rows, and the button is the only thing to press for them.
    const page = list.screen.markup();
    expect(page.indexOf('data-tools-closed')).toBeLessThan(page.indexOf('data-onb-service'));
    for (const id of ['linear', 'slack']) {
      const row = await list.html(id);
      expect(row).toMatch(/data-state="locked".*Not read now.*As dana@northwind\.example/s);
      expect(row).not.toContain('<button');
    }
    expect(await list.html('jira')).not.toContain('<button');
    expect(await list.html('github')).toContain('Connected');
  });

  it('are worded for one tool, for none, and for a folder that this computer keeps shut', () => {
    const words = (patch: Partial<ClosedSignIns>, services: ConnectorSetupService[]) => closedWords({ ...CLOSED, ...patch }, services, 'Studio');
    expect(words({}, [locked('linear', 'Linear')]).what).toContain('Until that is put right, Linear is not read, and no new key or sign-in can be saved.');
    expect(words({}, [service()]).what).toContain('Until that is put right, no new key or sign-in can be saved.');
    expect(Object.values(words({ reason: 'no_access' }, []).back).join('')).toBe('Let Dusk read the folder /data/dusk/connectors on Studio again. This page then goes on by itself.');
  });

  it('get a new file on a press, and then each tool asks to be connected again', async () => {
    let now = shut();
    const startNewFile = vi.fn(async () => (now = setupOf([connectedGitHub(null), gone('linear', 'Linear'), gone('slack', 'Slack')])));
    const list = await open({ getSetup: vi.fn(async () => now), startNewFile });
    await click(byAttr((await notice(list)).view(), 'data-new-file'));
    await settle();
    expect(startNewFile).toHaveBeenCalledTimes(1);
    expect(list.screen.markup()).not.toContain('data-tools-closed');
    const row = await list.html('linear');
    expect(row).toContain('Dusk no longer has this key');
    expect(row).toContain('Connect again');
    // The button is gone, so the first tool that needs the person takes the keyboard.
    expect([list.tools().row('linear').landed > 0, list.tools().row('slack').landed]).toEqual([true, 0]);
    expect(toolWords(gone('linear', 'Linear'), 'this Mac')).toMatchObject({ pill: { text: 'Sign in again' }, main: { press: { kind: 'open' } } });
    expect(toolWords({ ...gone('linear', 'Linear'), authMode: 'oauth_pkce' }, 'this Mac').line).toBe('Dusk no longer has this sign-in');
  });

  it('take an open panel away with the ways in, instead of saying that there are none yet', async () => {
    let now = setupOf([connectedGitHub(), service()]);
    const list = await open({ getSetup: vi.fn(async () => now) });
    await list.press('linear', 'data-onb-connect');
    expect(await list.html('linear')).toContain('data-onb-connect-panel');
    now = setupOf([connectedGitHub(null), service({ methods: [] })], { closed: CLOSED });
    await later(5_000);
    expect(list.tools().row('linear').open).toBe(true);
    expect(await list.html('linear')).not.toMatch(/data-onb-connect-panel|not available yet/);
  });

  it('say why no new file could be started', async () => {
    const text = 'Dusk could not start a new file in /data/dusk/connectors. Check that it may write there, then try again.';
    const list = await open({ getSetup: vi.fn(async () => shut()), startNewFile: vi.fn(async () => Promise.reject(new Error(text))) });
    await click(byAttr((await notice(list)).view(), 'data-new-file'));
    await settle();
    await later(10_000);
    expect((await notice(list)).markup()).toContain(text);
  });

  it.each([
    ['', shut],
    [', also after a new file', () => setupOf([connectedGitHub(null), gone('linear', 'Linear')])],
  ])('are asked for again by themselves, so the page goes on once the folder is back%s', async (_, before) => {
    let now = before();
    const getSetup = vi.fn(async () => now);
    const list = await open({ getSetup });
    now = setupOf([connectedGitHub(null), service({ status: 'connected', intake: { state: 'read', line: 'Nothing waits on you now' }, ...account })]);
    await later(10_000);
    expect(list.screen.markup()).not.toContain('data-tools-closed');
    expect(await list.html('linear')).toContain('Nothing waits on you now');
    const asked = getSetup.mock.calls.length;
    await later(30_000);
    expect(getSetup).toHaveBeenCalledTimes(asked);
  });

  it('stay as they are in a replay of setup', async () => {
    const list = await open({ getSetup: vi.fn(async () => shut()) }, 'Nothing changes here.');
    await click(byAttr((await notice(list)).view(), 'data-new-file'));
    await settle();
    expect(list.api.startNewFile).not.toHaveBeenCalled();
    expect((await notice(list)).markup()).toContain('Nothing changes here.');
  });
});

describe('what the scan found', () => {
  const card = (patch: Partial<Parameters<typeof ToolScan>[0]['tools']>) =>
    mount(() => ToolScan({ place: 'this Mac', tools: { setup: setupOf([]), services: null, scanning: false, loadError: null, scanError: null, scan: vi.fn(), ...patch } }));
  const panel = (patch: Parameters<typeof card>[0]) => card(patch).then((screen) => screen.markup());

  it('asks first, with one button and what it would look at', async () => {
    const scan = vi.fn(async () => undefined);
    // Its key is in Dusk's own settings file, so the scan has nothing to do with it.
    const setup = unasked([service({ methods: ['settings_file', 'api_key'] }), github()]);
    const asks = await card({ setup, services: setup.services, scan });
    const html = asks.markup();
    expect(html).toContain('Let Dusk find your tools on this Mac');
    expect(html).toContain('nothing leaves this Mac');
    expect(html).toContain('Find my tools');
    expect(html).not.toMatch(/Looking|Scan again|Found on|Nothing found|data-onb-found|Where Dusk looked/);
    await click(byAttr(asks.view(), 'data-onb-run-check', true));
    expect(scan).toHaveBeenCalledTimes(1);
    expect(await panel({ setup, services: setup.services, scanning: true })).toContain('Looking on this Mac…');
  });

  it('names the tools it found, marks the connected ones, and leaves the others out', async () => {
    const services = [connectedGitHub(), service({ usedBy: ['Claude Code'] }), service({ id: 'plane', name: 'Plane' })];
    const html = await panel({ setup: setupOf(services), services });
    expect(html).toContain('Found on this Mac');
    expect(html).toMatch(/data-onb-found="github" data-connected="true"/);
    expect(html).toMatch(/data-onb-found="linear">/);
    expect(html).not.toContain('data-onb-found="plane"');
  });

  it('says that it is looking, that nothing was found, and which place could not be read', async () => {
    expect(await panel({ setup: unscanned([]), scanning: true })).toContain('Looking on this Mac…');
    const none = setupOf([github()], {
      lastCheck: { checkedAt: 'now', sources: [
        { source: 'gh_cli', label: 'GitHub CLI', state: 'failed', summary: 'Did not answer' }, { source: 'agent_app', label: 'Codex', state: 'none', summary: 'No tools set up' },
      ] },
    });
    const html = await panel({ setup: none, services: none.services });
    expect(html).toContain('Nothing found on this Mac');
    expect(html).toContain('GitHub CLI: did not answer');
    expect(html).toContain('No tools set up');
    // A failed scan found nothing and also ruled nothing out.
    const failed = await panel({ setup: unscanned([github()]), scanError: 'Could not look for tools.' });
    expect(failed).toContain('Could not look for tools.');
    expect(failed).not.toContain('Nothing found');
  });

  it('does not say that it is looking before it knows of a yes, or when the list could not be loaded', async () => {
    const loading = await panel({ setup: null });
    expect(loading).toContain('aria-busy="true"');
    expect(loading).not.toMatch(/Looking|Tools on|data-onb-run-check/);
    const lost = await panel({ setup: null, loadError: 'Could not load your tools.' });
    expect(lost).toContain('Tools on this Mac');
    expect(lost).not.toMatch(/Looking|onb-skeleton|data-onb-run-check/);
  });

  it('always says what it reads, and never speaks of T3', async () => {
    for (const setup of [unasked([]), unscanned([]), setupOf([foundGitHub()])]) {
      const html = await panel({ setup, services: setup.services, scanning: setup.scanDue });
      expect(html).toContain('keeps names, never keys');
      expect(html).not.toContain('T3');
    }
  });
});
