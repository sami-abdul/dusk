import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('gives the glass no WebGL that the processor would draw, and changes nothing else that it asks for', async () => {
  /** What the browser is asked, and answers without a graphics card. */
  const asked = vi.fn((type: string, options?: { failIfMajorPerformanceCaveat?: boolean }) =>
    type.startsWith('webgl') && options?.failIfMajorPerformanceCaveat ? null : type);
  class Canvas {}
  Object.assign(Canvas.prototype, { getContext: asked });
  vi.stubGlobal('HTMLCanvasElement', Canvas);
  const canvas = new Canvas() as HTMLCanvasElement;
  expect(canvas.getContext('webgl2')).toBe('webgl2');

  await import('../plain-glass');
  expect(canvas.getContext('webgl2', { alpha: true, antialias: false })).toBeNull();
  expect(asked).toHaveBeenLastCalledWith('webgl2', { alpha: true, antialias: false, failIfMajorPerformanceCaveat: true });
  expect(canvas.getContext('webgl')).toBeNull();
  const options = { willReadFrequently: true };
  expect(canvas.getContext('2d', options)).toBe('2d');
  expect(asked).toHaveBeenLastCalledWith('2d', options);
  expect(asked.mock.contexts.every((one) => one === canvas)).toBe(true);
});
