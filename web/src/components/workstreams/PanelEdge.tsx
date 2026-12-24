import { useRef, useState } from 'react';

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
  const from = useRef<{ x: number; width: number } | null>(null);
  const now = (edge: Element) => edge.parentElement?.getBoundingClientRect().width ?? MIN;
  const letGo = () => {
    if (from.current && width !== null) keep(width);
    from.current = null;
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the panel"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={width ?? undefined}
      tabIndex={0}
      title="Pull to make it wider. Press twice for the usual width"
      className="work-edge"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, width: now(event.currentTarget) };
      }}
      onPointerMove={(event) => {
        if (from.current) setWidth(within(from.current.width + from.current.x - event.clientX));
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
