/** Helpers for the Dusk Mobile pairing code. */

export const QR_QUIET_ZONE = 4;

/**
 * One SVG path for the dark modules, a run of modules per rectangle. The server sends the rows
 * as strings of 1 and 0; the four-module quiet zone is added here.
 */
export function qrPath(modules: readonly string[], quiet = QR_QUIET_ZONE): string {
  let d = '';
  modules.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== '1') {
        x += 1;
        continue;
      }
      let end = x;
      while (end < row.length && row[end] === '1') end += 1;
      d += `M${x + quiet} ${y + quiet}h${end - x}v1h-${end - x}z`;
      x = end;
    }
  });
  return d;
}

/** Seconds left as m:ss, never negative. */
export function formatCountdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A time input's value as HH:MM, or null when it is not a full time yet. */
export function clockValue(value: string): string | null {
  const hhmm = value.slice(0, 5);
  return CLOCK_TIME.test(hhmm) ? hhmm : null;
}
