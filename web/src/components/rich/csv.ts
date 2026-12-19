/** Delimiters the sniffer considers, in tie-break order. */
const CANDIDATE_DELIMITERS = [',', '\t', ';', '|'] as const;

export type Delimiter = (typeof CANDIDATE_DELIMITERS)[number];

export const MAX_CSV_ROWS = 20_000;
export const MAX_CSV_COLS = 200;

export interface ParsedTable {
  delimiter: Delimiter;
  header: string[];
  rows: string[][];
  /** True for a column whose every filled cell reads as a number. */
  numeric: boolean[];
  /** Total data rows present before capping at MAX_CSV_ROWS. */
  totalRows?: number;
  truncated?: boolean;
  /** Total columns observed before capping at MAX_CSV_COLS. */
  totalCols?: number;
  truncatedCols?: boolean;
}

/**
 * Split delimited text into records per RFC 4180: quoted fields may hold the delimiter, line
 * breaks and doubled quotes; records end on LF, CRLF or a bare CR. A quote that opens mid-field
 * is kept as a literal character, which is what spreadsheets do with sloppy exports.
 */
function parseRecordsBounded(
  text: string,
  delimiter: string,
  maxRecords: number,
  maxCols = Number.POSITIVE_INFINITY
): { records: string[][]; totalRecords: number; maxObservedCols: number } {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStart = true;
  let totalRecords = 0;
  let hasContentInCurrent = false;
  let currentCols = 0;
  let maxObservedCols = 0;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const canCaptureField = () => records.length < maxRecords && currentCols < maxCols;

  const endField = () => {
    if (canCaptureField()) {
      record.push(field);
    }
    currentCols++;
    if (field.length > 0 || currentCols > 1) hasContentInCurrent = true;
    field = '';
    fieldStart = true;
  };
  const endRecord = () => {
    const collecting = records.length < maxRecords;
    if (collecting) {
      endField();
      if (!(currentCols === 1 && record.length === 1 && record[0] === '')) {
        records.push(record);
        totalRecords++;
        if (currentCols > maxObservedCols) maxObservedCols = currentCols;
      }
      record = [];
    } else {
      if (hasContentInCurrent || field.length > 0) {
        totalRecords++;
      }
      field = '';
      fieldStart = true;
    }
    currentCols = 0;
    hasContentInCurrent = false;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          if (canCaptureField()) field += '"';
          hasContentInCurrent = true;
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (canCaptureField()) field += ch;
        hasContentInCurrent = true;
      }
      continue;
    }
    if (ch === '"' && fieldStart) {
      inQuotes = true;
      fieldStart = false;
    } else if (ch === delimiter) {
      if (records.length < maxRecords) {
        endField();
      } else {
        hasContentInCurrent = true;
        fieldStart = true;
      }
    } else if (ch === '\n') {
      endRecord();
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      endRecord();
    } else {
      if (canCaptureField()) field += ch;
      hasContentInCurrent = true;
      fieldStart = false;
    }
  }
  if (hasContentInCurrent || field.length > 0 || record.length > 0 || inQuotes) endRecord();
  return { records, totalRecords, maxObservedCols };
}

export function parseRecords(text: string, delimiter: string): string[][] {
  return parseRecordsBounded(text, delimiter, Number.POSITIVE_INFINITY).records;
}

/**
 * Pick the delimiter that splits the first lines into the most columns with the same count on
 * every line. Counting happens after parsing, so a comma inside quotes never votes.
 */
export function sniffDelimiter(text: string, sampleLines = 12): Delimiter {
  let best: Delimiter = ',';
  let bestScore = -1;
  for (const candidate of CANDIDATE_DELIMITERS) {
    const sample = parseRecordsBounded(text, candidate, sampleLines, MAX_CSV_COLS).records;
    if (sample.length === 0) continue;
    const width = sample[0].length;
    if (width < 2) continue;
    const consistent = sample.filter((r) => r.length === width).length / sample.length;
    const score = consistent * 1000 + width;
    if (consistent >= 0.8 && score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

const NUMERIC_RE = /^[-+]?[$€£¥₹]?\(?[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?\)?\s?(?:%|[kKmMbB])?$/;

/** A cell that reads as a number: digits with optional sign, grouping, currency, percent. */
export function isNumericLike(value: string): boolean {
  const v = value.trim();
  if (!v || !/\d/.test(v)) return false;
  return NUMERIC_RE.test(v);
}

/** Numeric value of a cell for sorting. Parentheses mean negative, as in accounts. */
export function toNumber(value: string): number {
  const v = value.trim();
  const negative = /^\(.*\)$/.test(v) || /^-/.test(v.replace(/^[$€£¥₹]/, ''));
  const digits = v.replace(/[^0-9.]/g, '');
  const n = Number.parseFloat(digits);
  if (!Number.isFinite(n)) return Number.NaN;
  const scale = /[kK]$/.test(v) ? 1e3 : /[mM]$/.test(v) ? 1e6 : /[bB]$/.test(v) ? 1e9 : 1;
  return (negative ? -n : n) * scale;
}

export function detectNumericColumns(rows: string[][], width: number): boolean[] {
  const numeric: boolean[] = [];
  for (let c = 0; c < width; c++) {
    let filled = 0;
    let ok = true;
    for (const row of rows) {
      const cell = (row[c] ?? '').trim();
      if (!cell) continue;
      filled++;
      if (!isNumericLike(cell)) {
        ok = false;
        break;
      }
    }
    numeric.push(ok && filled > 0);
  }
  return numeric;
}

/** Parse delimited text into a header row, body rows padded to one width, and column kinds. */
export function parseDelimited(text: string, forced?: Delimiter): ParsedTable {
  const delimiter = forced ?? sniffDelimiter(text);
  const { records: boundedRecords, totalRecords, maxObservedCols } = parseRecordsBounded(
    text,
    delimiter,
    MAX_CSV_ROWS + 1,
    MAX_CSV_COLS
  );
  if (boundedRecords.length === 0) {
    return {
      delimiter,
      header: [],
      rows: [],
      numeric: [],
      totalRows: 0,
      truncated: false,
      totalCols: 0,
      truncatedCols: false,
    };
  }

  const totalRows = Math.max(0, totalRecords - 1);
  const truncated = totalRows > MAX_CSV_ROWS;

  const observedCols = maxObservedCols;
  const truncatedCols = observedCols > MAX_CSV_COLS;
  const width = Math.min(observedCols, MAX_CSV_COLS);

  const normalizeRow = (r: string[]): string[] => {
    if (r.length === width) return r;
    if (r.length > width) return r.slice(0, width);
    const padded = r.slice();
    while (padded.length < width) padded.push('');
    return padded;
  };

  const header = normalizeRow(boundedRecords[0]).map((h, i) => h.trim() || `Column ${i + 1}`);
  const rows = boundedRecords.slice(1).map(normalizeRow);
  return {
    delimiter,
    header,
    rows,
    numeric: detectNumericColumns(rows, width),
    totalRows,
    truncated,
    totalCols: observedCols,
    truncatedCols,
  };
}

function escapeField(value: string, delimiter: string): string {
  return /["\r\n]/.test(value) || value.includes(delimiter) || /^\s|\s$/.test(value)
    ? `"${value.replace(/"/g, '""')}"`
    : value;
}

export function toDelimited(header: string[], rows: string[][], delimiter = ','): string {
  return [header, ...rows]
    .map((r) => r.map((cell) => escapeField(cell ?? '', delimiter)).join(delimiter))
    .join('\n');
}

export function toMarkdownTable(header: string[], rows: string[][], numeric: boolean[] = []): string {
  const cell = (value: string) => (value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
  const line = (cells: string[]) => `| ${cells.map(cell).join(' | ')} |`;
  const rule = `| ${header.map((_, i) => (numeric[i] ? '---:' : '---')).join(' | ')} |`;
  return [line(header), rule, ...rows.map(line)].join('\n');
}

export type SortDirection = 'asc' | 'desc' | null;

/** Header click cycle: unsorted, ascending, descending, unsorted. */
export function nextSortDirection(current: SortDirection): SortDirection {
  return current === null ? 'asc' : current === 'asc' ? 'desc' : null;
}

/** Stable sort by one column. Empty cells always sink to the bottom. */
export function sortRows(
  rows: string[][],
  column: number,
  direction: SortDirection,
  numeric: boolean
): string[][] {
  if (direction === null) return rows;
  const sign = direction === 'asc' ? 1 : -1;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const av = (a.row[column] ?? '').trim();
      const bv = (b.row[column] ?? '').trim();
      if (!av && !bv) return a.index - b.index;
      if (!av) return 1;
      if (!bv) return -1;
      const cmp = numeric ? toNumber(av) - toNumber(bv) : collator.compare(av, bv);
      return cmp !== 0 && Number.isFinite(cmp) ? cmp * sign : a.index - b.index;
    })
    .map((entry) => entry.row);
}

export function filterRows(rows: string[][], query: string): string[][] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(q)));
}
