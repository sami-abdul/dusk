import type { ConnectorConnectionStatus, ConnectorSetupResponse } from '@dusk/shared';
import type { WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { afterEach, expect, it, vi } from 'vitest';
import { Nobody } from '@/components/comms/states';
import { connectorsApi } from '@/lib/connectors-api';
import { whatsappApi } from '@/lib/whatsapp-api';
import { find, installBrowser, mount } from './harness';

/** What Comms says while nobody wrote yet: which tools bring messages, and whether one is connected. */

type Tools = Record<string, ConnectorConnectionStatus>;
type WhatsApp = Pick<WhatsAppStatusResponse, 'state'> & { connected?: boolean };
const NAMES: Record<string, string> = { github: 'GitHub', slack: 'Slack', missive: 'Missive', 'outlook-zoho': 'Outlook' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function empty(tools: Tools | null, whatsapp: WhatsApp | null) {
  installBrowser();
  const services = Object.entries(tools ?? {}).map(([id, status]) => ({ id, name: NAMES[id], status, methods: ['api_key'], usedBy: [] }));
  const setup = vi.spyOn(connectorsApi, 'getSetup');
  const mac = vi.spyOn(whatsappApi, 'status');
  if (tools) setup.mockResolvedValue({ services } as unknown as ConnectorSetupResponse);
  else setup.mockRejectedValue(new Error('HTTP 500'));
  if (whatsapp) mac.mockResolvedValue({ connected: false, ...whatsapp } as WhatsAppStatusResponse);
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

it.each<[string, Tools, WhatsApp | null, string]>([
  ['on Linux', NONE, LINUX, 'Connect Slack or Missive, and their messages show up here.'],
  ['on a Mac', NONE, { state: 'not_connected' }, 'Connect Slack, Missive or WhatsApp, and their messages show up here.'],
  ['with a Microsoft app', { ...NONE, 'outlook-zoho': 'disconnected' }, LINUX, 'Connect Slack, Missive or Outlook, and their messages show up here.'],
  ['when nothing is known of WhatsApp', NONE, null, 'Connect Slack or Missive, and their messages show up here.'],
  ['with one tool', { slack: 'expired' }, LINUX, 'Connect Slack, and its messages show up here.'],
  ['with none', { github: 'connected' }, LINUX, 'Connect an account, and its messages show up here.'],
])('names the tools that can be connected %s', async (_, tools, whatsapp, sentence) => {
  expect(await empty(tools, whatsapp)).toEqual(['no-account', `${sentence} Nothing is sent without you.`]);
});

it.each<[string, Tools | null, WhatsApp | null, string]>([
  ['Slack is connected', { ...NONE, slack: 'connected' }, LINUX, 'connected'],
  ['the last check of Slack failed', { ...NONE, slack: 'error' }, LINUX, 'connected'],
  ['WhatsApp is connected', NONE, { state: 'ready', connected: true }, 'connected'],
  ['WhatsApp is connected and nothing else is known', null, { state: 'ready', connected: true }, 'connected'],
  ['nothing is known', null, LINUX, 'unknown'],
])('knows whether an account is connected when %s', async (_, tools, whatsapp, state) => {
  expect((await empty(tools, whatsapp))[0]).toBe(state);
});
