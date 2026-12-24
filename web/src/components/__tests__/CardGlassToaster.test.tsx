import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { GlassToasterProps } from '@/components/liquid-glass/glass-toast';
import { CardGlassToaster } from '@/components/CardGlassToaster';

const given = vi.hoisted(() => [] as GlassToasterProps[]);
vi.mock('@/components/liquid-glass/glass-toast', () => ({
  GlassToaster: (props: GlassToasterProps) => { given.push(props); return null; },
  toast: Object.assign(() => undefined, { success: () => undefined, error: () => undefined }),
}));

afterEach(() => vi.unstubAllGlobals());

it('leaves the page still as notices arrive, and keeps them on the part an iPhone shows above its keyboard', async () => {
  const screen = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerHeight: 844, visualViewport: screen, HTMLIFrameElement: class {} }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  const show = (props: Partial<GlassToasterProps>) =>
    act(async () => root.render(<CardGlassToaster onJumpToCard={() => undefined} {...props} />));
  const push = (offsetTop: number) =>
    act(async () => { screen.offsetTop = offsetTop; screen.dispatchEvent(new Event('scroll')); });

  await show({ side: 'top', offset: 68 });
  // Bending the page would show an old picture of the list over the new one for about a second.
  expect(given.at(-1)).toMatchObject({ gather: false, offset: 68 });
  await push(120);
  expect(given.at(-1)?.offset).toBe(188);
  // On a computer they stand at the foot of the side bar.
  await show({ side: 'bottom', offset: 40 });
  expect(given.at(-1)?.offset).toBe(40);
  await act(async () => root.unmount());
});
