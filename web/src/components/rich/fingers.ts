/** Where a picture stands on its stage: its size, 1 is fitted, and its place from the middle. */
export interface View {
  scale: number;
  x: number;
  y: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The middle of one or two fingers, and how far they are apart. One finger is never apart from itself. */
export function grip(fingers: Iterable<Point>): Point & { apart: number } {
  const [a, b = a] = fingers;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: a === b ? 1 : Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}

/** The view after the fingers moved. What was between them stays between them, and one finger only moves it. */
export function follow(view: View, from: ReturnType<typeof grip>, to: ReturnType<typeof grip>, maxScale: number): View {
  const scale = Math.min(Math.max(view.scale * (to.apart / from.apart), 1), maxScale);
  const grown = scale / view.scale;
  return { scale, x: to.x - (from.x - view.x) * grown, y: to.y - (from.y - view.y) * grown };
}

/** What a swipe over a fitted picture asks for. A short one, or one that goes up, asks for nothing. */
export function swiped({ x, y }: Point): 'next' | 'previous' | 'close' | null {
  if (y > 90 && y > Math.abs(x)) return 'close';
  if (Math.abs(x) > 60 && Math.abs(x) > Math.abs(y)) return x < 0 ? 'next' : 'previous';
  return null;
}
