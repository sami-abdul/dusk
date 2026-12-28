import { useEffect, useRef } from 'react';
import { isInsideT3 } from '@/lib/inside-t3';

/**
 * Layers the back gesture closes one at a time instead of leaving the app. Every open layer has one
 * entry in the browser's history, and the entry's own number says how many layers stand below it.
 * The number survives a reload, so entries left over from before one are found and taken away.
 */

/** What lies on what, from below. The back gesture closes the highest first. */
export const BACK = { view: 0, detail: 1, about: 2, setup: 3, window: 4, menu: 5, picture: 6 } as const;

/** What the layers need of the browser's history. */
export interface HistoryPort {
  /** The number on the current entry, 0 when it has none. */
  depth: () => number;
  push: (depth: number) => void;
  /** Moves back. The browser reports it later, and `moved` is called then. */
  go: (delta: number) => void;
}

interface Layer {
  /** A higher layer lies on a lower one, whichever opened first. */
  level: number;
  /** `false` says that the layer stays open for now, so it keeps its place. */
  onBack: (instant: boolean) => unknown;
}

/** A browser that does not report a move back would keep every later layer without an entry. */
const GIVE_UP_MS = 1_000;

export function createBackLayers(port: HistoryPort) {
  const layers: Layer[] = [];
  let planned = false;
  /** Set while the history moves back because a layer closed on the page. */
  let travelling: ReturnType<typeof setTimeout> | null = null;

  const settle = () => {
    planned = false;
    if (travelling !== null) return;
    const at = port.depth();
    for (let depth = at + 1; depth <= layers.length; depth += 1) port.push(depth);
    if (at <= layers.length) return;
    travelling = setTimeout(() => {
      travelling = null;
    }, GIVE_UP_MS);
    port.go(layers.length - at);
  };
  // One pass per commit: a layer that makes room for another keeps its entry
  const plan = () => {
    if (planned) return;
    planned = true;
    queueMicrotask(settle);
  };

  return {
    add(level: number, onBack: Layer['onBack']): () => void {
      const layer: Layer = { level, onBack };
      const above = layers.findIndex((other) => other.level > level);
      layers.splice(above < 0 ? layers.length : above, 0, layer);
      plan();
      return () => {
        const at = layers.indexOf(layer);
        if (at < 0) return;
        layers.splice(at, 1);
        plan();
      };
    },
    /** The history moved: by the back gesture, or because a layer closed on the page. */
    moved(instant: boolean): void {
      if (travelling !== null) {
        clearTimeout(travelling);
        travelling = null;
      } else {
        const left = layers.splice(port.depth());
        while (left.length > 0 && left[left.length - 1].onBack(instant) !== false) left.pop();
        // One that stays open keeps what lies under it too. The next pass gives them their entries again.
        layers.push(...left);
      }
      plan();
    },
  };
}

let shared: ReturnType<typeof createBackLayers> | null = null;
function sharedLayers() {
  if (shared) return shared;
  const layers = createBackLayers({
    depth: () => Number((window.history.state as { uiLayer?: unknown } | null)?.uiLayer) || 0,
    push: (depth) => window.history.pushState({ ...(window.history.state as object | null), uiLayer: depth }, ''),
    go: (delta) => window.history.go(delta),
  });
  window.addEventListener('popstate', (event) =>
    // Safari and Chrome slide the page themselves during the gesture. A second slide would repeat it.
    layers.moved(Boolean((event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition))
  );
  shared = layers;
  return layers;
}

/**
 * While `open`, the back gesture calls `onBack` in place of leaving the page. `instant` says that
 * the browser already moved the page, so closing needs no motion of its own. `onBack` returns `false`
 * when it cannot close now, as while something is being saved. In T3's window there is no such entry: a frame shares
 * the history of the window around it, so taking one away would lead T3 itself off the page.
 */
export function useBackLayer(level: number, open: boolean, onBack: (instant: boolean) => unknown): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.history?.pushState || isInsideT3()) return;
    return sharedLayers().add(level, (instant) => latest.current(instant));
  }, [level, open]);
}
