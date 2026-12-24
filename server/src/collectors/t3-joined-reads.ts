import type { RuntimeConfig } from '../types.js';

/** The reader prints at most this many rows in one start. */
const MAX_ROWS = 1000;
/** Linux takes 128 KB in one argument. This leaves room for what is written around each query. */
const MAX_BYTES = 100_000;
/** After a start for several reads failed, each read starts its own reader for this long. */
const APART_MS = 10 * 60_000;

export type Row = Record<string, unknown>;

interface Read {
  query: string;
  /** The columns of its answer. */
  columns: readonly string[];
  /** Its answer ends after this many rows. */
  maxRows: number;
}
type Waiting = Read & { answer: (rows: Row[] | null) => void };
/** Starts the reader for one query. Null when that failed. */
type Ask = (query: string, maxRows: number) => Promise<Row[] | null>;

const waiting = new WeakMap<RuntimeConfig, Waiting[]>();
const apartUntil = new WeakMap<RuntimeConfig, number>();

/**
 * The answer to a read that goes to T3's history with the others of the same moment, in one start of
 * the reader. A start is a program of its own, and costs more than most of what it is asked. Null when
 * the read has to go alone: nothing came with it, or the start for all of them failed, so that each
 * finds out for itself what is wrong.
 */
export function readTogether(config: RuntimeConfig, read: Read, ask: Ask): Promise<Row[] | null> {
  if (performance.now() < (apartUntil.get(config) ?? 0)) return Promise.resolve(null);
  return new Promise((answer) => {
    const reads = waiting.get(config) ?? [];
    reads.push({ ...read, answer });
    if (reads.length > 1) return;
    waiting.set(config, reads);
    // Runs when every promise that can go on now has gone on, so all reads of this moment are here.
    queueMicrotask(() => process.nextTick(() => {
      waiting.delete(config);
      for (const group of grouped(reads)) void answerAll(config, group, ask);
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

async function answerAll(config: RuntimeConfig, reads: readonly Waiting[], ask: Ask): Promise<void> {
  let answers: Row[][] | null = null;
  if (reads.length > 1) {
    const rows = await ask(joined(reads), MAX_ROWS);
    answers = rows && divided(rows, reads);
    if (!answers) apartUntil.set(config, performance.now() + APART_MS);
  }
  reads.forEach(({ answer }, at) => answer(answers?.[at] ?? null));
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
