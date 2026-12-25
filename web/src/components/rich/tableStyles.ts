/** Class strings the Markdown table and the CSV table share, so the two read as one component. */

/** The bordered frame around a table and its toolbar. */
export const TABLE_FRAME =
  'not-typeset overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]';

/** The toolbar row above the scroll area. */
export const TABLE_TOOLBAR =
  'flex min-h-9 pointer-coarse:min-h-11 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--hairline)] py-1 pr-1 pl-3';

/** Small mono caption: row and column counts, page ranges. */
export const TABLE_CAPTION = 'font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]';

/** The scroll area. Wide tables scroll sideways inside it, long ones scroll under the header. */
export const TABLE_SCROLL = 'max-h-[460px] overflow-auto overscroll-x-contain';

/** A header cell that stays put while rows scroll under it. */
export const TABLE_STICKY_HEAD =
  'sticky top-0 z-20 bg-[var(--surface)] whitespace-nowrap shadow-[inset_0_-1px_0_var(--hairline-strong)]';

/** A body cell. Text wraps at a readable measure; numbers stay on one line. */
export const TABLE_CELL = 'max-w-[44ch] align-top text-[var(--ink-secondary)]';

export const TABLE_CELL_NUMERIC = 'font-mono tabular-nums whitespace-nowrap';

/** Width that lets a table breathe: about 128px a column, less for one of numbers, capped so it never grows absurd. */
export const tableMinWidth = (columns: number, numeric: readonly boolean[] = []): number =>
  Math.min(Math.max(columns, 1) * 128 - numeric.filter(Boolean).length * 44, 1600);
