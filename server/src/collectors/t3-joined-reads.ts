import { readersStopped } from '../adapters/t3-history.js';
import type { RuntimeConfig } from '../types.js';

/** The reader prints at most this many rows in one start. */
const MAX_ROWS = 1000;
/** Linux takes 128 KB in one argument. This leaves room for what is written around each query. */
const MAX_BYTES = 100_000;
/** After a start for several reads failed, these reads start a reader each for so many minutes, longer each time they fail again. */
const APART_MINUTES = [1, 10, 60];

export type Row = Record<string, unknown>;

interface Read {
  query: string;
  /** The columns of its answer. */
  columns: readonly string[];
  /** Its answer ends after this many rows. */
  maxRows: number;
  /** It says something of all the reads of its moment, so it is answered only when one start answers them all. */
  ofAll?: boolean;
}
type Waiting = Read & { answer: (rows: Row[] | null) => void };
/** Starts the reader for one query. Null when that failed. */
type Ask = (query: string, maxRows: number) => Promise<Row[] | null>;

const waiting = new WeakMap<RuntimeConfig, Waiting[]>();
/** Until when reads that failed in one start go apart, and how often they failed in a row, by the columns they ask for. */
const apart = new WeakMap<RuntimeConfig, Map<string, { until: number; failures: number }>>();

/**
 * The answer to a read that goes to T3's history with the others of the same moment, in one start of
 * the reader. A start is a program of its own, and costs more than most of what it is asked. Null when
 * the read has to go alone: nothing came with it, or the start for all of them failed, so that each
 * finds out for itself what is wrong.
 */
export function readTogether(config: RuntimeConfig, read: Read, ask: Ask): Promise<Row[] | null> {
  return new Promise((answer) => {
    const reads = waiting.get(config) ?? [];
    reads.push({ ...read, answer });
    if (reads.length > 1) return;
    waiting.set(config, reads);
    // Runs when every promise that can go on now has gone on, so all reads of this moment are here.
    queueMicrotask(() => process.nextTick(() => {
      waiting.delete(config);
      const groups = grouped(reads);
      for (const group of groups) void answerAll(config, group, ask, groups.length === 1);
    }));
  });
}

/** The reads in as few starts as their rows and their text allow. */
function grouped(reads: readonly Waiting[]): Waiting[][] {
  const groups: { reads: Waiting[]; rows: number; bytes: number }[] = [];
  for (const read of reads) {
    const bytes = Buffer.byteLength(read.query);
    let group = groups.find((one) => one.rows + read.maxRows <= MAX_ROWS && one.bytes + bytes <= MAX_BYTES);
    if (!group) groups.push(group = { reads: [], rows: 0, bytes: 0 });
    group.reads.push(read);
    group.rows += read.maxRows;
    group.bytes += bytes;
  }
  return groups.map((group) => group.reads);
}

async function answerAll(config: RuntimeConfig, reads: readonly Waiting[], ask: Ask, all: boolean): Promise<void> {
  let answers: Row[][] | null = null;
  const kind = reads.map(({ columns }) => columns.join()).join('; ');
  const failed = apart.get(config) ?? new Map<string, { until: number; failures: number }>();
  const { until, failures } = failed.get(kind) ?? { until: 0, failures: 0 };
  if (reads.length > 1 && performance.now() >= until) {
    const rows = await ask(joined(reads), MAX_ROWS);
    answers = rows && divided(rows, reads);
    if (answers) failed.delete(kind);
    else if (!readersStopped(config)) {
      const minutes = APART_MINUTES[Math.min(failures, APART_MINUTES.length - 1)];
      apart.set(config, failed.set(kind, { until: performance.now() + minutes * 60_000, failures: failures + 1 }));
      console.warn(`[t3] The history reader did not answer ${reads.length} questions in one start. It is asked each one alone for ${minutes} min.`);
    }
  }
  reads.forEach(({ answer, ofAll }, at) => answer(ofAll && !all ? null : answers?.[at] ?? null));
}

/** One query for all, whose rows say which read they answer. */
function joined(reads: readonly Read[]): string {
  const width = Math.max(...reads.map(({ columns }) => columns.length));
  return reads.map(({ query, columns, maxRows }, at) => {
    const cells = Array.from({ length: width }, (_, cell) => `${columns[cell] ?? 'NULL'} AS c${cell}`);
    return `SELECT ${at} AS read, ${cells.join(', ')} FROM (SELECT * FROM (\n${query}\n) LIMIT ${maxRows})`;
  }).join('\nUNION ALL\n');
}

/** Each read's own rows. Null when the reader answered something else than it was asked. */
function divided(rows: readonly Row[], reads: readonly Read[]): Row[][] | null {
  const answers = reads.map((): Row[] => []);
  for (const row of rows) {
    const at = row?.read;
    if (typeof at !== 'number' || !answers[at]) return null;
    answers[at].push(Object.fromEntries(reads[at].columns.map((name, cell) => [name, row[`c${cell}`] ?? null])));
  }
  return answers;
}
