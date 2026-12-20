import { useId, type CSSProperties } from 'react';
import { BRAND, LOGO_CUTOUT, LOGO_VIEW_BOX, logoWedges } from '@dusk/shared';

interface DuskLogoProps {
  /** Width and height in pixels. */
  size?: number;
  className?: string;
  /** Set this when the mark stands alone. Beside the product name, leave it out: the name is enough. */
  label?: string;
  /** The soft orange glow under the mark. */
  glow?: boolean;
}

const WEDGES = logoWedges();

/**
 * The sunset crescent. Its opening is a real hole, so the surface behind it shows through in both
 * themes. The tab icon and the install icons are drawn from the same shapes.
 */
export function DuskLogo({ size = 18, className, label, glow = true }: DuskLogoProps) {
  // React's ids can hold characters that are not safe inside url(#...).
  const maskId = `dusk-logo-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const { disc, opening } = LOGO_CUTOUT;
  const style: CSSProperties = {
    borderRadius: '50%',
    // The approved shadow belongs to a 17px mark, so it grows with the size.
    boxShadow: glow ? `0 ${size / 17}px ${(size * 4) / 17}px ${BRAND.logo.glow}` : undefined,
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${LOGO_VIEW_BOX} ${LOGO_VIEW_BOX}`}
      className={className ? `shrink-0 ${className}` : 'shrink-0'}
      style={style}
      data-brand-logo
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={LOGO_VIEW_BOX} height={LOGO_VIEW_BOX}>
        <circle {...disc} fill="#fff" />
        <circle {...opening} fill="#000" />
      </mask>
      <g mask={`url(#${maskId})`} shapeRendering="crispEdges">
        {WEDGES.map((wedge) => (
          <polygon key={wedge.points} points={wedge.points} fill={wedge.fill} />
        ))}
      </g>
    </svg>
  );
}
