import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, KEEP_NOTHING_HEADER, T3_WINDOW, type SignInRequest } from '@dusk/shared';
import { byAttr, byType, call, click, hasAttr, mount, stubWindow, type, unmountAll, type Mounted } from '@/components/onboarding/__tests__/harness';
import { accessApi } from '@/lib/access-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { HomeScreenSteps } from '../HomeScreenSteps';
import { LinkPage } from '../LinkPage';
import { CodeForm } from '../SignInCard';
import { SignInPage } from '../SignInPage';
import { onDevice, words } from './browser';

const { dropLinkCode } = vi.hoisted(() => ({ dropLinkCode: vi.fn() }));
vi.mock('@/lib/sign-in-link', () => ({ dropLinkCode }));

const http = vi.fn<typeof fetch>();
const ok = async () => Response.json({ ok: true });
const no = (error: string, status = 401) => async () => Response.json({ error }, { status, headers: { [KEEP_NOTHING_HEADER]: '1' } });
const gone = async () => { throw new TypeError('Failed to fetch'); };
/** What the page asked the server for a sign-in with, one entry for each try. */
const tries = () => http.mock.calls.filter(([url]) => url === '/api/auth/session').map(([, init]) => JSON.parse(String(init?.body)) as SignInRequest);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', http);
  stubWindow({ location: { protocol: 'https:', hash: '', href: 'https://studio.example.ts.net/' } });
  onDevice('iphone');
  http.mockImplementation(ok);
});
afterEach(async () => {
  await unmountAll();
  http.mockReset();
  dropLinkCode.mockReset();
  vi.unstubAllGlobals();
});

describe('In the window of T3\'s desktop app', () => {
  const inT3 = (hostname = '127.0.0.1') => stubWindow({ parent: {}, location: { protocol: 'http:', hostname, hash: '', href: `http://${hostname}:8471/`, ancestorOrigins: [T3_WINDOW] } });

  it('the sign-in says that it is there', async () => {
    inT3();
    await accessApi.signIn({ typed: 'a-made-up-access-token', device: 'mac', browser: 'chrome' });
    expect(tries()).toEqual([{ typed: 'a-made-up-access-token', device: 'mac', browser: 't3' }]);
  });

  it('a sign-in that the window does not keep says how to go on, and another failure does not hold it up', async () => {
    inT3();
    http.mockImplementation(async (url) => (url === '/api/access' ? no('Not signed in')() : ok()));
    await expect(accessApi.signIn({ typed: 'a-made-up-access-token' })).rejects.toThrow(`T3's window did not keep the sign-in. Open ${BRAND.name} in your browser.`);
    http.mockImplementation(async (url) => (url === '/api/access' ? no('Busy', 500)() : ok()));
    await accessApi.signIn({ typed: 'a-made-up-access-token' });
  });

  it('uses no code up at an address that a frame keeps no sign-in for', async () => {
    inT3('192.168.0.20');
    await expect(accessApi.signIn({ typed: 'ABCD-EFGH' })).rejects.toThrow("T3's window did not keep the sign-in.");
    expect(http).not.toHaveBeenCalled();
  });

  it('nothing changes elsewhere', async () => {
    await accessApi.signIn({ typed: 'a-made-up-access-token', device: 'mac', browser: 'chrome' });
    expect(tries()).toEqual([{ typed: 'a-made-up-access-token', device: 'mac', browser: 'chrome' }]);
    expect(http).toHaveBeenCalledOnce();
  });
});

describe('The page for somebody who is not let in', () => {
  const page = (lock: { asksForToken: boolean; login: string | null }, waits = false) =>
    renderToStaticMarkup(<FluidProvider><SignInPage lock={lock} waits={waits} dark={false} onSignedIn={() => {}} onRetry={() => {}} /></FluidProvider>);

  it('asks for a code or the access token, and says where to find each', () => {
    const html = words(page({ asksForToken: true, login: null }));
    expect(html).toContain(`Sign in to ${BRAND.name}`);
    expect(html).toContain('This iPhone is not signed in.');
    expect(html).toContain('Code or access token');
    expect(html).toContain('press Add a phone');
    expect(html).toContain('COMMAND_INBOX_API_TOKEN');
    expect(html).not.toMatch(/reconnect|unlock|session|host/i);
  });

  it('asks for a code alone where no access token is set', () => {
    const html = words(page({ asksForToken: false, login: null }));
    expect(html).toContain(`This ${BRAND.name} is private`);
    expect(html).toContain('sign this iPhone in');
    expect(html).toContain('press Add a phone');
    expect(html).not.toMatch(/access token|tailscaleUsers/);
  });

  it('names the visitor their own login and the line that would let it in', () => {
    const html = page({ asksForToken: false, login: 'sam@example.com' });
    expect(words(html)).toContain('Let sam@example.com in without a code');
    expect(html).toContain('&quot;tailscaleUsers&quot;: [&quot;sam@example.com&quot;]');
    expect(html).toContain('Try again');
  });

  it('says how to start it again instead of asking for a restart', () => {
    const html = page({ asksForToken: false, login: 'sam@example.com' });
    expect(html).toContain('>sh scripts/start.sh</code>');
    expect(html).toContain('>sh scripts/keep-running.sh start</code>');
    for (const lock of [{ asksForToken: false, login: 'sam@example.com' }, { asksForToken: false, login: null }, { asksForToken: true, login: null }]) {
      expect(page(lock)).not.toMatch(/restart/i);
    }
  });

  it('writes a login with quotes and markup in it as text', () => {
    const html = page({ asksForToken: false, login: '"x"]<img src=x onerror=alert(1)>' });
    expect(html).not.toContain('<img');
    expect(html).toContain('[&quot;\\&quot;x\\&quot;]&lt;img src=x onerror=alert(1)&gt;&quot;]');
  });

  it('says that it keeps asking while Tailscale does not answer', () => {
    expect(words(page({ asksForToken: false, login: null }, true))).toContain(`${BRAND.name} keeps asking and opens by itself.`);
    expect(words(page({ asksForToken: false, login: null }))).not.toContain('keeps asking');
  });
});

describe('The field for a code', () => {
  const onSignedIn = vi.fn();
  afterEach(() => onSignedIn.mockReset());
  const form = (token = true) => mount(() => CodeForm({ token, onSignedIn }));
  const field = (screen: Mounted) => byAttr(screen.view(), 'placeholder', 'ABCD-EFGH');
  /** Presses the button. A failed try goes back to the button, which says so itself. */
  const press = (screen: Mounted) => call(() => (byAttr(screen.view(), 'data-sign-in', true).onAction as () => Promise<void>)().catch(() => undefined));

  it('signs in with what was typed, and says which device it is', async () => {
    const screen = await form();
    expect(byAttr(screen.view(), 'data-sign-in', true).disabled).toBe(true);
    await type(field(screen), ' abcd efgh ');
    await press(screen);
    expect(tries()).toEqual([{ typed: 'abcd efgh', tryId: expect.stringMatching(/^[0-9a-f]{32}$/), device: 'iphone', browser: 'safari' }]);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('says what is wrong and keeps the field ready', async () => {
    http.mockImplementation(no('That does not work. Check the code or the access token, then try again.'));
    const screen = await form();
    await type(field(screen), 'WRONG');
    await press(screen);
    expect(screen.markup()).toMatch(/role="alert"[^>]*>That does not work\. Check the code/);
    expect(field(screen).value).toBe('WRONG');
    expect(onSignedIn).not.toHaveBeenCalled();
    await type(field(screen), 'ABCD-EFGH');
    expect(screen.markup()).not.toContain('role="alert"');
  });

  it('asks again as the same try when the answer got lost, and as another one with another code', async () => {
    http.mockImplementation(gone);
    const screen = await form();
    await type(field(screen), 'ABCD-EFGH');
    await press(screen);
    expect(words(screen.markup())).toContain(`${BRAND.name} does not answer. Try again in a moment.`);
    await press(screen);
    await type(field(screen), 'ABCD-EFGJ');
    await press(screen);
    const [first, second, third] = tries().map(({ tryId }) => tryId);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('hides an access token as it is typed, and shows a code', async () => {
    const screen = await form();
    const hidden = () => (field(screen).style as Record<string, string> | undefined)?.WebkitTextSecurity;
    for (const code of ['A', 'abcd-ef', 'ABCD EFGH', 'abcdefgh']) {
      await type(field(screen), code);
      expect(hidden(), code).toBeUndefined();
    }
    for (const token of ['abcdefghi', 'correct horse battery', 'tok_123']) {
      await type(field(screen), token);
      expect(hidden(), token).toBe('disc');
    }
  });
});

describe('The page of a scanned link', () => {
  const LINK = 'q0E_r5-Zk3mJ8yW1vT6xB4nL9pS2dF7hG0cV5aR8uQo';
  const open = () => mount(() => (byType(LinkPage({ code: LINK }), 'main') as { children: never }).children);
  const button = (screen: Mounted, label: string) => {
    const props = byAttr(screen.view(), 'className', 'mt-5 h-11 w-full text-[15px]');
    expect(words(renderToStaticMarkup(<>{props.children}</>)).trim()).toBe(label);
    return props;
  };

  it('asks the server nothing until somebody presses the button', async () => {
    const screen = await open();
    expect(words(screen.markup())).toContain('Sign in on this iPhone');
    expect(http).not.toHaveBeenCalled();
    await click(button(screen, 'Sign in'));
    expect(tries()).toEqual([{ link: LINK, tryId: expect.any(String), device: 'iphone', browser: 'safari' }]);
  });

  it('goes on to the Home Screen on a phone, and then to the app', async () => {
    const screen = await open();
    await click(button(screen, 'Sign in'));
    expect(words(screen.markup())).toContain('This iPhone is signed in');
    expect(byType(screen.view(), HomeScreenSteps)).toBeDefined();
    expect(dropLinkCode).not.toHaveBeenCalled();
    await click(button(screen, `Open ${BRAND.name}`));
    expect(dropLinkCode).toHaveBeenCalledTimes(1);
  });

  it.each([['on a computer', 'mac', {}], ['in the app on the Home Screen', 'iphone', { home: true }]] as const)('goes straight to the app %s', async (_, agent, more) => {
    onDevice(agent, more);
    const screen = await open();
    await click(button(screen, 'Sign in'));
    expect(dropLinkCode).toHaveBeenCalledTimes(1);
  });

  it('keeps the button when the network is gone, and asks again as the same try', async () => {
    http.mockImplementation(gone);
    const screen = await open();
    await click(button(screen, 'Sign in'));
    expect(words(screen.markup())).toContain('does not answer');
    http.mockImplementation(ok);
    await click(button(screen, 'Sign in'));
    expect(tries()[1]).toEqual(tries()[0]);
    expect(words(screen.markup())).toContain('This iPhone is signed in');
  });

  it('takes a new code when this one does not work any more', async () => {
    http.mockImplementation(no('This code was used already or is too old. Show a new one, then try again.'));
    const screen = await open();
    await click(button(screen, 'Sign in'));
    expect(words(screen.markup())).toContain('This code was used already or is too old.');
    expect(hasAttr(screen.view(), 'className', 'mt-5 h-11 w-full text-[15px]')).toBe(false);
    // From the next try on, the field says itself what is wrong.
    await call(byType(screen.view(), CodeForm).onTry);
    expect(words(screen.markup())).not.toContain('This code was used already');
    expect(byType(screen.view(), CodeForm)).toBeDefined();
    await call(byType(screen.view(), CodeForm).onSignedIn);
    expect(words(screen.markup())).toContain('This iPhone is signed in');
  });
});

