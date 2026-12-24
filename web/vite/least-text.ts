/** Text under this size is written with a floor, which `src/touch.css` raises for a finger. */
const READABLE_PX = 12;

/**
 * Turns every smaller size, also those of the `text-[11px]` classes, into `max(11px, var(--least-text))`.
 * A size that is a part of the text around it, such as `0.88em`, may come out smaller too and gets the same
 * floor. With a mouse the floor is 0 and nothing changes. A drawing with small letters in it sets the floor
 * to 0 for itself.
 */
export const withFloor = (size: string) => {
  const [, number, unit] = /^([\d.]+)(px|em)$/.exec(size) ?? [];
  if (!unit || Number(number) >= (unit === 'px' ? READABLE_PX : 1)) return size;
  return `max(${size}, var(--least-text))`;
};

/** The step for PostCSS that does it to every stylesheet. */
export const leastText = () => ({
  postcssPlugin: 'least-text',
  Declaration: {
    'font-size': (declaration: { value: string }) => {
      declaration.value = withFloor(declaration.value);
    },
  },
});
