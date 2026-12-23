import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { useOffline } from '@/hooks/useServerReach';

const server = (answer: () => Promise<Partial<Response>>) => {
  const fetched = vi.fn(answer);
  vi.stubGlobal('fetch', fetched);
  return fetched;
};
const answers = async () => ({ ok: true, status: 200 });
const silent = async () => Promise.reject(new TypeError('Failed to fetch'));
const heard = (name: string) => act(async () => void window.dispatchEvent(new Event(name)));

describe('whether the server can be reached', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    installBrowser();
    vi.stubGlobal('navigator', { onLine: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('believes the server, not the live stream', async () => {
    server(answers);
    const page = await mount(() => useOffline(true));
    expect(page.now()).toBe(false);
    server(silent);
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(page.now()).toBe(true);
    // The stream comes back: nothing has to ask first
    await page.again(() => useOffline(false));
    expect(page.now()).toBe(false);
  });

  it('works on without a network when the server runs on this computer', async () => {
    server(answers);
    vi.stubGlobal('navigator', { onLine: false });
    const page = await mount(() => useOffline(false));
    await heard('offline');
    expect(page.now()).toBe(false);
    await page.again(() => useOffline(true));
    expect(page.now()).toBe(false);
  });

  it('says so when the network is gone and the server with it, until the server answers', async () => {
    server(silent);
    const page = await mount(() => useOffline(false));
    await heard('offline');
    expect(page.now()).toBe(true);
    server(answers);
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(page.now()).toBe(false);
  });

  it('does not wait for minutes on a connection that swallows the question', async () => {
    const fetched = server(answers);
    await mount(() => useOffline(true));
    expect(fetched).toHaveBeenCalledWith('/api/health', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('takes a refusal for an answer, and a gateway in front of a dead server for none', async () => {
    server(async () => ({ ok: false, status: 401 }));
    const page = await mount(() => useOffline(true));
    expect(page.now()).toBe(false);
    server(async () => ({ ok: false, status: 502 }));
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(page.now()).toBe(true);
  });
});
