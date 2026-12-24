import type { ConnectorSetupService, SignInStartResponse, SignInState, SignInStatus } from '@dusk/shared';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { NoAnswerError } from '@/lib/reach';
import {
  byAttr, byType, call, click, comeBack, findAll, hasAttr, mount, settle, stubWindow, type, unmountAll,
} from '../../onboarding/__tests__/harness';
import { BrowserSignIn } from '../BrowserSignIn';
import { ConnectPanel, type ConnectValues } from '../ConnectPanel';
import type { BrowserSignInApi } from '../useBrowserSignIn';

const LINEAR = { id: 'linear', name: 'Linear' };
const JIRA = { id: 'jira', name: 'Jira' };
const HOUR = 60 * 60_000;

const says = (state: SignInState, patch: Partial<SignInStatus> = {}): SignInStatus => ({ state, back: 'here', account: null, message: null, ...patch });
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** A page that can be hidden and shown again, as when the person is in the other tab. */
function stubPage() {
  const listeners = new Set<() => void>();
  const page = {
    hidden: false, body: null, activeElement: null,
    addEventListener: (name: string, run: () => void) => name === 'visibilitychange' && listeners.add(run),
    removeEventListener: (_: string, run: () => void) => listeners.delete(run),
  };
  vi.stubGlobal('document', page);
  return {
    leave: () => void (page.hidden = true),
    comeBack: async () => {
      page.hidden = false;
      await act(async () => listeners.forEach((run) => run()));
      await settle();
    },
  };
}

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

async function open(service = LINEAR, first: Partial<SignInStatus> = {}, patch: Partial<BrowserSignInApi> = {}) {
  /** What Dusk answers now. */
  const now = { status: says('ready', first) };
  let made = 0;
  const api = {
    start: vi.fn(async (): Promise<SignInStartResponse> => {
      made += 1;
      return { attempt: `attempt-${made}`, openPath: `/api/connectors/${service.id}/sign-in/open?ticket=${made}`, endsAt: new Date(Date.now() + HOUR).toISOString(), status: now.status };
    }),
    status: vi.fn(async (_id: string, _attempt: string) => now.status),
    paste: vi.fn(async (_id: string, _attempt: string, _address: string) => now.status),
  };
  Object.assign(api, patch);
  const onSignedIn = vi.fn();
  const screen = await mount(() => BrowserSignIn({ service, onSignedIn, api }));
  await settle();
  const link = () => byAttr(screen.view(), 'data-onb-method', 'sign_in');
  return {
    api, now, onSignedIn, screen, link,
    text: () => screen.markup().replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim(),
    /** Presses the link. True when the browser follows it. */
    press: async () => {
      let followed = true;
      await act(async () => (link().onClick as (event: unknown) => void)({ preventDefault: () => (followed = false) }));
      return followed;
    },
    /** Pastes an address and presses Finish. */
    finish: async (address: string) => {
      await type(byAttr(screen.view(), 'data-onb-sign-in-address'), address);
      await call(findAll(screen.view(), (el) => el.type === 'form')[0].props.onSubmit, { preventDefault() {} });
      await settle();
    },
  };
}

describe('signing in on the computer Dusk runs on', () => {
  it('goes to the company with a plain link, and ends connected by itself', async () => {
    const panel = await open();
    expect(panel.link()).toMatchObject({ href: '/api/connectors/linear/sign-in/open?ticket=1', target: '_blank', rel: 'noreferrer', 'data-variant': 'ink' });
    expect(panel.text()).toBe('Sign in with Linear Dusk only reads your issues.');
    // Until the press, Dusk is asked for the link and nothing else.
    await later(30_000);
    expect([panel.api.start.mock.calls.length, panel.api.status.mock.calls.length]).toEqual([1, 0]);

    expect(await panel.press()).toBe(true);
    expect(panel.text()).toBe('Open Linear again Finish on the page that opened. This row changes by itself. The page did not come back?');
    panel.now.status = says('waiting');
    await later(2_000);
    expect(panel.api.status).toHaveBeenLastCalledWith('linear', 'attempt-1');
    expect(panel.text()).toContain('This row changes by itself.');
    panel.now.status = says('finishing');
    await later(2_000);
    expect(panel.text()).toBe('Signing in… Dusk is reading your Linear items.');
    expect(await panel.press()).toBe(false);
    expect(panel.onSignedIn).not.toHaveBeenCalled();
    panel.now.status = says('connected', { account: 'Dana Reyes, Northwind' });
    await later(2_000);
    expect(panel.onSignedIn).toHaveBeenCalledTimes(1);
    // Told again while the row has not changed, as when that answer got lost.
    await later(4_000);
    expect(panel.onSignedIn).toHaveBeenCalledTimes(2);
    const asked = panel.api.status.mock.calls.length;
    await later(10_000);
    expect(panel.api.status).toHaveBeenCalledTimes(asked);
  });

  it('asks nothing while the page is hidden, and at once when the person comes back', async () => {
    const page = stubPage();
    const panel = await open();
    await panel.press();
    page.leave();
    panel.now.status = says('connected', { account: 'Dana Reyes' });
    await later(60_000);
    expect(panel.api.status).not.toHaveBeenCalled();
    await page.comeBack();
    expect(panel.onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong at the company, and the same button starts again', async () => {
    const panel = await open();
    await panel.press();
    panel.now.status = says('failed', { message: "You said no on Linear's page, so nothing was connected." });
    await later(2_000);
    expect(panel.text()).toBe("Sign in with Linear Dusk only reads your issues. You said no on Linear's page, so nothing was connected.");
    expect(hasAttr(panel.screen.view(), 'role', 'alert')).toBe(true);
    // An answer from before the press comes in after it: the old trouble does not show again.
    let answer!: (status: SignInStatus) => void;
    panel.api.status.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await later(2_000);
    await panel.press();
    await act(async () => answer(says('failed', { message: 'Old trouble.' })));
    expect(panel.text()).not.toMatch(/said no|Old trouble/);
    expect(panel.text()).toContain('Finish on the page that opened.');
    // Trying again from the company's tab moves this panel too.
    panel.now.status = says('failed', { message: 'Linear did not answer. Try again in a moment.' });
    await later(2_000);
    panel.now.status = says('waiting');
    await later(2_000);
    expect(panel.text()).toContain('Finish on the page that opened.');
  });

  it('takes the address of the last page when it did not come back', async () => {
    const panel = await open();
    await panel.press();
    expect(hasAttr(panel.screen.view(), 'data-onb-sign-in-address')).toBe(false);
    await click(byAttr(panel.screen.view(), 'data-onb-no-return'));
    expect(byAttr(panel.screen.view(), 'data-onb-sign-in-address').autoFocus).toBe(true);
    expect(panel.text()).toContain('That address is for Dusk alone. Give it to nobody else.');
    panel.now.status = says('connected', { account: 'Dana Reyes' });
    await panel.finish('https://studio.example.ts.net/api/connectors/linear/sign-in/return?code=c&state=s');
    expect(panel.api.paste).toHaveBeenCalledWith('linear', 'attempt-1', 'https://studio.example.ts.net/api/connectors/linear/sign-in/return?code=c&state=s');
    expect(panel.onSignedIn).toHaveBeenCalledTimes(1);
  });
});

describe('signing in from another device', () => {
  it('says the three steps before the press, and takes the address after it', async () => {
    const panel = await open(JIRA, { back: 'paste' });
    const steps = "On this device it takes three steps: Sign in on Atlassian's page and agree. The page after that does not open here. That is expected. Copy its address and paste it here.";
    expect(panel.text()).toBe(`${steps} Sign in with Jira Pick your Jira site on the page that opens. Dusk only reads your issues. On the computer Dusk runs on, one press is enough.`);
    await panel.press();
    expect(panel.text()).toBe(`${steps} Open Atlassian again Address of the page that did not open Finish That address is for Dusk alone. Give it to nobody else.`);
    // Never `disabled`: a button that turns off while it works drops the keyboard.
    expect(byAttr(panel.screen.view(), 'data-onb-finish-sign-in')).toMatchObject({ 'aria-disabled': true });
    expect(byAttr(panel.screen.view(), 'data-onb-finish-sign-in').disabled).toBeUndefined();
    await panel.finish('');
    expect(panel.api.paste).not.toHaveBeenCalled();
    expect(byAttr(panel.screen.view(), 'data-onb-sign-in-address').autoFocus).toBe(false);

    panel.api.paste.mockRejectedValueOnce(new ApiError('That is not the last page.', 400));
    await panel.finish('https://home.atlassian.com/');
    expect(panel.text()).toContain('That is not the last page.');
    // What was typed stays, to be put right.
    expect(byAttr(panel.screen.view(), 'data-onb-sign-in-address').value).toBe('https://home.atlassian.com/');
    panel.now.status = says('connected', { back: 'paste', account: 'Dana Reyes' });
    await panel.finish('127.0.0.1:8470/api/connectors/jira/sign-in/return?code=c&state=s');
    expect(panel.text()).not.toContain('That is not the last page.');
    expect(panel.onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('goes on where it was when the page was loaded again meanwhile', async () => {
    const panel = await open(JIRA, { state: 'waiting', back: 'paste' });
    expect(hasAttr(panel.screen.view(), 'data-onb-sign-in-address')).toBe(true);
    expect(panel.text()).toContain('Open Atlassian again');
    await later(2_000);
    expect(panel.api.status).toHaveBeenCalledTimes(1);
  });

  it('shows the steps when the company turns out not to send this browser back', async () => {
    const panel = await open();
    await panel.press();
    expect(panel.text()).not.toContain('three steps');
    panel.now.status = says('waiting', { back: 'paste' });
    await later(2_000);
    expect(panel.text()).toContain("Sign in on Linear's page and agree.");
    expect(hasAttr(panel.screen.view(), 'data-onb-sign-in-address')).toBe(true);
  });
});

describe('when Dusk itself has trouble', () => {
  it('says why there is no link, and asks again on Try again', async () => {
    const start = vi.fn<BrowserSignInApi['start']>().mockRejectedValueOnce(new NoAnswerError(null));
    const panel = await open(LINEAR, {}, { start });
    expect(panel.text()).toBe('Dusk is not running. Try again');
    start.mockResolvedValue({ attempt: 'a', openPath: '/open', endsAt: new Date(Date.now() + HOUR).toISOString(), status: says('ready') });
    await click(findAll(panel.screen.view(), (el) => el.type === 'button')[0].props);
    await settle();
    expect(panel.link().href).toBe('/open');
    expect(panel.text()).not.toContain('not running');
  });

  it('asks for a new link by itself when Dusk is back, as after a restart', async () => {
    const panel = await open();
    panel.api.start.mockRejectedValueOnce(new NoAnswerError(null));
    await comeBack();
    expect(panel.text()).toBe('Dusk is not running. Try again');
    await comeBack();
    expect(panel.link().href).toContain('ticket=2');
    expect(panel.text()).not.toContain('not running');
    // The reason to press again stays.
    await panel.press();
    panel.api.status.mockRejectedValueOnce(new ApiError('This sign-in is no longer open. Press the button again.', 404));
    await later(2_000);
    await comeBack();
    expect(panel.link().href).toContain('ticket=4');
    expect(panel.text()).toContain('This sign-in is no longer open. Press the button again.');
  });

  it('gets a new link before the old one ends, and says so when a sign-in is gone', async () => {
    const panel = await open();
    await later(HOUR - 60_000);
    expect(panel.link().href).toContain('ticket=2');
    await panel.press();
    panel.api.status.mockRejectedValueOnce(new ApiError('This sign-in is no longer open. Press the button again.', 404));
    await later(2_000);
    expect(panel.link()).toMatchObject({ href: expect.stringContaining('ticket=3'), 'data-variant': 'ink' });
    expect(panel.text()).toContain('This sign-in is no longer open. Press the button again.');
  });

  it('says that Dusk does not answer after a few missed answers, and takes it back', async () => {
    const panel = await open();
    await panel.press();
    panel.api.status.mockRejectedValue(new NoAnswerError(null));
    await later(4_000);
    expect(panel.text()).not.toContain('does not answer');
    await later(2_000);
    expect(panel.text()).toContain('Dusk does not answer right now. This page tries again by itself.');
    panel.api.status.mockResolvedValue(says('waiting'));
    await later(2_000);
    expect(panel.text()).not.toContain('does not answer');
  });
});

describe('the panel under a row', () => {
  const service = (patch: Partial<ConnectorSetupService>): ConnectorSetupService => ({
    id: 'linear', name: 'Linear', blurb: '', sendPolicy: 'read_only', status: 'disconnected', authMode: null, accountLabel: null, methods: ['sign_in', 'api_key'],
    apiKey: { fields: [{ id: 'apiKey', label: 'Personal API key', secret: true, placeholder: 'lin_api_…' }], helpUrl: 'https://linear.app/settings', helpText: 'Make a key.' },
    ghLogin: null, usedBy: [], intake: null, ...patch,
  });
  const show = (patch: Partial<ConnectorSetupService> = {}, values: ConnectValues = {}) => {
    const calls = { onValues: vi.fn(), onConnect: vi.fn(), onSignIn: vi.fn(), onSignedIn: vi.fn() };
    return mount(() => ConnectPanel({ id: 'panel', service: service(patch), values, busy: false, error: null, ...calls })).then((screen) => ({ ...screen, ...calls }));
  };
  /** The ways in, from the top. */
  const order = (html: string) => [...html.matchAll(/data-onb-(?:method="(\w+)"|(use-key))/g)].map((m) => m[1] ?? m[2]);

  it('offers the sign-in first and the key behind one press', async () => {
    const panel = await show();
    expect(order(panel.markup())).toEqual(['sign_in', 'use-key']);
    expect(panel.markup()).not.toContain('Personal API key');
    await click(byAttr(panel.view(), 'data-onb-use-key'));
    expect(order(panel.markup())).toEqual(['sign_in', 'api_key']);
    expect(byAttr(panel.view(), 'data-onb-key-field', 'apiKey').autoFocus).toBe(true);
    await call(byType(panel.view(), BrowserSignIn).onSignedIn);
    expect(panel.onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('keeps a key that was typed before in view, and shows the form at once where there is no sign-in', async () => {
    const typed = await show({}, { apiKey: 'lin_api_half' });
    expect(order(typed.markup())).toEqual(['sign_in', 'api_key']);
    const onlyKey = await show({ id: 'slack', name: 'Slack', methods: ['api_key'] });
    expect(order(onlyKey.markup())).toEqual(['api_key']);
    expect(byAttr(onlyKey.view(), 'data-onb-key-field', 'apiKey').autoFocus).toBe(false);
  });

  it('says why only a key will do here, above the form for it', async () => {
    const reason = 'Your settings file picks Linear issues by initiative, which Dusk can read only with a key.';
    const panel = await show({ methods: ['api_key'], noSignIn: reason });
    expect(order(panel.markup())).toEqual(['api_key']);
    expect(panel.markup().indexOf(reason)).toBeGreaterThan(-1);
    expect(panel.markup().indexOf(reason)).toBeLessThan(panel.markup().indexOf('Personal API key'));
  });

  it('keeps the key form when a key that was typed before is taken out to type another', async () => {
    const panel = await mount(() => {
      const [values, onValues] = useState<ConnectValues>({ apiKey: 'lin_api_half' });
      return ConnectPanel({ id: 'panel', service: service({}), values, onValues, busy: false, error: null, onConnect: vi.fn(), onSignIn: vi.fn(), onSignedIn: vi.fn() });
    });
    await type(byAttr(panel.view(), 'data-onb-key-field', 'apiKey'), '');
    expect(byAttr(panel.view(), 'data-onb-key-field', 'apiKey').value).toBe('');
  });

  it('has one main button, whichever sign-in this install has', async () => {
    const own = await show({ methods: ['settings_file', 'api_key', 'oauth'] });
    expect(order(own.markup())).toEqual(['oauth', 'settings_file', 'use-key']);
    expect(byAttr(own.view(), 'data-onb-method', 'oauth')['data-variant']).toBe('ink');
    expect(byAttr(own.view(), 'data-onb-method', 'settings_file')['data-variant']).toBeUndefined();
    await click(byAttr(own.view(), 'data-onb-method', 'oauth'));
    expect(own.onSignIn).toHaveBeenCalledTimes(1);
  });
});
