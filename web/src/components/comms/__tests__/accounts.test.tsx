import type { ConnectorConnectionStatus, ConnectorSetupResponse } from '@dusk/shared';
import type { WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { afterEach, expect, it, vi } from 'vitest';
import { Nobody } from '@/components/comms/states';
import { connectorsApi } from '@/lib/connectors-api';
import { whatsappApi } from '@/lib/whatsapp-api';
import { find, installBrowser, mount } from './harness';

/** What Comms says while nobody wrote yet: which tools bring messages, and whether one is connected. */

type Tools = Record<string, ConnectorConnectionStatus | 'expired, no way in'>;
type WhatsApp = Pick<WhatsAppStatusResponse, 'state'> & Partial<Pick<WhatsAppStatusResponse, 'connected' | 'selection'>>;
const NAMES: Record<string, string> = { github: 'GitHub', slack: 'Slack', missive: 'Missive', 'outlook-zoho': 'Outlook' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function empty(tools: Tools | null, whatsapp: WhatsApp | null, computer = { name: 'Studio', mac: false }) {
  installBrowser();
  const services = Object.entries(tools ?? {}).map(([id, status]) => ({
    id, name: NAMES[id], status: status.split(',')[0], methods: status.endsWith('no way in') ? [] : ['api_key'], usedBy: [],
  }));
  const setup = vi.spyOn(connectorsApi, 'getSetup');
  const mac = vi.spyOn(whatsappApi, 'status');
  if (tools) setup.mockResolvedValue({ services, computer } as unknown as ConnectorSetupResponse);
  else setup.mockRejectedValue(new Error('HTTP 500'));
  if (whatsapp) mac.mockResolvedValue({ connected: false, selection: NO_CHATS, ...whatsapp } as WhatsAppStatusResponse);
  else mac.mockRejectedValue(new Error('HTTP 500'));
  const page = await mount(() => Nobody({
    tab: 'all', counts: { waiting_on_you: 0, drafts: 0, all: 0 }, anyone: false, workspaceLabel: null, inNeedsYou: 0, syncing: false, onTab: () => {},
  }));
  const said = find(page.now(), (props) => props['data-comms-empty'] !== undefined)!;
  await page.unmount();
  return [said['data-comms-empty'], said.line];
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
  ['with an Outlook from before that has no way back in', { ...NONE, 'outlook-zoho': 'expired, no way in' }, LINUX, 'Connect Slack or Missive, and their messages show up here.'],
  ['on Linux without an answer about WhatsApp', NONE, null, 'Connect Slack or Missive, and their messages show up here.'],
  ['with a WhatsApp that still waits for the permission', NONE, { state: 'needs_full_disk_access', connected: true }, 'Connect Slack, Missive or WhatsApp, and their messages show up here.'],
  ['with one tool', { slack: 'expired' }, LINUX, 'Connect Slack, and its messages show up here.'],
  ['with none', { github: 'connected' }, LINUX, 'Connect an account, and its messages show up here.'],
])('names the tools that can be connected %s', async (_, tools, whatsapp, sentence) => {
  expect(await empty(tools, whatsapp)).toEqual(['no-account', `${sentence} Nothing is sent without you.`]);
});

it.each<[string, Tools | null, WhatsApp | null, string]>([
  ['Slack is connected', { ...NONE, slack: 'connected' }, LINUX, 'connected'],
  ['the last check of Slack failed', { ...NONE, slack: 'error' }, LINUX, 'connected'],
  ['WhatsApp is connected', NONE, { state: 'ready', connected: true, selection: ALL_CHATS }, 'connected'],
  ['WhatsApp is connected and nothing else is known', null, { state: 'ready', connected: true, selection: ALL_CHATS }, 'connected'],
  ['nothing is known', null, LINUX, 'unknown'],
])('knows whether an account is connected when %s', async (_, tools, whatsapp, state) => {
  expect((await empty(tools, whatsapp))[0]).toBe(state);
});

it('claims nothing about a Mac whose WhatsApp gave no answer', async () => {
  expect((await empty(NONE, null, MAC))[0]).toBe('unknown');
  expect((await empty({ ...NONE, slack: 'connected' }, null, MAC))[0]).toBe('connected');
});
