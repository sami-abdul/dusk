import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Download, RotateCw, Search } from 'lucide-react';
import { InlineMediaSkeleton } from '@/components/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsItem } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { cn } from '@/lib/utils';
import { CodeFrame } from './CodeFrame';
import { CopyAction } from './CopyAction';
import {
  filterRows,
  nextSortDirection,
  parseDelimited,
  sortRows,
  toDelimited,
  type SortDirection,
} from './csv';
import {
  TABLE_CAPTION,
  TABLE_CELL,
  TABLE_CELL_NUMERIC,
  TABLE_FRAME,
  TABLE_SCROLL,
  TABLE_STICKY_HEAD,
  TABLE_TOOLBAR,
  tableMinWidth,
} from './tableStyles';
import { fileNameOf } from './text';

export const CSV_PAGE_SIZE = 50;

type Source =
  | { status: 'ready'; text: string }
  | { status: 'loading' }
  | { status: 'error'; message: string };

function useTableText(text: string | undefined, path: string | undefined, retryNonce: number): Source {
  const [loaded, setLoaded] = useState<Source>({ status: 'loading' });
  useEffect(() => {
    if (text !== undefined || !path) return;
    const controller = new AbortController();
    setLoaded({ status: 'loading' });
    api
      .getMediaText(path, controller.signal)
      .then((res) => setLoaded({ status: 'ready', text: res.content }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded({ status: 'error', message: err instanceof Error ? err.message : 'Could not read the file' });
      });
    return () => controller.abort();
  }, [text, path, retryNonce]);
  if (text !== undefined) return { status: 'ready', text };
  if (!path) return { status: 'error', message: 'Nothing to show' };
  return loaded;
}

/**
 * Delimited data as a table: the delimiter is detected, the first row is the header, columns
 * sort in three states, rows filter by a search, and long files page fifty rows at a time.
 * `Raw` shows the text as it was written. Copy takes the rows as filtered and sorted;
 * Download takes the original text.
 */
export default function CsvTable({
  text,
  path,
  lang,
  name,
}: {
  /** The delimited text, when the message carried it in a fenced block. */
  text?: string;
  /** A local file to read through the media route instead. */
  path?: string;
  lang?: string | null;
  name?: string;
}) {
  const [retryNonce, setRetryNonce] = useState(0);
  const source = useTableText(text, path, retryNonce);
  const retry = () => setRetryNonce((n) => n + 1);
  useAgainWhenBack(source.status === 'error', retry);
  const raw = source.status === 'ready' ? source.text : '';
  const isTsv = (lang ?? '').toLowerCase() === 'tsv' || /\.tsv$/i.test(path ?? '');
  const table = useMemo(() => parseDelimited(raw, isTsv ? '\t' : undefined), [raw, isTsv]);

  const [mode, setMode] = useState(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ column: number; direction: SortDirection }>({ column: -1, direction: null });
  const [page, setPage] = useState(0);

  const visible = useMemo(() => {
    const filtered = filterRows(table.rows, query);
    return sort.direction === null || sort.column < 0
      ? filtered
      : sortRows(filtered, sort.column, sort.direction, Boolean(table.numeric[sort.column]));
  }, [table, query, sort]);

  const pageCount = Math.max(1, Math.ceil(visible.length / CSV_PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = visible.slice(safePage * CSV_PAGE_SIZE, (safePage + 1) * CSV_PAGE_SIZE);
  const columns = table.header.length;
  const label = name ?? (path ? fileNameOf(path) : isTsv ? 'TSV' : 'CSV');
  const fileName = path ? fileNameOf(path) : `table.${isTsv ? 'tsv' : 'csv'}`;

  const toggleSort = (column: number) => {
    setPage(0);
    setSort((current) => {
      const direction = nextSortDirection(current.column === column ? current.direction : null);
      return direction === null ? { column: -1, direction: null } : { column, direction };
    });
  };

  const download = () => {
    const blob = new Blob([raw], { type: isTsv ? 'text/tab-separated-values' : 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (source.status === 'loading') {
    return (
      <figure data-csv-table="loading" className={TABLE_FRAME} aria-busy="true">
        <InlineMediaSkeleton variant="table" label={label} />
      </figure>
    );
  }

  if (source.status === 'error') {
    return (
      <figure data-csv-table="error" className={TABLE_FRAME}>
        <div className="flex flex-wrap items-start justify-between gap-2.5 px-3 py-2.5 text-[12.5px] text-[var(--ink-secondary)]">
          <div className="min-w-0 flex-1">
            <span className="text-[var(--ink)]">Could not open this table.</span> {source.message}
            {path && <code className="mt-1 block font-mono text-[11px] break-all text-[var(--ink-tertiary)]">{path}</code>}
          </div>
          {path && (
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leadingIcon={RotateCw}
              data-retry-csv
              onClick={retry}
            >
              Retry
            </Button>
          )}
        </div>
      </figure>
    );
  }

  const first = visible.length === 0 ? 0 : safePage * CSV_PAGE_SIZE + 1;
  const last = Math.min(visible.length, (safePage + 1) * CSV_PAGE_SIZE);

  return (
    <figure data-csv-table="ready" data-csv-rows={table.rows.length} className={TABLE_FRAME}>
      <div className={TABLE_TOOLBAR}>
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <span className="min-w-0 truncate font-mono text-[11px] text-[var(--ink-secondary)]" title={path ?? label}>
            {label}
          </span>
          <span className={cn(TABLE_CAPTION, 'shrink-0')}>
            {query.trim() ? `${visible.length} of ${table.rows.length}` : table.rows.length}{' '}
            {table.rows.length === 1 ? 'row' : 'rows'}
            {table.truncated && typeof table.totalRows === 'number'
              ? ` (showing first ${table.rows.length.toLocaleString()} of ${table.totalRows.toLocaleString()})`
              : ''}
            {' · '}
            {columns} {columns === 1 ? 'column' : 'columns'}
            {table.truncatedCols && typeof table.totalCols === 'number'
              ? ` (first ${columns} of ${table.totalCols})`
              : ''}
          </span>
        </div>
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1">
          {mode === 0 && (
            <label className="flex h-7 items-center gap-1.5 rounded-md border border-[var(--hairline-strong)] bg-[var(--surface)] px-2 focus-within:border-[var(--brand)]">
              <Search className="size-3.5 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={1.5} aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
                placeholder="Search rows"
                aria-label="Search rows"
                className="w-[112px] bg-transparent text-[12px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] [&::-webkit-search-cancel-button]:hidden"
              />
            </label>
          )}
          <Tabs size="compact" selectedIndex={mode} onSelect={setMode} aria-label="Table or raw text">
            <TabsItem index={0} label="Table" />
            <TabsItem index={1} label="Raw" />
          </Tabs>
          <CopyAction
            label="Copy"
            getText={() => (mode === 1 ? raw : toDelimited(table.header, visible, table.delimiter))}
          />
          <Button type="button" variant="ghost" size="compact" leadingIcon={Download} onClick={download} className="px-2">
            Download
          </Button>
        </div>
      </div>

      {mode === 1 ? (
        <div className="p-2">
          <CodeFrame code={raw.replace(/\n$/, '')} lang={isTsv ? 'tsv' : 'csv'} maxHeight={420} />
        </div>
      ) : (
        <>
          <div className={TABLE_SCROLL}>
            <Table size="compact" style={{ minWidth: tableMinWidth(columns, table.numeric) }}>
              <TableHeader>
                <TableRow className="z-20">
                  {table.header.map((heading, column) => {
                    const direction = sort.column === column ? sort.direction : null;
                    const numeric = Boolean(table.numeric[column]);
                    const Icon = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ChevronsUpDown;
                    return (
                      <TableHead
                        key={column}
                        scope="col"
                        hoverIndex={column}
                        aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}
                        className={cn(TABLE_STICKY_HEAD, 'p-0')}
                      >
                        <button
                          type="button"
                          onClick={() => toggleSort(column)}
                          title={`Sort by ${heading}`}
                          className={cn(
                            'flex w-full cursor-pointer items-center gap-1 px-2.5 py-(--table-cell-py) text-left outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-inset',
                            numeric && 'flex-row-reverse text-right'
                          )}
                        >
                          <span className="min-w-0 truncate">{heading}</span>
                          <Icon
                            className={cn('size-3 shrink-0', direction ? 'text-[var(--brand-ink)]' : 'text-[var(--ink-tertiary)]')}
                            strokeWidth={1.75}
                            aria-hidden
                          />
                        </button>
                      </TableHead>
                    );
                  })}
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.length === 0 ? (
                  <TableEmpty
                    columns={Math.max(columns, 1)}
                    rows={3}
                    title={table.rows.length === 0 ? 'No rows' : 'No rows match'}
                    description={table.rows.length === 0 ? 'The file has a header and nothing under it.' : 'Clear the search to see every row.'}
                  />
                ) : (
                  pageRows.map((row, i) => (
                    <TableRow key={`${safePage}-${i}`} index={i}>
                      {row.map((cell, column) => {
                        const numeric = Boolean(table.numeric[column]);
                        return (
                          <TableCell
                            key={column}
                            data-numeric={numeric || undefined}
                            className={cn(TABLE_CELL, numeric && TABLE_CELL_NUMERIC, numeric && 'text-right')}
                          >
                            {cell}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
          {visible.length > CSV_PAGE_SIZE && (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--hairline)] py-1 pr-1 pl-3">
              <span data-csv-range className={TABLE_CAPTION}>
                {first} to {last} of {visible.length}
              </span>
              <div className="flex items-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-compact"
                  aria-label="Previous page"
                  disabled={safePage === 0}
                  onClick={() => setPage(safePage - 1)}
                >
                  <ChevronLeft strokeWidth={1.5} />
                </Button>
                <span className={cn(TABLE_CAPTION, 'px-1')}>
                  {safePage + 1} / {pageCount}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-compact"
                  aria-label="Next page"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => setPage(safePage + 1)}
                >
                  <ChevronRight strokeWidth={1.5} />
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </figure>
  );
}
