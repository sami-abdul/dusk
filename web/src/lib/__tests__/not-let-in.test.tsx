import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared';
import { NotLetIn } from '@/components/NotLetIn';
import { useLock, type Lock } from '@/hooks/useLock';
import { useRenewedAlerts, type RenewedAlerts } from '@/hooks/useRenewedAlerts';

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

  it.each(['sam@example.com', null])('says how to start it again instead of asking for a restart, for %s', (login) => {
    const html = page(login);
    expect(html).toContain('>sh scripts/start.sh</code>');
    expect(html).toContain('>scripts/keep-running.sh install</code>');
    expect(html).not.toMatch(/restart/i);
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
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, atob }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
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
  /** The subscriptions the server has, one for each endpoint. */
  const stored = new Map<string, object>();
  const stores: typeof fetch = async (_address, request) => {
    const subscription = JSON.parse(String(request?.body));
    stored.set(subscription.endpoint, subscription);
    return Response.json({ ok: true });
  };
  const fails: typeof fetch = async () => { throw new TypeError('Failed to fetch'); };
  /** A page that has the server's key while it is let in and connected. */
  function open() {
    stored.clear();
    http.mockImplementation(stores);
    let alerts: RenewedAlerts;
    function Page({ vapidPublicKey }: { vapidPublicKey: string | null }) {
      alerts = useRenewedAlerts(vapidPublicKey);
      return null;
    }
    const root = emptyRoot();
    const page = (vapidPublicKey: string | null) =>
      act(async () => root.render(<Page vapidPublicKey={vapidPublicKey} />));
    return Object.assign(page, { alerts: () => alerts });
  }
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const HOUR = 3_600_000;
  const isSeen = (hidden = false) => act(async () => {
    Object.assign(document, { hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const networkIsBack = () => act(async () => { window.dispatchEvent(new Event('online')); });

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

  it('tries again when that fails, and leaves the server with one subscription', async () => {
    browser(made(251, 255));
    const page = open();
    http.mockImplementationOnce(fails);
    await page(KEY);
    expect(stored.size).toBe(0);
    await wait(2_000);
    expect([...stored.values()]).toEqual([given]);
    // After that there is nothing left to try.
    await isSeen();
    await networkIsBack();
    await wait(HOUR);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it.each([['is stored', stores], ['fails', fails]])('is being renewed until the first try %s', async (_how, ends) => {
    browser(made(251, 255));
    const page = open();
    let end = () => {};
    http.mockImplementationOnce((...request) => new Promise((resolve, reject) => {
      end = () => void ends(...request).then(resolve, reject);
    }));
    await page(KEY);
    expect(page.alerts().renewing).toBe(true);
    await act(async () => end());
    expect(page.alerts().renewing).toBe(false);
    // Later tries leave what Settings says alone.
    await wait(2_000);
    expect(page.alerts().renewing).toBe(false);
  });

  it.each([
    ['the page is seen again', () => isSeen()],
    ['the network is back', networkIsBack],
  ])('stops after a few tries, until %s', async (_when, comesBack) => {
    browser(made(251, 255));
    const page = open();
    http.mockImplementation(fails);
    await page(KEY);
    await wait(HOUR);
    await isSeen(true);
    expect(http).toHaveBeenCalledTimes(4);
    // The first request after that fails too, as when the network is not quite there yet.
    http.mockImplementationOnce(fails).mockImplementation(stores);
    await comesBack();
    await wait(HOUR);
    expect(http).toHaveBeenCalledTimes(6);
    expect([...stored.values()]).toEqual([given]);
  });

  it('counts a try without an answer as failed', async () => {
    browser(made(251, 255));
    const page = open();
    http.mockImplementationOnce((_address, request) => new Promise((_, reject) => {
      request?.signal?.addEventListener('abort', () => reject(request.signal?.reason));
    }));
    await page(KEY);
    // One request at a time.
    await networkIsBack();
    expect(http).toHaveBeenCalledTimes(1);
    await wait(20_000);
    expect([...stored.values()]).toEqual([given]);
  });

  it('tries nothing more once the connection is gone, or alerts were turned on by hand', async () => {
    browser(made(251, 255));
    const page = open();
    http.mockImplementation(fails);
    await page(KEY);
    await page(null);
    await wait(HOUR);
    await networkIsBack();
    expect(http).toHaveBeenCalledTimes(1);
    await page(KEY);
    await wait(HOUR);
    await act(async () => page.alerts().settled());
    await networkIsBack();
    expect(http).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['was made for an older key', made(1, 2), 0],
    ['does not say for which key it was made', made(), 1],
    ['does not exist', null, 0],
  ])('knows what to do with a subscription that %s', async (_what, subscription, times) => {
    browser(subscription);
    const page = open();
    await page(KEY);
    expect(page.alerts().renewing).toBe(false);
    await wait(HOUR);
    expect(http).toHaveBeenCalledTimes(times);
  });

  it('leaves alone a subscription that outlived turning alerts off', async () => {
    browser(made(251, 255));
    vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'command-inbox-alerts-off' ? '1' : null) });
    const page = open();
    await page(KEY);
    await wait(HOUR);
    expect(page.alerts().renewing).toBe(false);
    expect(http).not.toHaveBeenCalled();
  });

  it('asks the server nothing in a browser without alerts', async () => {
    const closed = { getRegistration: async () => { throw new Error('Site data is blocked'); } };
    for (const navigator of [{ serviceWorker: { getRegistration: async () => undefined } }, { serviceWorker: closed }, {}]) {
      vi.stubGlobal('navigator', navigator);
      const page = open();
      await page(KEY);
      await wait(HOUR);
      expect(page.alerts().renewing).toBe(false);
    }
    expect(http).not.toHaveBeenCalled();
  });
});
