import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DashboardSnapshot, FlowState } from '@dusk/shared';
import { FLOW_COMES_MS, FLOW_STAYS_MS, useFlowState } from '../useFlowState';

const list: FlowState = { made: '2027-03-02T09:00:00Z', rev: 'one', answers: [] };
const snapshot = (flow?: FlowState) => ({ flow }) as DashboardSnapshot;
let root: Root;
let seen: ReturnType<typeof useFlowState>;
function Page({ now, opensOnFlow }: { now: DashboardSnapshot | null; opensOnFlow: boolean }) {
  seen = useFlowState(now, opensOnFlow);
  return null;
}
const show = (now: DashboardSnapshot | null, opensOnFlow = false) => act(async () => root.render(<Page now={now} opensOnFlow={opensOnFlow} />));
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('knows no list where there is none, and waits for none', async () => {
  await show(snapshot());
  expect(seen).toEqual({ flow: undefined, isAwaited: false });
});

it('keeps the list while Dusk starts again, and lets it go when it stays away', async () => {
  await show(snapshot(list));
  expect(seen.flow).toBe(list);
  await show(snapshot());
  await later(FLOW_STAYS_MS - 1000);
  expect(seen.flow).toBe(list);
  const next = { ...list, rev: 'two' };
  await show(snapshot(next));
  expect(seen.flow).toBe(next);
  // Another start, long after the first
  await show(snapshot());
  await later(FLOW_STAYS_MS - 1000);
  expect(seen.flow).toBe(next);
  await later(2000);
  expect(seen).toEqual({ flow: undefined, isAwaited: false });
  await show(snapshot(next));
  expect(seen.flow).toBe(next);
});

it('waits a moment for the list on a page that opens on Flow', async () => {
  await show(null, true);
  await later(60_000);
  await show(snapshot(), true);
  expect(seen).toEqual({ flow: undefined, isAwaited: true });
  await later(FLOW_COMES_MS - 1000);
  expect(seen.isAwaited).toBe(true);
  await later(2000);
  expect(seen).toEqual({ flow: undefined, isAwaited: false });
  await show(snapshot(list), true);
  expect(seen).toEqual({ flow: list, isAwaited: false });
});
