/** The white edge a camera needs around a code, in squares. */
const EDGE = 4;

/** One path for the dark squares, with one rectangle for each run of them in a row. */
function path(rows: readonly string[]): string {
  return rows.flatMap((row, y) => [...row.matchAll(/1+/g)].map(({ 0: run, index }) => `M${index + EDGE} ${y + EDGE}h${run.length}v1h-${run.length}z`)).join('');
}

/** A QR code, drawn here so that it is sharp at any size. It stays dark on white in both themes, or cameras miss it. */
export function QrCode({ rows, label }: { rows: readonly string[]; label: string }) {
  const size = rows.length + EDGE * 2;
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges" className="block size-full">
      <rect width={size} height={size} fill="#FFFFFF" />
      <path d={path(rows)} fill="#12182A" />
    </svg>
  );
}
