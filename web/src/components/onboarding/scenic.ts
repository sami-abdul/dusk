import type { CSSProperties } from 'react';
import { scenicGradient } from '@dusk/shared';

/**
 * The brand's dusk sky in both themes, as the custom properties `onboarding.css` reads. Set it on
 * an element with the `onb` class; the stylesheet picks the light or the dark sky.
 */
export const SCENIC_SKY_STYLE = {
  '--onb-sky-light': scenicGradient('light'),
  '--onb-sky-dark': scenicGradient('dark'),
} as CSSProperties;
