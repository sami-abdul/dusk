import { useEffect, useState } from 'react';

export interface VisibleArea {
  height: number;
  /** How far the visible part is pushed down inside the page, as a phone does to show a focused field. */
  top: number;
}

const canRead = () => typeof window !== 'undefined' && typeof window.addEventListener === 'function';

const read = (): VisibleArea => {
  const area = window.visualViewport;
  if (!area) return { height: window.innerHeight, top: 0 };
  // Zoomed in with two fingers, less of the page is seen, but its room is the same. It stays where it is.
  const zoom = area.scale > 1.01 ? area.scale : 1;
  return { height: Math.round(area.height * zoom), top: zoom === 1 ? Math.round(area.offsetTop) : 0 };
};

/**
 * The part of the page that is really visible. On a phone the keyboard covers the page instead of
 * making it smaller, so a composer at the foot has to be placed inside this.
 */
export function useVisualViewport(active = true): VisibleArea | null {
  const [area, setArea] = useState<VisibleArea | null>(() => (active && canRead() ? read() : null));
  useEffect(() => {
    if (!active || !canRead()) {
      setArea(null);
      return;
    }
    const update = () =>
      setArea((prev) => {
        const next = read();
        return prev && prev.height === next.height && prev.top === next.top ? prev : next;
      });
    update();
    const target = window.visualViewport;
    window.addEventListener('resize', update);
    target?.addEventListener('resize', update);
    target?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      target?.removeEventListener('resize', update);
      target?.removeEventListener('scroll', update);
    };
  }, [active]);
  return area;
}
