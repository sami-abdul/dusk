import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeT3Link } from '@/components/inbox/SecretRequestBanner';
import { safeAboutLink } from '@/lib/comms-about';
import { openThread } from '@/lib/environments-api';
import { webThread } from '@/lib/t3-link';

const LINK = 't3-thread://v2/machine-1/thread-1';
const WEB = 'https://app.t3.codes/threads/machine-1/thread-1';
const on = (userAgent: string, maxTouchPoints = 0) => {
  vi.stubGlobal('window', {});
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36';

afterEach(() => vi.unstubAllGlobals());

describe('the way into T3', () => {
  it('uses the web address on a phone and on a tablet, where nothing takes the links of the app', () => {
    for (const [agent, touches] of [[IPHONE, 5], [ANDROID, 5], [MAC, 5]] as const) {
      on(agent, touches);
      expect(safeT3Link(LINK)).toBe(WEB);
      expect(safeT3Link(openThread(LINK, { linkOut: 'app' }))).toBe(WEB);
      expect(safeAboutLink(LINK)).toBe(WEB);
      expect(safeT3Link('https://t3.example.test/pending/1')).toBe('https://t3.example.test/pending/1');
    }
  });

  it('keeps the link on a computer, and the web address where Settings asks for it', () => {
    on(MAC);
    expect(safeT3Link(LINK)).toBe(LINK);
    expect(safeT3Link(openThread(LINK, { linkOut: 'app' }))).toBe(LINK);
    expect(safeT3Link(openThread(LINK, { linkOut: 'web' }))).toBe(WEB);
  });

  it('offers no way on a phone when the machine of a thread is not known', () => {
    on(IPHONE, 5);
    for (const link of ['t3-thread://v2/local/thread-1', 't3-thread://v2/thread/thread-1', 't3-thread://v1/thread-1']) {
      expect(safeT3Link(link)).toBeNull();
      expect(safeAboutLink(link)).toBeNull();
    }
    on(MAC);
    expect(safeT3Link('t3-thread://v2/local/thread-1')).toBe('t3-thread://v2/local/thread-1');
  });

  it('keeps every sign of an ID inside its own part of the address', () => {
    expect(webThread('t3-thread://v2/a.b/c d')).toBe('https://app.t3.codes/threads/a%2Eb/c%20d');
  });
});
