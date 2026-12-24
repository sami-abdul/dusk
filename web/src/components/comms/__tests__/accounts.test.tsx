import { BRAND, type ConnectorConnectionStatus, type ConnectorSetupResponse } from '@dusk/shared';
import type { WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { act, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { LOOK_AGAIN_MS, Nobody } from '@/components/comms/states';
import { connectorsApi } from '@/lib/connectors-api';
import { whatsappApi } from '@/lib/whatsapp-api';
import { find, installBrowser, mount, withData, wordsOf } from './harness';

/** What Comms says while nobody wrote yet: which tools bring messages, and whether one is connected. */

type Tools = Record<string, ConnectorConnectionStatus | 'expired, no way in' | 'connected, last read failed' | 'connected, locked'>;
type WhatsApp = Pick<WhatsAppStatusResponse, 'state'> & Partial<Pick<WhatsAppStatusResponse, 'connected' | 'selection'>>;
const NAMES: Record<string, string> = { github: 'GitHub', slack: 'Slack', missive: 'Missive', 'outlook-zoho': 'Outlook' };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** What the two addresses answer from now on. Null is no answer. */
function answers(tools: Tools | null, whatsapp: WhatsApp | null, computer = { name: 'Studio', mac: false }) {
  const services = Object.entries(tools ?? {}).map(([id, status]) => ({
    id, name: NAMES[id], status: status.split(',')[0], methods: status.endsWith('no way in') ? [] : ['api_key'], usedBy: [],
    intake: status.endsWith('failed') ? { state: 'failed', line: 'It could not be read just now.' } : null,
    ...(status.endsWith('locked') ? { locked: true } : {}),
  }));
  const setup = vi.spyOn(connectorsApi, 'getSetup');
  const mac = vi.spyOn(whatsappApi, 'status');
  if (tools) setup.mockResolvedValue({ services, computer } as unknown as ConnectorSetupResponse);
  else setup.mockRejectedValue(new Error('HTTP 500'));
  if (whatsapp) mac.mockResolvedValue({ connected: false, selection: NO_CHATS, ...whatsapp } as WhatsAppStatusResponse);
  else mac.mockRejectedValue(new Error('HTTP 500'));
}

const open = () => mount(() => Nobody({
  tab: 'all', counts: { waiting_on_you: 0, drafts: 0, all: 0 }, anyone: false, workspaceLabel: null, inNeedsYou: 0, syncing: false,
  onTab: () => {}, onSync: () => {}, onOpenConnectors: () => {},
}));

/** The state, the sentence and the buttons on the screen. */
function said(tree: ReactNode) {
  const state = find(tree, (props) => props['data-comms-empty'] !== undefined)!;
  const buttons = ['data-connect-account', 'data-check-now'].map((name) => withData(tree, name)).filter((props) => props !== null);
  return [state['data-comms-empty'], state.line, buttons.map((props) => wordsOf(props.children)).join(', ')];
}

async function empty(...given: Parameters<typeof answers>) {
  installBrowser();
  answers(...given);
  const page = await open();
  const now = said(page.now());
  await page.unmount();
  return now;
}

const NONE: Tools = { github: 'connected', slack: 'disconnected', missive: 'disconnected' };
const LINUX = { state: 'not_mac' } as const;
const MAC = { name: 'Studio', mac: true };
const NO_CHATS = { allChats: false, chatIds: [] };
const ALL_CHATS = { allChats: true, chatIds: [] };

it.each<[string, Tools, WhatsApp | null, string]>([
  ['on Linux', NONE, LINUX, 'Connect Slack or Missive, and their messages show up here.'],
  ['on a Mac', NONE, { state: 'not_connected' }, 'Connect Slack, Missive or WhatsApp, and their messages show up here.'],
  ['with a Microsoft app', { ...NONE, 'outlook-zoho': 'disconnected' }, LINUX, 'Connect Slack, Missive or Outlook, and their messages show up here.'],
  ['on Linux without an answer about WhatsApp', NONE, null, 'Connect Slack or Missive, and their messages show up here.'],
  ['with a WhatsApp that still waits for the permission', NONE, { state: 'needs_full_disk_access', connected: true }, 'Connect Slack, Missive or WhatsApp, and their messages show up here.'],
  ['with one tool', { slack: 'disconnected' }, LINUX, 'Connect Slack, and its messages show up here.'],
  ['with none', { github: 'connected' }, LINUX, 'Connect an account, and its messages show up here.'],
])('names the tools that can be connected %s', async (_, tools, whatsapp, sentence) => {
  expect(await empty(tools, whatsapp)).toEqual(['no-account', `${sentence} Nothing is sent without you.`, 'Connect an account']);
});

it.each<[string, Tools | null, WhatsApp | null, string]>([
  ['Slack is connected', { ...NONE, slack: 'connected' }, LINUX, 'connected'],
  ['the last check of Slack failed', { ...NONE, slack: 'error' }, LINUX, 'connected'],
  ['WhatsApp is connected', NONE, { state: 'ready', connected: true, selection: ALL_CHATS }, 'connected'],
  ['WhatsApp uses its chats for a moment', NONE, { state: 'busy', connected: true, selection: ALL_CHATS }, 'connected'],
  ['WhatsApp is connected and nothing else is known', null, { state: 'ready', connected: true, selection: ALL_CHATS }, 'connected'],
  ['nothing is known', null, LINUX, 'unknown'],
])('knows whether an account is connected when %s', async (_, tools, whatsapp, state) => {
  expect((await empty(tools, whatsapp))[0]).toBe(state);
});

const CLOSED: WhatsApp = { state: 'needs_full_disk_access', connected: true, selection: ALL_CHATS };

it.each<[string, Tools | null, WhatsApp | null, string]>([
  ['a sign-in ran out', { ...NONE, slack: 'expired' }, LINUX, 'Slack right now, so its messages'],
  ['a sign-in ran out and has no way back in here', { ...NONE, 'outlook-zoho': 'expired, no way in' }, LINUX, 'Outlook right now, so its messages'],
  ['macOS no longer lets it read WhatsApp', NONE, CLOSED, 'WhatsApp right now, so its messages'],
  ['WhatsApp changed how it keeps its chats', null, { ...CLOSED, state: 'schema_mismatch' }, 'WhatsApp right now, so its messages'],
  ['the last read of Slack failed', { ...NONE, slack: 'connected, last read failed' }, LINUX, 'Slack right now, so its messages'],
  ['the saved sign-in of Slack cannot be opened', { ...NONE, slack: 'connected, locked' }, LINUX, 'Slack right now, so its messages'],
  ['nobody can say how the Mac stands', { ...NONE, slack: 'expired' }, null, 'Slack right now, so its messages'],
])('names the account it cannot read when %s', async (_, tools, whatsapp, middle) => {
  expect(await empty(tools, whatsapp, MAC)).toEqual(['stuck', `${BRAND.name} cannot read ${middle} do not show up here.`, 'See what to do, Check now']);
});

it('says which account works next to those it cannot read', async () => {
  const sentence = `${BRAND.name} cannot read Slack and WhatsApp right now, so their messages do not show up here.`;
  const closed: WhatsApp = { ...CLOSED, state: 'unreadable' };
  expect((await empty({ slack: 'expired', missive: 'connected' }, closed, MAC))[1]).toBe(`${sentence} Missive is connected.`);
  expect((await empty({ slack: 'expired', missive: 'connected', 'outlook-zoho': 'connected' }, closed, MAC))[1]).toBe(`${sentence} Missive and Outlook are connected.`);
});

it('looks again by itself while it cannot read an account, and no longer once it can', async () => {
  installBrowser();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  answers(NONE, { ...CLOSED, state: 'asking' }, MAC);
  const page = await open();
  const later = () => act(async () => void (await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS)));
  expect(said(page.now())[0]).toBe('stuck');
  await later();
  expect(said(page.now())[0]).toBe('stuck');

  // The person pressed Allow on the Mac.
  answers(NONE, { ...CLOSED, state: 'ready' }, MAC);
  await later();
  expect(said(page.now())[0]).toBe('connected');
  const asked = vi.mocked(whatsappApi.status).mock.calls.length;
  await later();
  expect(whatsappApi.status).toHaveBeenCalledTimes(asked);
  await page.unmount();
});

it('claims nothing about a Mac whose WhatsApp gave no answer', async () => {
  expect((await empty(NONE, null, MAC))[0]).toBe('unknown');
  expect((await empty({ ...NONE, slack: 'connected' }, null, MAC))[0]).toBe('connected');
});
