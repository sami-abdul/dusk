import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEEP_NOTHING_HEADER } from '@dusk/shared';
import { onboardingApi } from '@/components/onboarding/onboarding-api';
import { call, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { useRefusal } from '@/hooks/useRefusal';
import { api, setUnauthorizedHandler, type Refusal } from '@/lib/api';
import { connectorsApi } from '@/lib/connectors-api';
import { pr11Api } from '@/lib/pr11-api';

const { forget } = vi.hoisted(() => ({ forget: vi.fn((_shown: boolean) => false) }));
vi.mock('@/lib/forget', () => ({ forget }));

const http = vi.fn<typeof fetch>();
const refuse = (headers: Record<string, string> = {}) => Response.json({ error: 'Not signed in' }, { status: 401, headers });
const FOR_GOOD = { [KEEP_NOTHING_HEADER]: '1' };
const FOR_NOW = { 'retry-after': '5' };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', http);
  stubWindow();
});
afterEach(async () => {
  await unmountAll();
  http.mockReset();
  forget.mockReset().mockReturnValue(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('What a refused request tells the page', () => {
  const requests: [string, () => Promise<unknown>][] = [
    ['the inbox', () => api.getSnapshot()],
    ['Settings', () => pr11Api.getProviderCatalogListing()],
    ['the connectors', () => connectorsApi.getOverview()],
    ['setup', () => onboardingApi.getState()],
  ];

  it.each(requests)('passes on what the server says, from %s', async (_, request) => {
    const told: Refusal[] = [];
    setUnauthorizedHandler((refusal) => told.push(refusal));
    for (const headers of [FOR_GOOD, FOR_NOW, {}]) {
      http.mockResolvedValueOnce(refuse(headers));
      await expect(request()).rejects.toThrow('Not signed in');
    }
    setUnauthorizedHandler(null);
    expect(told).toEqual([
      { keepNothing: true, askAgainMs: null },
      { keepNothing: false, askAgainMs: 5_000 },
      // As a proxy in front of the server would answer.
      { keepNothing: false, askAgainMs: null },
    ]);
  });
});

describe('The page while it is refused', () => {
  let page: ReturnType<typeof useRefusal>;
  let shown = false;
  async function open() {
    await mount(() => {
      page = useRefusal(() => shown);
      return null;
    });
  }
  const refused = (headers: Record<string, string>) => call(async () => {
    http.mockResolvedValueOnce(refuse(headers));
    await api.getSnapshot().catch(() => undefined);
  });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it('drops everything once, when the server says so, and asks for nothing while it goes', async () => {
    shown = true;
    forget.mockReturnValue(true);
    await open();
    expect(page).toMatchObject({ refused: false, leaving: false });
    await refused(FOR_GOOD);
    await refused(FOR_GOOD);
    await refused({});
    expect(forget.mock.calls).toEqual([[true]]);
    expect(page).toMatchObject({ refused: true, leaving: true, waits: false });
  });

  it('asks for a sign-in right away when there was nothing to drop', async () => {
    shown = false;
    await open();
    await refused(FOR_GOOD);
    expect(forget.mock.calls).toEqual([[false]]);
    expect(page).toMatchObject({ refused: true, leaving: false });
    await call(page.carryOn);
    expect(page.refused).toBe(false);
  });

  it.each([['when the server cannot tell who asks', FOR_NOW], ['when something else refused', {}]])('keeps what was typed %s', async (_, headers) => {
    await open();
    await refused(headers);
    expect(page).toMatchObject({ refused: true, leaving: false });
    expect(forget).not.toHaveBeenCalled();
  });

  it('asks again by itself until it is let in, also after the network was gone', async () => {
    vi.useFakeTimers();
    await open();
    await refused(FOR_NOW);
    expect(page.waits).toBe(true);
    http.mockClear();
    http.mockResolvedValueOnce(refuse(FOR_NOW)).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json({ signIns: [], tailscaleOpens: true }));
    await wait(4_900);
    expect(http).not.toHaveBeenCalled();
    await wait(10_200);
    expect(http).toHaveBeenCalledTimes(3);
    expect(http.mock.calls[0][0]).toBe('/api/access');
    expect(page).toMatchObject({ refused: false, waits: false });
    await wait(60_000);
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('lets go of a question that is under way when somebody signs in', async () => {
    vi.useFakeTimers();
    await open();
    await refused(FOR_NOW);
    let signal: AbortSignal | undefined;
    http.mockImplementationOnce((_url, init) => new Promise((_answer, fail) => {
      signal = init!.signal!;
      signal.addEventListener('abort', () => fail(signal!.reason));
    }));
    await wait(5_000);
    expect(signal?.aborted).toBe(false);
    await call(page.carryOn);
    expect(signal?.aborted).toBe(true);
    http.mockClear();
    await wait(60_000);
    expect(http).not.toHaveBeenCalled();
    expect(page).toMatchObject({ refused: false, waits: false });
  });

  it('stops asking once the answer is no, and then keeps nothing', async () => {
    vi.useFakeTimers();
    await open();
    await refused(FOR_NOW);
    http.mockClear();
    http.mockImplementation(async () => refuse(FOR_GOOD));
    await wait(5_000);
    await wait(60_000);
    expect(http).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(page).toMatchObject({ refused: true, waits: false });
  });
});
