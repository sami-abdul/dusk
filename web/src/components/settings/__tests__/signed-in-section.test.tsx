import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessState, SignIn } from '@dusk/shared';
import { words } from '../../access/__tests__/browser';
import { byAttr, byType, call, comeBack, findAll, mount, settle, stubWindow, unmountAll, type Mounted } from '../../onboarding/__tests__/harness';
import { PhoneDialog } from '../../onboarding/PhoneReminder';
import { notifyLiveSnapshot } from '@/lib/live-events';
import type { DashboardSnapshot } from '@/lib/types';
import { SignedInSection } from '../SignedInSection';

const NOW = new Date(2026, 11, 24, 9, 30);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const row = (id: string, more: Partial<SignIn> = {}): SignIn =>
  ({ id, device: 'iphone', browser: 'safari', signedInAt: at(3, 14, 5), usedAt: at(24, 0, 10), current: false, ...more });

let state: AccessState;
const http = vi.fn<typeof fetch>();
const serves: typeof fetch = async (url, init) => {
  if (init?.method === 'DELETE') {
    state = { ...state, signIns: state.signIns.filter(({ id }) => !String(url).endsWith(`/${id}`)) };
    if (String(url).endsWith('/old-alerts')) state.oldAlerts = 0;
  }
  return Response.json(state);
};
const calls = () => http.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  stubWindow();
  http.mockReset().mockImplementation(serves);
  state = { signIns: [row('mine', { device: 'mac', current: true }), row('phone')], oldAlerts: 0, tailscaleOpens: false };
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = async () => {
  const screen = await mount(() => SignedInSection());
  await settle();
  return screen;
};
const reads = (screen: Mounted) => words(screen.markup());
/** Presses the button with this name in the row of a sign-in. */
const press = async (screen: Mounted, id: string, label: string) => {
  const [item] = findAll(screen.view(), (el) => el.type === 'li' && el.key === id);
  const [button] = findAll(item, (el) => el.props.onClick !== undefined && String(el.props['aria-label'] ?? el.props.children).startsWith(label));
  await call(button.props.onClick);
  await settle();
};

describe('Phones and browsers in Settings', () => {
  it('lists each with its name, when it signed in and the day it was last used, and marks this one', async () => {
    state.signIns.push(row('tablet', { device: 'ipad', browser: 'home', usedAt: at(23, 23, 50) }), row('old', { device: 'other', browser: 'other', usedAt: at(12, 8) }));
    const text = reads(await open());
    expect(text).toContain('Mac, Safari This one Signed in 03 Dec, 14:05. Last used today.');
    expect(text).toContain('iPhone, Safari Signed in 03 Dec, 14:05. Last used today.');
    expect(text).toContain('iPad, Home Screen Signed in 03 Dec, 14:05. Last used yesterday.');
    expect(text).toContain('A browser Signed in 03 Dec, 14:05. Last used on 12 Dec.');
    expect(text.match(/This one/g)).toHaveLength(1);
  });

  it('says how long a sign-in lasts, also for somebody who leaves the Tailscale list', async () => {
    const text = reads(await open());
    expect(text).toContain('stays signed in until you sign it out here, or until nobody has used it for 90 days');
    expect(text).not.toContain('Tailscale');
    state.tailscaleOpens = true;
    const open2 = reads(await open());
    expect(open2).toContain('Devices of your own Tailscale account open Dusk without a code, and those are not listed here.');
    expect(open2).toContain('stays signed in until you sign them out here, also after you take their Tailscale login off your list');
  });

  it('says when nobody signed in', async () => {
    state.signIns = [];
    expect(reads(await open())).toContain('No phone or browser has signed in yet.');
  });

  it('signs a phone out after asking once', async () => {
    const screen = await open();
    await press(screen, 'phone', 'Sign out');
    expect(reads(screen)).toContain('It gets no more alerts.');
    expect(reads(screen)).not.toContain('Tailscale');
    await press(screen, 'phone', 'Keep it');
    expect(calls()).toEqual(['GET /api/access']);
    await press(screen, 'phone', 'Sign out');
    await press(screen, 'phone', 'Sign it out');
    expect(calls()).toEqual(['GET /api/access', 'DELETE /api/access/sign-ins/phone']);
    expect(reads(screen)).not.toContain('iPhone');
    expect(reads(screen)).toContain('Mac, Safari');
  });

  it('says where a lost phone still gets in, where Tailscale lets it in', async () => {
    state.tailscaleOpens = true;
    const screen = await open();
    await press(screen, 'phone', 'Sign out');
    expect(reads(screen)).toContain('asks for a code. If it is lost, remove it in Tailscale too.');
  });

  it('asks the server what it means here after this browser signed itself out', async () => {
    const screen = await open();
    await press(screen, 'mine', 'Sign out');
    expect(reads(screen)).toContain('You sign out the browser you are using now.');
    await press(screen, 'mine', 'Sign it out');
    expect(calls()).toEqual(['GET /api/access', 'DELETE /api/access/sign-ins/mine', 'GET /api/access']);
  });

  it('says what is wrong when the list does not come, and asks again on a press', async () => {
    http.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    const screen = await open();
    expect(reads(screen)).toContain('Dusk does not answer. Try again in a moment.');
    http.mockImplementation(serves);
    const [again] = findAll(screen.view(), (el) => el.props.children === 'Try again');
    await call(again.props.onClick);
    await settle();
    expect(screen.markup()).not.toContain('role="alert"');
    expect(reads(screen)).toContain('iPhone, Safari');
  });

  it('asks for the list again by itself once Dusk is back', async () => {
    http.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    const screen = await open();
    http.mockImplementation(serves);
    await comeBack();
    expect(screen.markup()).not.toContain('role="alert"');
    expect(reads(screen)).toContain('iPhone, Safari');
  });

  it('keeps asking about a phone that was not signed out, and says why, also when the list came again meanwhile', async () => {
    const screen = await open();
    await press(screen, 'phone', 'Sign out');
    let fail = () => {};
    http.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new TypeError('Failed to fetch')); }));
    await press(screen, 'phone', 'Sign it out');
    // Somebody who looks at another tab in between comes back to a list that is asked for again.
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    await act(async () => fail());
    await settle();
    expect(calls()).toEqual(['GET /api/access', 'DELETE /api/access/sign-ins/phone', 'GET /api/access']);
    expect(reads(screen)).toContain('iPhone, Safari It gets no more alerts.');
    expect(reads(screen)).toContain('Dusk does not answer. Try again in a moment.');
    await press(screen, 'phone', 'Sign it out');
    expect(reads(screen)).not.toContain('iPhone');
    expect(screen.markup()).not.toContain('role="alert"');
  });

  it('shows a phone as soon as it signed in, and nothing older after it', async () => {
    const screen = await open();
    let late = (_: Response) => {};
    http.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    const tell = (id: string) => act(async () => notifyLiveSnapshot({ recentAudit: [{ id, targetType: 'sign_in' }] } as unknown as DashboardSnapshot));
    await tell('one');
    const before = structuredClone(state);
    state.signIns.push(row('new', { device: 'android', browser: 'chrome' }));
    await tell('two');
    await settle();
    expect(reads(screen)).toContain('Android, Chrome');
    await act(async () => late(Response.json(before)));
    await settle();
    expect(reads(screen)).toContain('Android, Chrome');
  });

  it('ends the alerts of browsers from before the update after asking once', async () => {
    expect(reads(await open())).not.toContain('before the update');
    state.oldAlerts = 2;
    const screen = await open();
    expect(reads(screen)).toContain('Alerts from before the update 2 browsers that signed in before the update still get alerts.');
    await press(screen, 'old-alerts', 'End these alerts');
    expect(reads(screen)).toContain('They get no more alerts until they sign in again.');
    http.mockImplementationOnce(async () => { throw new TypeError('Failed to fetch'); });
    await press(screen, 'old-alerts', 'End them');
    expect(reads(screen)).toContain('Dusk does not answer. Try again in a moment.');
    await press(screen, 'old-alerts', 'End them');
    expect(calls().at(-1)).toBe('DELETE /api/access/old-alerts');
    expect(reads(screen)).not.toContain('before the update');
    expect(reads(screen)).toContain('iPhone, Safari');
  });

  it('drops that row by itself once the last of them signed in again', async () => {
    state.oldAlerts = 1;
    const screen = await open();
    expect(reads(screen)).toContain('A browser that signed in before the update still gets alerts. Once it signs in again, this list shows it by name.');
    state.oldAlerts = 0;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reads(screen)).not.toContain('before the update');
    const asked = calls().length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(calls()).toHaveLength(asked);
  });

  it('opens the code for another phone', async () => {
    const screen = await open();
    await call(byAttr(screen.view(), 'data-add-phone', true).onClick);
    await call(byType(screen.view(), PhoneDialog).onClose);
    expect(findAll(screen.view(), (el) => el.type === PhoneDialog)).toEqual([]);
  });
});
