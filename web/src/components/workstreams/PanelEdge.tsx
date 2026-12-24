import { useEffect, useRef, useState } from 'react';

/** What is typed in it has to have room, and the list beside it too. */
const [MIN, MAX] = [380, 720];
const STEP = 24;
const KEY = 'command-inbox-work-panel';
const within = (width: number) => Math.round(Math.max(MIN, Math.min(MAX, width)));

function kept(): number | null {
  try {
    const width = Number(localStorage.getItem(KEY));
    return width > 0 ? within(width) : null;
  } catch {
    return null;
  }
}

/** The width that the person gave the panel. Null while it goes by the window. */
export function usePanelWidth() {
  const [width, setWidth] = useState(kept);
  const keep = (next: number | null) => {
    setWidth(next);
    try {
      if (next === null) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(next));
    } catch {
      // A browser that keeps nothing starts with the usual width next time.
    }
  };
  return { width, setWidth, keep };
}

/** The edge of the panel. It can be pulled with the mouse or with the arrow keys, and two presses bring the usual width back. */
export function PanelEdge({ width, setWidth, keep }: ReturnType<typeof usePanelWidth>) {
  /** A pull, and how wide it has made the panel. The last move and the release can both come before the page is drawn again. */
  const pull = useRef<{ x: number; from: number; to: number | null } | null>(null);
  const now = (edge: Element) => edge.parentElement?.getBoundingClientRect().width ?? MIN;
  const ref = useRef<HTMLDivElement>(null);
  /** How wide the panel is, for somebody who hears it. Without a width of its own it goes by the window. */
  const [drawn, setDrawn] = useState<number>();
  useEffect(() => {
    const edge = ref.current;
    if (!edge?.parentElement || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(() => setDrawn(Math.round(now(edge))));
    seen.observe(edge.parentElement);
    return () => seen.disconnect();
  }, []);
  const letGo = () => {
    if (pull.current?.to) keep(pull.current.to);
    pull.current = null;
  };
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the panel"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={drawn ?? width ?? undefined}
      tabIndex={0}
      title="Pull to make it wider. Press twice for the usual width"
      className="work-edge"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pull.current = { x: event.clientX, from: now(event.currentTarget), to: null };
      }}
      onPointerMove={(event) => {
        if (!pull.current) return;
        pull.current.to = within(pull.current.from + pull.current.x - event.clientX);
        setWidth(pull.current.to);
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onDoubleClick={() => keep(null)}
      onKeyDown={(event) => {
        const by = event.key === 'ArrowLeft' ? STEP : event.key === 'ArrowRight' ? -STEP : 0;
        if (by === 0) return;
        event.preventDefault();
        event.stopPropagation();
        keep(within(now(event.currentTarget) + by));
      }}
    />
  );
}
