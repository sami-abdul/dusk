import { afterEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { BACK, useBackLayer } from '../useBackLayer';

afterEach(() => vi.unstubAllGlobals());

it('leaves the history alone in T3\'s window, which shares it, and uses it in a window of its own', async () => {
  for (const [around, pushes] of [['t3code://app', 0], [null, 1]] as const) {
    installBrowser();
    const pushState = vi.fn();
    vi.stubGlobal('history', { state: null, pushState, replaceState: vi.fn(), go: vi.fn() });
    Object.assign(window, { history, parent: around ? { postMessage: vi.fn() } : window });
    vi.stubGlobal('location', { ancestorOrigins: around ? [around] : [] });
    Object.assign(window, { location });
    const view = await mount(() => useBackLayer(BACK.view, true, () => {}));
    expect(pushState, String(around)).toHaveBeenCalledTimes(pushes);
    await view.unmount();
  }
});
