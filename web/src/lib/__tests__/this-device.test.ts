import { afterEach, describe, expect, it, vi } from 'vitest';
import { signInName } from '@dusk/shared';
import { onDevice } from '@/components/access/__tests__/browser';
import { deviceWord, thisDevice } from '@/lib/this-device';

afterEach(() => vi.unstubAllGlobals());

describe('What a page calls the device it is open on', () => {
  it.each([
    ['iPhone, Safari', 'iPhone', 'iphone', {}],
    ['iPhone, Chrome', 'iPhone', 'iphoneChrome', {}],
    ['iPhone, Home Screen', 'iPhone', 'iphone', { home: true }],
    ['iPad, Safari', 'iPad', 'mac', { touchPoints: 5 }],
    ['Mac, Safari', 'Mac', 'mac', {}],
    ['Android, Chrome', 'phone', 'android', { touchPoints: 5 }],
    ['Android, Samsung Internet', 'phone', 'samsung', { touchPoints: 5 }],
    ['Windows, Edge', 'computer', 'windowsEdge', {}],
    ['Linux, Firefox', 'computer', 'linuxFirefox', {}],
  ] as const)('%s, this %s', (name, word, agent, more) => {
    vi.stubGlobal('window', {});
    onDevice(agent, more);
    expect(signInName(thisDevice())).toBe(name);
    expect(deviceWord(thisDevice().device)).toBe(word);
  });

  it('knows an app that opened from an Android Home Screen', () => {
    vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === '(display-mode: standalone)' }) });
    onDevice('android');
    expect(signInName(thisDevice())).toBe('Android, Home Screen');
  });

  it('has a word for one it does not know', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { userAgent: 'Something else' });
    expect(signInName(thisDevice())).toBe('A browser');
    expect(deviceWord('other')).toBe('browser');
  });
});
