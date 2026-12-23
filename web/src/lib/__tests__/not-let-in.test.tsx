import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared';
import { NotLetIn } from '@/components/NotLetIn';
import { useLock, type Lock } from '@/hooks/useLock';
import { useRenewedAlerts } from '@/hooks/usePushNotifications';

const page = (login: string | null) => renderToStaticMarkup(<NotLetIn login={login} onRetry={() => {}} />);

describe('The page for somebody who is not let in', () => {
  it('names the visitor their own login and the line that would let it in', () => {
    const html = page('sam@example.com');
    expect(html).toContain(renderToStaticMarkup(<>This {BRAND.name} is private</>));
    expect(html).toContain('>sam@example.com</strong>');
    expect(html).toContain('&quot;tailscaleUsers&quot;: [&quot;sam@example.com&quot;]');
    expect(html).toContain('Try again');
  });

  it('points to the access token when Tailscale names nobody', () => {
    const html = page(null);
    expect(html).toContain('set an access token');
    expect(html).not.toContain('tailscaleUsers');
  });

  it('writes a login with quotes and markup in it as text', () => {
    const html = page('"x"]<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
    expect(html).toContain('[&quot;\\&quot;x\\&quot;]&lt;img src=x onerror=alert(1)&gt;&quot;]');
  });
});

const http = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {}, atob });
});
afterEach(() => {
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The tests run without a browser, on a root that holds nothing. */
const emptyRoot = () => createRoot({
  nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
} as unknown as HTMLElement);

describe('What shows once the server refused the page', () => {
  const tokenForm = { asksForToken: true, login: null };

  /** The page after a refusal, with this answer to its question why. */
  async function refused(answer: () => Promise<Response>) {
    http.mockImplementation(answer);
    let lock: Lock | null = null;
    function Page() {
      lock = useLock(true);
      return null;
    }
    const root = emptyRoot();
    await act(async () => root.render(<Page />));
    return { shows: () => lock, wait: (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }) };
  }

  it.each([
    ['the server cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server fails', async () => new Response('no', { status: 502 })],
  ])('shows the token form at once when %s', async (_how, answer) => {
    expect((await refused(answer)).shows()).toEqual(tokenForm);
  });

  it('shows it after two seconds without an answer, and what the answer says once it is here', async () => {
    let answer = (_: Response) => {};
    const page = await refused(() => new Promise((resolve) => { answer = resolve; }));
    expect(page.shows()).toBeNull();
    await page.wait(1_900);
    expect(page.shows()).toBeNull();
    await page.wait(200);
    expect(page.shows()).toEqual(tokenForm);
    answer(Response.json({ ok: true, authRequired: false, tailscaleLogin: 'sam@example.com' }));
    await page.wait(0);
    expect(page.shows()).toEqual({ asksForToken: false, login: 'sam@example.com' });
  });
});

describe('A browser with alerts that opens the page', () => {
  /** The server's key, whose bytes are 251 and 255. */
  const KEY = '-_8';
  const given = { endpoint: 'https://fcm.googleapis.com/fcm/send/phone', keys: { p256dh: 'key', auth: 'auth' } };
  const made = (...forKey: number[]) => ({
    toJSON: () => ({ ...given, expirationTime: null }),
    options: { applicationServerKey: forKey.length ? new Uint8Array(forKey).buffer : null },
  });
  const browser = (subscription: object | null) => vi.stubGlobal('navigator', {
    serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }) },
  });
  /** A page that has the server's key while it is let in and connected. */
  function open() {
    http.mockImplementation(async () => Response.json({ ok: true }));
    function Page({ vapidPublicKey }: { vapidPublicKey: string | null }) {
      useRenewedAlerts(vapidPublicKey);
      return null;
    }
    const root = emptyRoot();
    return (vapidPublicKey: string | null) => act(async () => root.render(<Page vapidPublicKey={vapidPublicKey} />));
  }

  it('gives its subscription again, also when the connection comes back', async () => {
    browser(made(251, 255));
    const page = open();
    await page(null);
    expect(http).not.toHaveBeenCalled();
    await page(KEY);
    await page(KEY);
    expect(http).toHaveBeenCalledTimes(1);
    const [address, request] = http.mock.calls[0];
    expect(address).toBe('/api/push/subscribe');
    expect(JSON.parse(String(request?.body))).toEqual(given);
    // A restarted server may let the same browser in as somebody else.
    await page(null);
    await page(KEY);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['was made for another server', made(1, 2), 0],
    ['does not say for which server it was made', made(), 1],
    ['does not exist', null, 0],
  ])('knows what to do with a subscription that %s', async (_what, subscription, times) => {
    browser(subscription);
    await open()(KEY);
    expect(http).toHaveBeenCalledTimes(times);
  });

  it('says nothing in a browser without alerts', async () => {
    for (const navigator of [{ serviceWorker: { getRegistration: async () => undefined } }, {}]) {
      vi.stubGlobal('navigator', navigator);
      await open()(KEY);
    }
    expect(http).not.toHaveBeenCalled();
  });
});
