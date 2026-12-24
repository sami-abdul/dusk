import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BRAND, type MachineHealth, type T3Health } from '@dusk/shared';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useT3Arrival } from '../useT3Arrival';

vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: { success: vi.fn() } }));

const machine = (patch: Partial<MachineHealth>): MachineHealth => ({
  id: 'laptop', name: 'Laptop', kind: 'desktop', thisDevice: true, state: 'connected', reason: null, route: 'local', silent: false, lastSuccessAt: null, ...patch,
});
const t3 = (state: T3Health['state'], ...machines: MachineHealth[]): T3Health => ({ state, otherProfile: false, machines });
const none = t3('absent');
const here = t3('connected', machine({}));
const told = () => vi.mocked(toast.success).mock.calls;

beforeEach(() => { installBrowser(); });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(toast.success).mockClear();
});

/** A page that hears these, one after the other. */
async function page(...said: [T3Health | undefined, inSetup?: boolean][]) {
  const [first, ...rest] = said.map(([health, inSetup = false]) => () => useT3Arrival(health, inSetup));
  const open = await mount(first);
  for (const next of rest) await open.again(next);
  await open.unmount();
}

it('says once that T3 is connected on a computer that had none, also to a page opened after it came', async () => {
  await page([none], [t3('connecting')], [t3('connecting', machine({ state: 'connecting' }))]);
  expect(told()).toEqual([]);
  await page([undefined], [here], [t3('offline', machine({ state: 'asleep' }))], [here]);
  expect(told()).toEqual([['T3 Code is connected', { description: `${BRAND.name} shows what your agents need from you from now on.` }]]);
  await page([here]);
  expect(told()).toHaveLength(1);
});

it('says nothing where T3 was there all along, for another computer, or while setup says it itself', async () => {
  await page([here], [t3('missing')], [here]);
  await page([none], [t3('connected', machine({ thisDevice: false, name: 'Studio' }))]);
  await page([none, true], [here, true], [here]);
  await page([here]);
  expect(told()).toEqual([]);
});

it('says nothing in a browser that keeps nothing', async () => {
  const refuse = () => { throw new Error('No storage'); };
  Object.assign(window, { localStorage: { getItem: refuse, setItem: refuse, removeItem: refuse } });
  await page([none], [here]);
  expect(told()).toEqual([]);
});
