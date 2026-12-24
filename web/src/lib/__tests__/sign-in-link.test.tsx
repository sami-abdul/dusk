import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, mount, unmountAll } from '@/components/onboarding/__tests__/harness';

const LINK = 'q0E_r5-Zk3mJ8yW1vT6xB4nL9pS2dF7hG0cV5aR8uQo';
let page: EventTarget & { location: { pathname: string; search: string; hash: string } };
const replaceState = vi.fn((_state: unknown, _title: string, address: string) => {
  const url = new URL(address, 'https://studio.example.ts.net');
  page.location = { pathname: url.pathname, search: url.search, hash: url.hash };
});
const address = () => page.location.pathname + page.location.search + page.location.hash;

/** A tab that opens this address. The file runs anew, as it does with every page. */
async function open(at: string) {
  const { pathname, search, hash } = new URL(at, 'https://studio.example.ts.net');
  page = Object.assign(new EventTarget(), { location: { pathname, search, hash }, history: { state: { uiLayer: 1 }, replaceState }, HTMLIFrameElement: class {} });
  vi.stubGlobal('window', page);
  vi.resetModules();
  const link = await import('@/lib/sign-in-link');
  let code: string | null = null;
  await mount(() => {
    code = link.useLinkCode();
    return null;
  });
  return { ...link, code: () => code };
}

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => {
  await unmountAll();
  replaceState.mockClear();
  vi.unstubAllGlobals();
});

describe('The code of a scanned link', () => {
  it('leaves the address before the page does anything, and the rest of it stays', async () => {
    const { code } = await open(`/?view=settings#code=${LINK}`);
    expect(code()).toBe(LINK);
    expect(address()).toBe('/?view=settings');
    expect(replaceState).toHaveBeenCalledWith({ uiLayer: 1 }, '', '/?view=settings');
  });

  it('is found in a tab that already shows the page', async () => {
    const { code } = await open('/');
    expect(code()).toBeNull();
    page.location.hash = `#code=${LINK}`;
    await call(() => page.dispatchEvent(new Event('hashchange')));
    expect(code()).toBe(LINK);
    expect(address()).toBe('/');
  });

  it('is gone once the page lets go of it', async () => {
    const { code, dropLinkCode } = await open(`/#code=${LINK}`);
    await call(dropLinkCode);
    expect(code()).toBeNull();
  });

  it.each(['/', '/#code=', '/#code=<b>', `/#token=${LINK}`, `/?code=${LINK}`])('is not in %s', async (at) => {
    const { code } = await open(at);
    expect(code()).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });
});
