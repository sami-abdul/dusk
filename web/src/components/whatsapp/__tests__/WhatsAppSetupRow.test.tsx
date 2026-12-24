import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppMacState, WhatsAppSelection, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { byAttr, byType, call, click, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { ToolRow } from '@/components/connectors/ToolRow';
import { PREVIEW_TEXT } from '@/components/onboarding/ConnectorsStep';
import { FluidProvider } from '@/lib/fluid-provider';
import type { WhatsAppApi } from '@/lib/whatsapp-api';
import { leftPicks, type WhatsAppControl } from '../useWhatsApp';
import { WhatsAppPanel } from '../WhatsAppConnectPanel';
import { WhatsAppSetupRow, type Saver, type WhatsAppSetupRowProps } from '../WhatsAppSetupRow';

const status = (state: WhatsAppMacState, patch: Partial<WhatsAppStatusResponse> = {}): WhatsAppStatusResponse => ({
  state, connected: state !== 'not_connected' && state !== 'not_mac', connectedAt: null, selection: { allChats: false, chatIds: [] },
  fullDiskAccess: null, missing: [], lastReadAt: null, ...patch,
});
const render = (state: WhatsAppMacState, props: Partial<WhatsAppSetupRowProps> = {}) =>
  renderToStaticMarkup(<FluidProvider><ul><WhatsAppSetupRow here initial={{ status: status(state), chats: null }} {...props} /></ul></FluidProvider>);

function fakeApi(first: WhatsAppStatusResponse) {
  let now = first;
  const answer = async () => now;
  return {
    says: (next: WhatsAppStatusResponse) => { now = next; },
    api: {
      status: vi.fn(answer), chats: vi.fn(async () => ({ status: now, chats: [] })), connect: vi.fn(answer), saveSelection: vi.fn(answer), disconnect: vi.fn(answer),
    } satisfies WhatsAppApi,
  };
}

beforeEach(() => {
  leftPicks.current = null;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
});

afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

describe('WhatsApp in setup step 4', () => {
  it('lists WhatsApp with its logo and its own Connect', () => {
    const html = render('not_connected');
    expect(html).toContain('data-onb-service="whatsapp"');
    expect(html).toContain('aria-label="Connect: WhatsApp"');
    expect(html).toContain('Chats you choose on this Mac. Replies open in WhatsApp for you to send.');
    expect(html).toContain('data-logo="whatsapp"');
    expect(html).not.toContain('data-whatsapp-panel');
  });

  it('opens the same panel as Settings', () => {
    const html = render('not_opened', { initiallyOpen: true });
    expect(html).toContain('data-whatsapp-panel');
    expect(html).toContain('aria-expanded="true"');
  });

  it('opens when it is asked for while it is on the page, as it is, and stays with the tools that were not connected', async () => {
    const { api, says } = fakeApi(status('not_connected'));
    const told = vi.fn();
    let ask!: (visit: number | undefined) => void;
    const row = await mount(() => {
      const [visit, setVisit] = useState<number>();
      ask = setVisit;
      return WhatsAppSetupRow({ api, here: true, visit, onConnectedChange: told });
    });
    const isOpen = () => Boolean(byType(row.view(), ToolRow).below);
    expect(isOpen()).toBe(false);
    await call(ask, 1);
    expect(isOpen()).toBe(true);
    // Another tool is asked for, which closes nothing here.
    await call(ask, undefined);
    expect(isOpen()).toBe(true);
    await click(byAttr(byType(row.view(), ToolRow).action, 'data-onb-connect'));
    await call(ask, 2);
    expect(isOpen()).toBe(true);
    says(status('ready', { selection: { allChats: true, chatIds: [] } }));
    await call(() => (byType(byType(row.view(), ToolRow).below, WhatsAppPanel).wa as WhatsAppControl).check());
    expect(told).toHaveBeenLastCalledWith(true, false);
  });

  it('connects and changes nothing in a replay of setup', async () => {
    const { api } = fakeApi(status('not_connected'));
    const row = await mount(() => WhatsAppSetupRow({ api, previewText: PREVIEW_TEXT, here: true }));
    await click(byAttr(byType(row.view(), ToolRow).action, 'data-onb-connect'));
    expect(row.markup()).toContain(PREVIEW_TEXT);
    expect(row.markup()).not.toContain('data-whatsapp-panel');
    expect(api.connect).not.toHaveBeenCalled();
  });

  it('has the picks of before Back in setup, and none of them in a replay', async () => {
    leftPicks.current = { allChats: false, chatIds: ['1@g.us', '2@g.us'] };
    const { api } = fakeApi(status('ready'));
    const saver: { current: Saver | null } = { current: null };
    const row = await mount(() => WhatsAppSetupRow({ api, here: true, saver }));
    expect(row.markup()).toContain('2 chats picked, not saved yet');
    expect(saver.current).not.toBeNull();
    await unmountAll();
    const replay = await mount(() => WhatsAppSetupRow({ api, here: true, saver, previewText: PREVIEW_TEXT }));
    expect(replay.markup()).not.toContain('not saved yet');
    expect(saver.current).toBeNull();
  });

  it('shows nothing off the Mac, and nothing before it knows', () => {
    expect(render('not_mac')).not.toContain('data-onb-service');
    expect(render('not_mac', { initial: null })).not.toContain('data-onb-service');
  });

  it('connects with the press on Connect, so nobody presses it twice', async () => {
    const { api, says } = fakeApi(status('not_connected'));
    const row = await mount(() => WhatsAppSetupRow({ api, here: true }));
    says(status('not_opened'));
    await click(byAttr(byType(row.view(), ToolRow).action, 'data-onb-connect'));
    expect(api.connect).toHaveBeenCalledTimes(1);
    expect(row.markup()).toContain('data-state="not_opened"');
    // Closing and opening it later goes on, and does not connect again.
    await click(byAttr(byType(row.view(), ToolRow).action, 'data-onb-connect'));
    expect(row.markup()).toContain('aria-label="Finish: WhatsApp"');
    await click(byAttr(byType(row.view(), ToolRow).action, 'data-onb-connect'));
    expect(api.connect).toHaveBeenCalledTimes(1);
  });

  it('opens by itself when the page was loaded again in the middle of the steps', async () => {
    vi.stubGlobal('localStorage', { getItem: () => 'switch', setItem() {}, removeItem() {} });
    const { api } = fakeApi(status('needs_full_disk_access'));
    const row = await mount(() => WhatsAppSetupRow({ api, here: true }));
    expect(byType(row.view(), ToolRow).below).toBeTruthy();
  });

  it('gives setup what it takes to save picked chats, and opens when that did not work', async () => {
    const { api, says } = fakeApi(status('ready'));
    const saver: { current: Saver | null } = { current: null };
    const row = await mount(() => WhatsAppSetupRow({ api, here: true, initiallyOpen: true, saver }));
    expect(saver.current).toBeNull();
    const panel = () => byType(byType(row.view(), ToolRow).below, WhatsAppPanel).wa as WhatsAppControl;
    const picks: WhatsAppSelection = { allChats: true, chatIds: [] };
    await call(() => panel().pick(picks));
    // Closed with its picks, and Dusk away: setup hears that nothing was saved, and the row shows why.
    await click(byAttr(byType(row.view(), ToolRow).action, 'data-onb-connect'));
    api.saveSelection.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    let saved: boolean | undefined;
    const save = () => call(async () => { saved = await saver.current!(); });
    await save();
    expect(saved).toBe(false);
    expect(panel().problem).toContain('did not answer');

    says(status('ready', { selection: picks }));
    await save();
    expect(saved).toBe(true);
    expect(api.saveSelection).toHaveBeenLastCalledWith(picks);
    expect(saver.current).toBeNull();
  });

  it('tells the list whether it was connected before, or here', async () => {
    const chosen = { selection: { allChats: true, chatIds: [] } };
    const { api, says } = fakeApi(status('ready', chosen));
    const told = vi.fn();
    const row = await mount(() => WhatsAppSetupRow({ api, here: true, onConnectedChange: told }));
    expect(told).toHaveBeenLastCalledWith(true, true);
    await row.unmount();

    says(status('not_connected'));
    const later = await mount(() => WhatsAppSetupRow({ api, here: true, onConnectedChange: told }));
    expect(told).toHaveBeenLastCalledWith(false, true);
    says(status('ready', chosen));
    await click(byAttr(byType(later.view(), ToolRow).action, 'data-onb-connect'));
    await call(async () => {});
    expect(told).toHaveBeenLastCalledWith(true, false);
  });
});
