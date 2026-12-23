import { useVisualViewport } from '@/hooks/useVisualViewport';

/** How tall a text field in the composer may grow, so the messages above it stay readable. */
export function useFieldMax(): number {
  const area = useVisualViewport();
  return Math.max(92, Math.min(252, Math.round((area?.height ?? 900) * 0.27)));
}
