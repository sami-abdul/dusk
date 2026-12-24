import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { useChosenInSight } from '../useChosenInSight';

type Row = HTMLElement & { scrollBy: ReturnType<typeof vi.fn>; querySelector: ReturnType<typeof vi.fn> };
/** A row on a phone, 370 px wide, whose chosen one stands from `left` on and is 80 px wide. */
const rowWith = (left: number | null) => {
  const mark = left === null ? null : { getBoundingClientRect: () => ({ left, width: 80 }) };
  return { querySelector: vi.fn((_: string) => mark), scrollBy: vi.fn(), getBoundingClientRect: () => ({ left: 10, width: 370 }) } as unknown as Row;
};
/** What is watched for a new size. A browser tells of each one once as it begins. */
let watched: { tell: () => void }[];

beforeEach(() => {
  installBrowser();
  watched = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(readonly tell: () => void) {}
    observe() {
      if (!watched.includes(this)) watched.push(this);
    }
    disconnect() {
      watched = watched.filter((one) => one !== this);
    }
  });
});
afterEach(() => void vi.unstubAllGlobals());
const drawn = () => watched.forEach(({ tell }) => tell());

it('brings the chosen one to the middle, at once as the row opens and gently after that', async () => {
  const view = await mount(() => useChosenInSight('harbor'));
  const row = rowWith(355);
  await act(async () => view.now()(row));
  drawn();
  expect(row.scrollBy.mock.calls).toEqual([[{ left: 200, behavior: 'instant' }]]);
  // A live event, also one that brings a new group, leaves the row where a finger moved it
  await view.again(() => useChosenInSight('harbor'));
  expect([watched.length, row.scrollBy.mock.calls.length]).toEqual([1, 1]);
  await view.again(() => useChosenInSight('north'));
  drawn();
  expect(row.scrollBy).toHaveBeenLastCalledWith({ left: 200, behavior: 'auto' });
  await act(async () => view.now()(null));
  expect(watched).toEqual([]);
  await view.unmount();
});

it('waits for the groups to arrive', async () => {
  const view = await mount(() => useChosenInSight(undefined));
  const row = rowWith(null);
  await act(async () => view.now()(row));
  expect(watched).toEqual([]);
  row.querySelector.mockReturnValue({ getBoundingClientRect: () => ({ left: 0, width: 80 }) });
  await view.again(() => useChosenInSight('harbor'));
  drawn();
  expect(row.scrollBy).toHaveBeenCalledWith({ left: -155, behavior: 'instant' });
  await view.unmount();
});

it('finds the mark of the chosen one in the glass row', () => {
  const html = renderToStaticMarkup(
    <GlassTabs aria-label="Groups" value="harbor" onValueChange={() => {}} options={[{ value: 'all', label: 'All' }, { value: 'harbor', label: 'Harbor' }]} />,
  );
  expect(html.split('data-glass-highlight=""')).toHaveLength(2);
  expect(html.split('data-glass-highlight=""')[1]).toMatch(/^[^>]*><\/span><span[^>]*>Harbor</);
});
