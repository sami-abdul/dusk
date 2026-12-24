import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { NOW, ago, row } from '@/lib/__tests__/work-builders';
import type { FoundWorkstream } from '@/lib/types';
import { useWorkBack } from '../useWorkBack';

vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: { info: vi.fn() } }));
const said = () => vi.mocked(toast.info).mock.calls.map(([title]) => title);
const shop = row('shop', 'north', { name: 'Online shop', backSince: ago(2) });
let view: Awaited<ReturnType<typeof mount>>;
const show = async (...rows: FoundWorkstream[]) => {
  await view?.unmount();
  view = await mount(() => useWorkBack(rows, NOW));
};

beforeEach(() => {
  vi.stubGlobal('localStorage', installBrowser().localStorage);
  vi.clearAllMocks();
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('says once that one is in the list again, also after a reload, and again when it left and came back', async () => {
  await show(shop, row('billing', 'north'));
  await show(shop);
  expect(said()).toEqual(['“Online shop” is in your list again']);
  await show({ ...shop, backSince: ago(1) });
  expect(said()).toHaveLength(2);
  // Away while another one came back, it is still no news
  await show(row('billing', 'north', { backSince: ago(1) }));
  await show({ ...shop, backSince: ago(1) });
  expect(said()).toHaveLength(3);
});

it('puts several into one note, and leaves out what is old news', async () => {
  await show(shop, row('billing', 'north', { name: 'Billing', backSince: ago(3) }), row('old', 'north', { backSince: ago(24 * 9) }));
  expect(vi.mocked(toast.info).mock.calls).toEqual([['2 workstreams are in your list again', { description: 'You wrote in “Online shop”, “Billing” after you dismissed them.' }]]);
  vi.clearAllMocks();
  await show(row('old', 'north', { backSince: ago(24 * 9) }));
  expect(said()).toEqual([]);
});

it('says it once in a browser that blocks its storage, however often the list comes in', async () => {
  const blocked = () => { throw new Error('blocked'); };
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
  await show(shop);
  await view.again(() => useWorkBack([{ ...shop }], NOW));
  expect(said()).toEqual(['“Online shop” is in your list again']);
});
