import { useVisualViewport } from '@/hooks/useVisualViewport';

/** Two, three and four lines of a field on a touch screen. */
const [TWO, THREE, FOUR] = [46, 69, 92];

/** How tall a text field in the composer may grow, so the messages above it stay readable. */
export function useFieldMax(): number {
  const height = useVisualViewport()?.height ?? 900;
  if (height <= 260) return TWO;
  if (height <= 460) return THREE;
  return Math.max(FOUR, Math.min(252, Math.round(height * 0.27)));
}
