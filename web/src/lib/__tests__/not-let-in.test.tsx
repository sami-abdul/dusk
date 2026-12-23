import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared';
import { NotLetIn } from '@/components/NotLetIn';
import { useLock, type Lock } from '@/hooks/useLock';
import { renewPushSubscription } from '@/hooks/usePushNotifications';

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
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
});
afterEach(() => {
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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
    // The tests run without a browser, on a root that holds nothing.
    const root = createRoot({
      nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {},
    } as unknown as HTMLElement);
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
  const browser = (subscription: object | null) => vi.stubGlobal('navigator', {
    serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => subscription } }) },
  });

  it('gives its subscription again', async () => {
    http.mockImplementation(async () => Response.json({ ok: true }));
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/phone', keys: { p256dh: 'key', auth: 'auth' } };
    browser({ toJSON: () => ({ ...subscription, expirationTime: null }) });
    await renewPushSubscription();
    expect(http).toHaveBeenCalledTimes(1);
    const [address, request] = http.mock.calls[0];
    expect(address).toBe('/api/push/subscribe');
    expect(JSON.parse(String(request?.body))).toEqual(subscription);
  });

  it('says nothing when it has none', async () => {
    browser(null);
    await renewPushSubscription();
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => undefined } });
    await renewPushSubscription();
    vi.stubGlobal('navigator', {});
    await renewPushSubscription();
    expect(http).not.toHaveBeenCalled();
  });
});
