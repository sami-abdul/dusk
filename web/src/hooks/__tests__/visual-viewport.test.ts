import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useVisualViewport, type VisibleArea } from '@/hooks/useVisualViewport';

afterEach(() => vi.unstubAllGlobals());

it('follows the part of the page the keyboard leaves free, and lets go when it is not needed', async () => {
  const screen = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerHeight: 844, visualViewport: screen, HTMLIFrameElement: class {} }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const seen: (VisibleArea | null)[] = [];
  const Probe = ({ active }: { active: boolean }) => {
    seen.push(useVisualViewport(active));
    return null;
  };
  const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  const show = (active: boolean) => act(async () => root.render(createElement(Probe, { active })));
  const move = (next: { height: number; offsetTop: number; scale?: number }, event: string) =>
    act(async () => {
      Object.assign(screen, next);
      screen.dispatchEvent(new Event(event));
    });

  await show(true);
  expect(seen.at(-1)).toEqual({ height: 844, top: 0 });
  await move({ height: 508.4, offsetTop: 0 }, 'resize');
  expect(seen.at(-1)).toEqual({ height: 508, top: 0 });
  // An iPhone pushes the page up to show the focused field
  await move({ height: 508.4, offsetTop: 120 }, 'scroll');
  expect(seen.at(-1)).toEqual({ height: 508, top: 120 });
  // Two fingers zoom in to read a table: the page keeps its room and its place
  await move({ height: 422, offsetTop: 300, scale: 2 }, 'resize');
  expect(seen.at(-1)).toEqual({ height: 844, top: 0 });
  await show(false);
  expect(seen.at(-1)).toBeNull();
  await act(async () => root.unmount());
});
