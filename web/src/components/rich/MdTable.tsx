import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useMemo,
  type ComponentProps,
  type ReactElement,
} from 'react';
import type { ExtraProps } from 'react-markdown';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { CopyAction } from './CopyAction';
import { detectNumericColumns, toDelimited, toMarkdownTable } from './csv';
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
import { childElements, hastText, type HastElement } from './hast';

export interface TableModel {
  header: string[];
  rows: string[][];
  numeric: boolean[];
  /** Source line of each body row, in order: how a rendered row finds its index. */
  bodyLines: number[];
}

const EMPTY_MODEL: TableModel = { header: [], rows: [], numeric: [], bodyLines: [] };

export function tableModelFromHast(table: HastElement): TableModel {
  const headRow = childElements(table, 'thead').flatMap((s) => childElements(s, 'tr'))[0];
  const bodyRows = childElements(table, 'tbody').flatMap((s) => childElements(s, 'tr'));
  const cellsOf = (row: HastElement) =>
    row.children
      .filter((c): c is HastElement => c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th'))
      .map((c) => hastText(c).trim());
  const header = headRow ? cellsOf(headRow) : [];
  const rows = bodyRows.map(cellsOf);
  const width = Math.max(header.length, ...rows.map((r) => r.length), 0);
  return {
    header,
    rows,
    numeric: detectNumericColumns(rows, width),
    bodyLines: bodyRows.map((r) => r.position?.start.line ?? -1),
  };
}

const MdTableContext = createContext<{
  numeric: boolean[];
  rowIndexByLine: Map<number, number>;
} | null>(null);

type CellExtras = { 'data-col'?: number };

/**
 * A Markdown table in the Fluid table: sticky header, numbers right-aligned in tabular
 * figures, sideways scroll for wide tables, and copy as CSV or Markdown.
 */
export function MdTable({ node, children }: ComponentProps<'table'> & ExtraProps) {
  const model = useMemo(() => (node ? tableModelFromHast(node) : EMPTY_MODEL), [node]);
  const ctx = useMemo(
    () => ({
      numeric: model.numeric,
      rowIndexByLine: new Map(model.bodyLines.map((line, i) => [line, i] as const)),
    }),
    [model]
  );
  const columns = Math.max(model.header.length, model.numeric.length);

  return (
    <figure data-md-table className={TABLE_FRAME}>
      <div className={TABLE_TOOLBAR}>
        <span className={TABLE_CAPTION}>
          {model.rows.length} {model.rows.length === 1 ? 'row' : 'rows'} · {columns}{' '}
          {columns === 1 ? 'column' : 'columns'}
        </span>
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1">
          <CopyAction label="Copy as CSV" getText={() => toDelimited(model.header, model.rows)} />
          <CopyAction
            label="Copy as Markdown"
            getText={() => toMarkdownTable(model.header, model.rows, model.numeric)}
          />
        </div>
      </div>
      <div className={TABLE_SCROLL}>
        <MdTableContext.Provider value={ctx}>
          <Table size="compact" style={{ minWidth: tableMinWidth(columns, model.numeric) }}>
            {children}
          </Table>
        </MdTableContext.Provider>
      </div>
    </figure>
  );
}

export function MdThead({ children }: ComponentProps<'thead'> & ExtraProps) {
  return <TableHeader>{children}</TableHeader>;
}

export function MdTbody({ children }: ComponentProps<'tbody'> & ExtraProps) {
  return <TableBody>{children}</TableBody>;
}

export function MdTr({ node, children }: ComponentProps<'tr'> & ExtraProps) {
  const ctx = useContext(MdTableContext);
  const line = node?.position?.start.line;
  const index = line !== undefined ? ctx?.rowIndexByLine.get(line) : undefined;
  let col = 0;
  const cells = Children.map(children, (child) =>
    isValidElement(child) ? cloneElement(child as ReactElement<CellExtras>, { 'data-col': col++ }) : child
  );
  return (
    // The header row rides above the body rows so its sticky cells cover what scrolls under.
    <TableRow index={index} className={index === undefined ? 'z-20' : undefined}>
      {cells}
    </TableRow>
  );
}

function useNumericColumn(col: number | undefined): boolean {
  const ctx = useContext(MdTableContext);
  return col !== undefined && Boolean(ctx?.numeric[col]);
}

export function MdTh({ children, style, 'data-col': col }: ComponentProps<'th'> & ExtraProps & CellExtras) {
  const numeric = useNumericColumn(col);
  return (
    <TableHead
      scope="col"
      style={style}
      className={cn(TABLE_STICKY_HEAD, numeric && !style?.textAlign && 'text-right')}
    >
      {children}
    </TableHead>
  );
}

export function MdTd({ children, style, 'data-col': col }: ComponentProps<'td'> & ExtraProps & CellExtras) {
  const numeric = useNumericColumn(col);
  return (
    <TableCell
      style={style}
      data-numeric={numeric || undefined}
      className={cn(TABLE_CELL, numeric && TABLE_CELL_NUMERIC, numeric && !style?.textAlign && 'text-right')}
    >
      {children}
    </TableCell>
  );
}
