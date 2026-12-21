import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupMap, SetupMapMachine } from '@dusk/shared';
import { byAttr, click, hasAttr, mount, stubWindow, type, unmountAll } from './harness';
import { machineSource, T3SetupMap, type SetupMapApi } from '../T3SetupMap';

const here: SetupMapMachine = { environmentId: 'env-here', label: 'Laptop', source: 'this_device', paired: true, online: true,
  routes: [{ kind: 'local', origin: null }] };
const linked: SetupMapMachine = { environmentId: 'env-build', label: 'Build server', source: 'linked', paired: false, online: true, pairThroughT3: true,
  routes: [{ kind: 'tailscale', origin: 'https://build.example.ts.net' }, { kind: 'lan', origin: 'https://build.local:3773' }] };
const found: SetupMapMachine = { environmentId: 'env-lab', label: 'Home lab', source: 'tailnet', paired: false, online: true,
  routes: [{ kind: 'tailscale', origin: 'https://lab.example.ts.net' }] };
const map = (...machines: SetupMap['machines']): SetupMap => ({ machines, scannedAt: null });

function api(over: Partial<SetupMapApi> = {}): SetupMapApi {
  return {
    setupMap: vi.fn(async () => map(here, linked)),
    scanTailnet: vi.fn(async () => ({ ...map(here, linked, found), scannedAt: '2026-12-22T00:00:00.000Z' })),
    pairLinked: vi.fn(async () => ({ map: map(here, { ...linked, source: 'paired' as const, paired: true }) })),
    pair: vi.fn(async () => ({})),
    ...over,
  };
}

let changed = 0;
beforeEach(() => {
  changed = 0;
  stubWindow({ dispatchEvent: () => void changed++ });
});

afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

describe('Setup map', () => {
  it('names how each machine was found', () => {
    expect(machineSource(here)).toBe('This device');
    expect(machineSource({ ...here, paired: false })).toBe('This device, not paired yet');
    expect(machineSource(linked)).toBe('Linked in your T3');
    expect(machineSource({ ...linked, via: 'Build server', pairThroughT3: undefined })).toBe('Linked from Build server');
    expect(machineSource(found)).toBe('Found on your tailnet');
  });

  it('shows this device and linked machines with their routes, and pairs a linked machine through T3', async () => {
    const server = api();
    const screen = await mount(() => T3SetupMap({ api: server }));
    const html = screen.markup();
    expect(html).toContain('Your T3 machines');
    expect(html).toContain('Laptop');
    expect(html).toContain('Build server');
    expect(html).toContain('Linked in your T3 · Online');
    expect(html).toContain('Tailscale');
    expect(html).toContain('LAN');
    await click(byAttr(screen.view(), 'data-onb-pair-linked', 'env-build'));
    expect(server.pairLinked).toHaveBeenCalledWith('env-build');
    expect(screen.markup()).toContain('Paired Build server.');
    expect(hasAttr(screen.view(), 'data-onb-pair-linked')).toBe(false);
    // The rest of setup reads the machine list again.
    expect(changed).toBe(1);
  });

  it('looks on the tailnet when asked, and pairs a found machine with its own code', async () => {
    const server = api();
    const screen = await mount(() => T3SetupMap({ api: server }));
    expect(server.scanTailnet).not.toHaveBeenCalled();
    await click(byAttr(screen.view(), 'data-onb-scan-tailnet', true));
    expect(screen.markup()).toContain('Found on your tailnet');
    await click(byAttr(screen.view(), 'data-onb-pair-code', 'env-lab'));
    await click(byAttr(screen.view(), 'data-onb-machine-code-submit', true));
    expect(screen.markup()).toContain('Enter a pairing code first.');
    await type(byAttr(screen.view(), 'data-onb-machine-code', true), ' ABCD-1234 ');
    await click(byAttr(screen.view(), 'data-onb-machine-code-submit', true));
    expect(server.pair).toHaveBeenCalledWith({ mode: 'direct', url: 'https://lab.example.ts.net', code: 'ABCD-1234', environmentId: 'env-lab' });
    expect(screen.markup()).toContain('Paired Home lab.');
  });

  it('says plainly when the tailnet has no other T3, and when pairing fails', async () => {
    const server = api({
      scanTailnet: vi.fn(async () => map(here, linked)),
      pairLinked: vi.fn(async () => { throw new Error('T3 cannot reach that machine right now.'); }),
    });
    const screen = await mount(() => T3SetupMap({ api: server }));
    await click(byAttr(screen.view(), 'data-onb-scan-tailnet', true));
    expect(screen.markup()).toContain('No other T3 found on your tailnet.');
    await click(byAttr(screen.view(), 'data-onb-pair-linked', 'env-build'));
    expect(screen.markup()).toContain('T3 cannot reach that machine right now.');
  });

  it('only shows in a preview, and shows nothing when the map cannot load', async () => {
    // A new api on every render still reads the map once.
    const fresh = vi.fn(async () => map(here, linked));
    const preview = await mount(() => T3SetupMap({ api: api({ setupMap: fresh }), readOnly: true }));
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(hasAttr(preview.view(), 'data-onb-scan-tailnet')).toBe(false);
    expect(hasAttr(preview.view(), 'data-onb-pair-linked')).toBe(false);
    const down = api({ setupMap: vi.fn(async () => { throw new Error('down'); }) });
    const broken = await mount(() => T3SetupMap({ api: down }));
    expect(broken.markup()).toBe('');
  });
});
