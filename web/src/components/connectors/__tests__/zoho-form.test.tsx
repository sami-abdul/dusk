import type { ConnectorSetupResponse, ConnectorSetupService } from '@dusk/shared';
import { ZOHO_RIGHTS, zohoConsole } from '@dusk/shared';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { byAttr, call, findAll, hasAttr, mount, settle, stubWindow, type, click, unmountAll } from '../../onboarding/__tests__/harness';
import { ApiError } from '@/lib/api';
import type { ConnectValues } from '../ConnectPanel';
import { toolWords } from '../tool-words';
import { useTools, type Tools, type ToolsApi } from '../useTools';
import { ZohoForm } from '../ZohoForm';

const zoho = (patch: Partial<ConnectorSetupService> = {}): ConnectorSetupService => ({
  id: 'zoho-mail', name: 'Zoho Mail', blurb: 'Email that waits on your reply', sendPolicy: 'confirm_before_send', status: 'disconnected', authMode: null,
  accountLabel: null, methods: ['api_key'], ghLogin: null, usedBy: [], intake: null,
  apiKey: {
    fields: (['region', 'clientId', 'clientSecret', 'code'] as const).map((id) => ({ id, label: id, secret: false, placeholder: '' })),
    helpUrl: zohoConsole('zoho.eu'), helpText: '',
  },
  ...patch,
});
const FULL = { clientId: '1000.MADEUP', clientSecret: 'made-up', code: '1000.code' };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ location: { search: '', href: 'http://localhost/', origin: 'http://localhost', hostname: 'localhost' } });
});
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

async function form(service = zoho(), values: ConnectValues = {}, error: string | null = null) {
  let now = values;
  const onConnect = vi.fn();
  const screen = await mount(() => ZohoForm({ service, values: now, onValues: (next) => (now = next), busy: false, error, onConnect }));
  return {
    screen, onConnect, values: () => now,
    submit: () => act(async () => (byAttr(screen.view(), 'data-zoho-form').onSubmit as (event: unknown) => void)({ preventDefault() {} })),
    isOn: () => byAttr(screen.view(), 'data-onb-submit-key').disabled === false,
  };
}

describe('the form that connects a Zoho mailbox', () => {
  it('asks for the region first, and links to the console of the one that is picked', async () => {
    const empty = await form();
    expect(byAttr(empty.screen.view(), 'data-onb-key-field', 'region').value).toBe('zoho.com');
    expect(empty.isOn()).toBe(false);
    await type(byAttr(empty.screen.view(), 'data-onb-key-field', 'region'), 'zoho.in');
    expect(empty.values()).toEqual({ region: 'zoho.in' });
    expect((await form(zoho(), { region: 'zoho.in' })).screen.markup()).toContain('href="https://api-console.zoho.in/"');
  });

  it('shows the rights to copy, and hides what is secret', async () => {
    const markup = (await form()).screen.markup();
    expect(markup).toContain(`>${ZOHO_RIGHTS.join(',')}</textarea>`);
    expect(markup).toContain('10 minutes');
    for (const id of ['clientSecret', 'code']) expect(markup).toMatch(new RegExp(`type="password"[^>]*name="${id}"`));
  });

  it('says why the last try failed beside the field for the next code', async () => {
    const markup = (await form(zoho(), FULL, 'This code ran out.')).screen.markup();
    expect(markup).toMatch(/role="alert"[^>]*>This code ran out\.<\/p><label[^>]*><span>Code</);
  });

  it('sends everything at once, when all of it is there', async () => {
    const lacking = await form(zoho(), { ...FULL, clientSecret: ' ' });
    await lacking.submit();
    expect([lacking.isOn(), lacking.onConnect.mock.calls.length]).toEqual([false, 0]);
    const full = await form(zoho(), FULL);
    await full.submit();
    expect(full.onConnect).toHaveBeenCalledWith({ region: 'zoho.com', ...FULL });
  });

  it('asks only for a code when the sign-in ended, with the console of its region, and can take another client', async () => {
    const service = zoho({ status: 'expired', authMode: 'remote_oauth', needsOnlyCode: true });
    expect(toolWords(service, 'this Mac')).toMatchObject({ line: 'Your Zoho Mail sign-in ran out', note: 'It needs only a new code.', main: { text: 'Connect again', press: { kind: 'open' } } });
    const again = await form(service, { code: '1000.next' });
    expect(findAll(again.screen.view(), (el) => el.type === 'select')).toEqual([]);
    expect(hasAttr(again.screen.view(), 'data-onb-key-field', 'clientId')).toBe(false);
    expect(again.screen.markup()).toContain('href="https://api-console.zoho.eu/"');
    await again.submit();
    expect(again.onConnect).toHaveBeenCalledWith({ code: '1000.next' });
    await click(byAttr(again.screen.view(), 'data-zoho-another'));
    expect(byAttr(again.screen.view(), 'data-onb-key-field', 'region').value).toBe('zoho.eu');
    expect(again.isOn()).toBe(false);
  });

  it('needs a sign-in, not a key, where an agent app uses it', () => {
    expect(toolWords(zoho({ usedBy: ['Codex'] }), 'this Mac').note).toMatch(/needs a sign-in of its own/);
  });

  it.each([
    [new ApiError('This code ran out.', 409, true), ''],
    [new ApiError('Paste the client ID.', 400, true), '1000.code'],
  ])('keeps the client after a try that failed, and drops a code that was used: %s', async (error, code) => {
    const setup: ConnectorSetupResponse = { services: [zoho()], scanAllowed: true, scanDue: false, computer: { name: 'Studio', mac: true }, lastCheck: null };
    const api = { getSetup: async () => setup, connect: async () => { throw error; } } as unknown as ToolsApi;
    let tools!: Tools;
    await mount(() => void (tools = useTools({ api })) as never);
    await settle();
    await call(tools.type, 'zoho-mail', FULL);
    await call(tools.connect, zoho(), { method: 'api_key', values: FULL });
    expect(tools.row('zoho-mail')).toMatchObject({ error: error.message, values: { ...FULL, code } });
  });
});
