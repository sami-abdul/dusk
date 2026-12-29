import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import { installBrowser } from '@/components/comms/__tests__/harness';
import { FluidProvider } from '@/lib/fluid-provider';
import { tellCount, tellPlaces, type T3Press } from '@/lib/inside-t3';
import { T3Row, type RowTab } from '../T3Row';
import { useAppInT3 } from '../useAppInT3';

const t3 = vi.hoisted(() => ({ press: null as ((press: T3Press) => void) | null }));
vi.mock('@/lib/inside-t3', () => ({
  isInsideT3: () => true, tellCount: vi.fn(), tellPlaces: vi.fn(),
  onT3Press: (hear: (press: T3Press) => void) => { t3.press = hear; return () => { t3.press = null; }; },
}));
vi.mock('../closed-links', () => ({ copyClosedLinks: () => () => {} }));
vi.mock('../own-files', () => ({ saveOwnFiles: () => () => {} }));

const tabs: RowTab[] = [
  { id: 'inbox', name: 'Needs you', count: 3, here: true, badge: 'red', tip: '3 need you by today' },
  { id: 'workstreams', name: 'Workstreams', count: 0, here: false, badge: 'blue', dot: 'Something is done' },
];
const row = (over: Partial<Parameters<typeof T3Row>[0]> = {}) => renderToStaticMarkup(
  <FluidProvider>
    <T3Row
      tabs={tabs} onGo={() => {}} groups={[{ value: 'all', label: 'All groups' }, { value: 'north', label: 'Northwind' }]} chosenGroup="north" onGroup={() => {}}
      reconnecting={false} onSearch={() => {}} tidyNow={{ tidying: false, onClick: () => {} }} small={<i>small</i>} touch={false}
      phone={{ show: true, onDismiss: () => {} }} inert={false} {...over}
    />
  </FluidProvider>
);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installBrowser();
});
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('has all of the side bar, and the pages only where T3 does not draw them', () => {
  const own = row();
  expect(own.match(/data-nav="\w+"/g)).toEqual(['data-nav="inbox"', 'data-nav="workstreams"']);
  expect(own).toMatch(/aria-current="page"[^>]*>[\s\S]*?Needs you/);
  expect(own).toContain('data-badge-count="3"');
  expect(own).toContain('aria-label="Something is done"');
  const drawn = row({ tabs: null });
  expect(drawn).not.toContain('data-nav=');
  for (const markup of [own, drawn]) {
    for (const part of ['data-groups', 'Northwind', 'data-open-palette', 'data-tidy-now', 'data-maintenance-button', 'small', 'data-onb-phone-pill']) expect(markup, part).toContain(part);
  }
  expect(row({ groups: [], phone: { show: false, onDismiss: () => {} } })).not.toMatch(/data-groups|data-onb-phone-pill/);
  expect(row({ reconnecting: true })).toContain('data-reconnecting');
});

it('says what waits and which pages there are, and keeps a press until the page is there', async () => {
  vi.useFakeTimers();
  let now = { count: 2, away: false, places: null as RowTab[] | null };
  let again = () => {};
  const pressed = vi.fn();
  const { useState } = await import('react');
  await mount(() => {
    const [, set] = useState(0);
    again = () => set((n) => n + 1);
    useAppInT3({ ...now, onPress: pressed });
    return null;
  });
  const turn = (change: Partial<typeof now>) => act(async () => { now = { ...now, ...change }; again(); });
  expect([vi.mocked(tellCount).mock.lastCall, vi.mocked(tellPlaces).mock.lastCall]).toEqual([[0], [[]]]);
  t3.press!({ open: 'one' });
  expect(pressed).not.toHaveBeenCalled();

  await turn({ places: tabs });
  expect(pressed).toHaveBeenCalledExactlyOnceWith({ open: 'one' });
  expect(tellCount).toHaveBeenLastCalledWith(2);
  // What the row alone needs stays here.
  expect(tellPlaces).toHaveBeenLastCalledWith([{ id: 'inbox', name: 'Needs you', count: 3, here: true }, { id: 'workstreams', name: 'Workstreams', count: 0, here: false }]);

  await turn({ away: true });
  await act(async () => { vi.advanceTimersByTime(29_000); });
  expect(tellCount).toHaveBeenLastCalledWith(2);
  await act(async () => { vi.advanceTimersByTime(1_000); });
  expect(tellCount).toHaveBeenLastCalledWith(0);
  await turn({ away: false });
  expect(tellCount).toHaveBeenLastCalledWith(2);
  t3.press!({ go: 'comms' });
  expect(pressed).toHaveBeenLastCalledWith({ go: 'comms' });
});
