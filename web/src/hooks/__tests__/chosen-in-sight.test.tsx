import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { useChosenInSight } from '../useChosenInSight';

/** A row on a phone, 370 px wide, whose chosen one stands from `left` on and is 80 px wide. */
const rowWith = (left: number | null) => {
  const chosen = left === null ? null : { getBoundingClientRect: () => ({ left, width: 80 }) };
  return {
    querySelector: vi.fn((_: string) => chosen), scrollBy: vi.fn(), getBoundingClientRect: () => ({ left: 10, width: 370 }),
  } as unknown as HTMLElement & { scrollBy: ReturnType<typeof vi.fn>; querySelector: ReturnType<typeof vi.fn> };
};

beforeEach(() => void installBrowser());
afterEach(() => void vi.unstubAllGlobals());

it('brings the chosen one to the middle, at once as the row opens and gently after that', async () => {
  const view = await mount(() => useChosenInSight('harbor,all,north,harbor'));
  const row = rowWith(355);
  await act(async () => view.now()(row));
  expect(row.scrollBy.mock.calls).toEqual([[{ left: 200, behavior: 'instant' }]]);
  // The same groups and the same filter with each live event leave the row where the person moved it
  await view.again(() => useChosenInSight('harbor,all,north,harbor'));
  expect(row.scrollBy).toHaveBeenCalledOnce();
  await view.again(() => useChosenInSight('north,all,north,harbor'));
  expect(row.scrollBy).toHaveBeenLastCalledWith({ left: 200, behavior: 'auto' });
  await view.unmount();
});

it('waits for the groups to arrive', async () => {
  const view = await mount(() => useChosenInSight('harbor,all'));
  const row = rowWith(null);
  await act(async () => view.now()(row));
  expect(row.scrollBy).not.toHaveBeenCalled();
  row.querySelector.mockReturnValue(rowWith(0));
  await view.again(() => useChosenInSight('harbor,all,north,harbor'));
  expect(row.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }));
  await view.unmount();
});

it('finds the chosen one in the row of groups', () => {
  const html = renderToStaticMarkup(
    <GlassTabs aria-label="Groups" value="harbor" onValueChange={() => {}} options={[{ value: 'all', label: 'All' }, { value: 'harbor', label: 'Harbor' }]} />,
  );
  expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  expect(html.slice(html.indexOf('aria-checked="true"'))).toMatch(/^.*?Harbor/s);
});
