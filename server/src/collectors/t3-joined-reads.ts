import { readersStopped } from '../adapters/t3-history.js';
import type { RuntimeConfig } from '../types.js';

/** The reader prints at most this many rows in one start. */
const MAX_ROWS = 1000;
/** Linux takes 128 KB in one argument. This leaves room for what is written around each query. */
const MAX_BYTES = 100_000;
/** After a start for several reads failed, these reads start a reader each for so many minutes, longer each time they fail again. */
const APART_MINUTES = [1, 10, 60];
/** Reads that ran out of time in one start go in one again once their two starts take less than this together. */
const QUICK_MS = 5_000;
/** After so many starts of one moment ran out of time, nothing more is asked for it. */
const MAX_LATE = 2;

export type Row = Record<string, unknown>;

/** What a read of T3's history brought. */
export interface T3Answer<T = Row> {
  rows: T[];
  error: string | null;
  stderr: string;
  /** It failed because the reader ran out of time. */
  late?: boolean;
}
/** The answer to a read whose start ran out of time. */
export const outOfTime = (): T3Answer<never> => ({ rows: [], error: 't3-history sql timed out', stderr: '', late: true });

interface Question {
  query: string;
  /** The columns of its answer. */
  columns: readonly string[];
  /** Its answer ends after this many rows. */
  maxRows: number;
}
interface Read extends Question {
  /** It says something of all the reads of its moment, so its answer is never newer than any of theirs. */
  ofAll?: boolean;
  /** It takes the rows the others leave of a start, and goes alone when its answer does not fit there. */
  rest?: boolean;
}
type Waiting = Read & { answer: (answer: T3Answer | null) => void };
/** Starts the reader for one query. */
type Ask = (query: string, maxRows: number) => Promise<T3Answer>;

const waiting = new WeakMap<RuntimeConfig, Waiting[]>();
/** Until when reads that failed in one start go apart, and how often they failed in a row, by the columns they ask for. */
const apart = new WeakMap<RuntimeConfig, Map<string, { until: number; failures: number }>>();
/** The reads that ran out of time in one start and go in two, by the columns they ask for. */
const halved = new WeakMap<RuntimeConfig, Set<string>>();

/**
 * The answer to a read that goes to T3's history with the others of the same moment, in one start of
 * the reader. A start is a program of its own, and costs more than most of what it is asked. Null when
 * the read has to go alone: nothing came with it, or the start for all of them failed, so that each
 * finds out for itself what is wrong. A read that ran out of time gets that as its answer. It does not
 * go alone, since a computer too busy for one start has no time for more of them.
 */
export function readTogether(config: RuntimeConfig, read: Read, ask: Ask): Promise<T3Answer | null> {
  return new Promise((answer) => {
    const reads = waiting.get(config) ?? [];
    reads.push({ ...read, answer });
    if (reads.length > 1) return;
    waiting.set(config, reads);
    // Runs when every promise that can go on now has gone on, so all reads of this moment are here.
    queueMicrotask(() => process.nextTick(() => {
      waiting.delete(config);
      const place = ({ ofAll, rest }: Read) => (ofAll ? 0 : rest ? 2 : 1);
      const groups = grouped(reads.sort((a, b) => place(a) - place(b)));
      for (const group of groups) {
        // Several starts at once look at several moments, and nothing speaks of all of them.
        for (const read of group) if (read.ofAll && groups.length > 1) read.answer(null);
        if (group.length > 1) void answerAll(config, group, ask, { late: 0 });
        else group[0].answer(null);
      }
    }));
  });
}

/** The reads in as few starts as their rows and their text allow. */
function grouped(reads: readonly Waiting[]): Waiting[][] {
  const groups: { reads: Waiting[]; rows: number; bytes: number }[] = [];
  for (const read of reads) {
    const bytes = Buffer.byteLength(read.query);
    const rows = read.rest ? 0 : read.maxRows;
    let group = groups.find((one) => one.rows + rows <= MAX_ROWS && one.bytes + bytes <= MAX_BYTES);
    if (!group) groups.push(group = { reads: [], rows: 0, bytes: 0 });
    group.reads.push(read);
    group.rows += rows;
    group.bytes += bytes;
  }
  return groups.map((group) => group.reads);
}

/**
 * Answers the reads of one group in one start, and says whether all of them were answered. When they
 * run out of time there, they go in two starts, one after the other, and so do reads like them until
 * both starts together are quick. `moment` counts the starts of this group that ran out of time.
 */
async function answerAll(config: RuntimeConfig, reads: readonly Waiting[], ask: Ask, moment: { late: number }): Promise<boolean> {
  const answerEach = (answer: () => T3Answer | null) => {
    for (const read of reads) read.answer(answer());
    return false;
  };
  if (moment.late >= MAX_LATE) return answerEach(outOfTime);
  if (reads.length === 1) {
    const [{ query, maxRows, answer }] = reads;
    const own = await ask(query, maxRows);
    if (own.late) moment.late += 1;
    answer(own);
    return own.error === null;
  }
  const kind = reads.map(({ columns }) => columns.join()).join('; ');
  const failed = apart.get(config) ?? new Map<string, { until: number; failures: number }>();
  const { until, failures } = failed.get(kind) ?? { until: 0, failures: 0 };
  if (performance.now() < until) return answerEach(() => null);
  const inTwo = halved.get(config) ?? new Set<string>();
  if (!inTwo.has(kind)) {
    const { rows, error, late } = await ask(joined(reads), MAX_ROWS);
    const answers = error === null ? divided(rows, reads) : null;
    if (answers) {
      failed.delete(kind);
      // The reads that take what is left come last, so a full answer is cut in one of them.
      const full = rows.length >= MAX_ROWS;
      reads.forEach(({ answer, rest }, at) => answer(rest && full ? null : { rows: answers[at], error: null, stderr: '' }));
      return true;
    }
    if (readersStopped(config)) return answerEach(() => null);
    if (!late) {
      const minutes = APART_MINUTES[Math.min(failures, APART_MINUTES.length - 1)];
      apart.set(config, failed.set(kind, { until: performance.now() + minutes * 60_000, failures: failures + 1 }));
      console.warn(`[t3] The history reader did not answer ${reads.length} questions in one start. It is asked each one alone for ${minutes} min.`);
      return answerEach(() => null);
    }
    moment.late += 1;
    halved.set(config, inTwo.add(kind));
    console.warn(`[t3] The history reader ran out of time with ${reads.length} questions in one start. It gets them in two until both are quick.`);
  }
  const started = performance.now();
  const half = Math.ceil(reads.length / 2);
  const first = await answerAll(config, reads.slice(0, half), ask, moment);
  const both = await answerAll(config, reads.slice(half), ask, moment) && first;
  if (both && performance.now() - started < QUICK_MS) inTwo.delete(kind);
  return both;
}

/** Several questions as one, which T3 answers from one moment. `answers` gives each its own rows. */
export function asOne(questions: readonly Omit<Question, 'maxRows'>[]): Question & { answers: (rows: readonly Row[]) => Row[][] | null } {
  const reads = questions.map((question) => ({ ...question, maxRows: MAX_ROWS }));
  const width = Math.max(...questions.map(({ columns }) => columns.length));
  return {
    query: joined(reads), columns: ['read', ...Array.from({ length: width }, (_, cell) => `c${cell}`)], maxRows: MAX_ROWS,
    answers: (rows) => divided(rows, reads),
  };
}

/** One query for all, whose rows say which read they answer. */
function joined(reads: readonly Question[]): string {
  const width = Math.max(...reads.map(({ columns }) => columns.length));
  return reads.map(({ query, columns, maxRows }, at) => {
    const cells = Array.from({ length: width }, (_, cell) => `${columns[cell] ?? 'NULL'} AS c${cell}`);
    return `SELECT ${at} AS read, ${cells.join(', ')} FROM (SELECT * FROM (\n${query}\n) LIMIT ${maxRows})`;
  }).join('\nUNION ALL\n');
}

/** Each read's own rows. Null when the reader answered something else than it was asked. */
function divided(rows: readonly Row[], reads: readonly Question[]): Row[][] | null {
  const answers = reads.map((): Row[] => []);
  for (const row of rows) {
    const at = row?.read;
    if (typeof at !== 'number' || !answers[at]) return null;
    answers[at].push(Object.fromEntries(reads[at].columns.map((name, cell) => [name, row[`c${cell}`] ?? null])));
  }
  return answers;
}
