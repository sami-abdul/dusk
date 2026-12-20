import type { CSSProperties } from 'react';

/** The Dusk mark: a sunset disc with a crescent cut. Decorative; pair it with the name. */
export function DuskLogo({ size = 18, className, style }: { size?: number; className?: string; style?: CSSProperties }) {
  return (
    <span
      aria-hidden="true"
      data-dusk-logo
      className={['onb-logo', className].filter(Boolean).join(' ')}
      style={{ width: size, height: size, ...style }}
    />
  );
}
