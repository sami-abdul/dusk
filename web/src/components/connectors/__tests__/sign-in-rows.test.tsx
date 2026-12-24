import type { ConnectorProbeResponse, ConnectorSetupResponse, ConnectorSetupService } from '@dusk/shared';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  byAttr, byType, call, click, findAll, hasAttr, key, mount, settle, stubWindow, unmountAll,
} from '../../onboarding/__tests__/harness';
import { ConnectPanel } from '../ConnectPanel';
import { ServiceRow, ToolList, ToolRow } from '../ToolRow';
import { disconnectWords, signsInAtOnce, toolWords } from '../tool-words';
import { useTools, type Tools, type ToolsApi } from '../useTools';

const linear = (patch: Partial<ConnectorSetupService> = {}): ConnectorSetupService => ({
  id: 'linear', name: 'Linear', blurb: 'Issues assigned to you and due', sendPolicy: 'read_only',
  status: 'disconnected', authMode: null, accountLabel: null, methods: ['sign_in', 'api_key'],
  apiKey: { fields: [{ id: 'apiKey', label: 'Personal API key', secret: true, placeholder: 'lin_api_…' }], helpUrl: 'https://linear.app/settings', helpText: 'Make a key.' },
  ghLogin: null, usedBy: [], intake: null, ...patch,
});
const signedIn = (patch: Partial<ConnectorSetupService> = {}) =>
  linear({ status: 'connected', authMode: 'remote_oauth', accountLabel: 'Dana Reyes, Northwind', intake: { state: 'read', line: '3 open issues are assigned to you, 1 is due' }, ...patch });
const ranOut = signedIn({ status: 'expired', intake: null });
const setupOf = (services: ConnectorSetupService[]): ConnectorSetupResponse => ({ services, scanAllowed: true, scanDue: false, computer: { name: 'Studio', mac: true }, lastCheck: { checkedAt: 'now', sources: [] } });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ location: { search: '', href: 'http://localhost/', origin: 'http://localhost', hostname: 'localhost' } });
  vi.useFakeTimers();
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The list with one row, which a test can change under it. */
async function open(first: ConnectorSetupService, patch: Partial<ToolsApi> = {}, preview: string | null = null) {
  const now = { service: first };
  const api: ToolsApi = {
    getSetup: vi.fn(async () => setupOf([now.service])), runMachineCheck: vi.fn(async () => setupOf([now.service])),
    connect: vi.fn(), revoke: vi.fn(async () => undefined), probe: vi.fn(), startOAuth: vi.fn(), startNewFile: vi.fn(), ...patch,
  };
  let tools!: Tools;
  const screen = await mount(() => {
    tools = useTools({ api, preview });
    return ToolList({ tools, place: 'this Mac' });
  });
  await settle();
  const row = () => mount(() => ServiceRow(findAll(screen.view(), (el) => el.type === ServiceRow)[0].props as Parameters<typeof ServiceRow>[0]));
  return {
    row, now, view: () => screen.view(),
    press: async (button: string) => {
      await click(byAttr((await row()).view(), button, 'linear'));
      await settle();
    },
  };
}

describe('the words of a tool with a sign-in of its own', () => {
  const words = (patch: Partial<ConnectorSetupService>) => toolWords(linear(patch), 'this Mac');

  it('names the person, and what is still needed when only an agent uses the tool', () => {
    expect(toolWords(signedIn(), 'this Mac')).toMatchObject({ state: 'connected', line: 'As Dana Reyes, Northwind', main: null, other: null });
    expect(words({ usedBy: ['Codex'] })).toMatchObject({ note: 'Dusk needs a sign-in of its own.', main: { text: 'Connect', press: { kind: 'open' } } });
    expect(disconnectWords(signedIn())).toBe('Dusk stops reading Linear and signs out.');
  });

  it('offers the sign-in beside a key that was found', () => {
    const methods: ConnectorSetupService['methods'] = ['sign_in', 'settings_file', 'api_key'];
    expect(words({ methods })).toMatchObject({ main: { text: 'Use this key' }, other: 'Sign in instead' });
    expect(words({ methods, status: 'expired', authMode: 'settings_file' })).toMatchObject({ main: { text: 'Connect again' }, other: 'Sign in instead' });
  });

  it('needs no press to show the sign-in only when a sign-in ran out', () => {
    expect(toolWords(ranOut, 'this Mac')).toMatchObject({ pill: { text: 'Sign in again' }, line: 'Your Linear sign-in ran out' });
    expect([ranOut, signedIn(), linear(), linear({ status: 'expired', authMode: 'api_key' }), signedIn({ status: 'expired', methods: ['api_key'] })].map(signsInAtOnce))
      .toEqual([true, false, false, false, false]);
  });
});

describe('a row with a sign-in', () => {
  it('opens the panel with the sign-in, and turns connected once it is done', async () => {
    const list = await open(linear());
    await list.press('data-onb-connect');
    const panel = byType((await list.row()).view(), ConnectPanel);
    expect((panel.service as ConnectorSetupService).methods).toEqual(['sign_in', 'api_key']);
    list.now.service = signedIn();
    await call(panel.onSignedIn);
    await settle();
    const html = (await list.row()).markup();
    expect(html).toContain('As Dana Reyes, Northwind');
    expect(html).toContain('3 open issues are assigned to you, 1 is due');
    expect(html).not.toContain('data-onb-connect-panel');
  });

  it.each([
    ['takes the keyboard when the button that had it went with the panel', true],
    ['leaves the keyboard where the person went on meanwhile', false],
  ])('%s', async (_, gone) => {
    const list = await open(linear());
    await list.press('data-onb-connect');
    const props = findAll(list.view(), (el) => el.type === ServiceRow)[0].props as Parameters<typeof ServiceRow>[0];
    // One row that stays while the list's own look says that the tool is connected.
    let says!: (service: ConnectorSetupService) => void;
    const row = await mount(() => {
      const [service, set] = useState(props.service);
      says = set;
      return ServiceRow({ ...props, service });
    });
    const focus = vi.fn();
    const body = {};
    (byType(row.view(), ToolRow).rowRef as { current: unknown }).current = { focus, ownerDocument: { body, activeElement: gone ? body : {} } };
    await act(async () => says(signedIn()));
    expect(row.markup()).toContain('data-status="connected"');
    expect(focus).toHaveBeenCalledTimes(gone ? 1 : 0);
  });

  it('offers the sign-in at once when it ran out, with no button in the way', async () => {
    const list = await open(ranOut);
    const row = await list.row();
    expect(row.markup()).toContain('Your Linear sign-in ran out');
    expect(hasAttr(row.view(), 'data-onb-connect')).toBe(false);
    expect((byType(row.view(), ConnectPanel).service as ConnectorSetupService).methods).toEqual(['sign_in', 'api_key']);
    // There is nothing to close here, so Escape belongs to the page.
    expect(await key(byAttr(row.view(), 'state'), 'Escape')).toEqual({ prevented: false, stopped: false });
  });

  it('puts the question in place of that sign-in when the person would rather disconnect, and takes it back', async () => {
    const list = await open(ranOut);
    await list.press('data-onb-disconnect');
    const asked = (await list.row()).markup();
    expect(asked).toContain('Dusk forgets this Linear account.');
    expect(asked).not.toContain('data-onb-connect-panel');
    await list.press('data-onb-keep');
    expect((await list.row()).markup()).toContain('data-onb-connect-panel');
  });

  it('prepares no sign-in in a replay of setup', async () => {
    const list = await open(ranOut, {}, 'Nothing changes here.');
    expect((await list.row()).markup()).not.toContain('data-onb-connect-panel');
    await list.press('data-onb-connect');
    const html = (await list.row()).markup();
    expect(html).toContain('Nothing changes here.');
    expect(html).not.toContain('data-onb-connect-panel');
  });

  it('says what is wrong when the person has it checked again', async () => {
    const summary = 'Linear does not let this sign-in read.';
    const failing = signedIn({ intake: { state: 'failed', line: 'Linear could not be read.' } });
    const list = await open(failing, { probe: vi.fn(async () => ({ ok: false, probe: { status: 'error', summary } }) as ConnectorProbeResponse) });
    await list.press('data-onb-check-tool');
    const html = (await list.row()).markup();
    expect(html).toContain(summary);
    expect(html).not.toContain('did not answer');
  });

  it('says what a Disconnect left at the company, until something else is done', async () => {
    const left = 'Dusk deleted its copy of this sign-in, but Linear did not say that it ended it.';
    const list = await open(signedIn(), { revoke: vi.fn(async () => ({ note: left })) });
    await list.press('data-onb-disconnect');
    list.now.service = linear();
    await list.press('data-onb-disconnect-now');
    const html = (await list.row()).markup();
    expect(html).toContain('data-state="not_connected"');
    expect(html).toContain(left);
    await list.press('data-onb-connect');
    expect((await list.row()).markup()).not.toContain(left);
    await act(async () => undefined);
  });

  it('says what an earlier sign-in left at the company, also while the tool is connected another way', async () => {
    const leftover = 'Dusk deleted its copy of your earlier sign-in, but Linear did not say that it ended it.';
    const list = await open(signedIn({ authMode: 'api_key', accountLabel: 'dana@northwind.example', leftover }));
    const html = (await list.row()).markup();
    expect(html).toContain('data-status="connected"');
    expect(html).toContain(leftover);
  });
});
