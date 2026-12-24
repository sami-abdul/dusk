/** Everything is read again after this long, for what no event would say. */
export const T3_READ_ALL_MS = 60 * 60_000;

interface Kept<Row> {
  key: string;
  rows: Row[];
  /** How many of the thread's messages were read to find them. */
  scanned: number;
  /** The messages that T3 says are no part of the thread any more. */
  gone: ReadonlySet<string>;
}

/**
 * The messages found in each thread, kept until T3 writes to that thread again. T3 records every
 * change of a thread as an event with a number that only grows, and writes its messages, steps and
 * runs from it in the same transaction. The same last number therefore means the same rows. A thread's
 * `key` holds that number and whatever else decides which rows are read.
 *
 * Reading every listed thread again takes the history reader about ten seconds of processor time.
 * In a day with agents at work, a few threads change between two reads.
 */
export class KeptThreads<Row extends object> {
  private readonly threads = new Map<string, Kept<Row>>();
  private profile: string | null = null;
  /** No row is older than this. */
  since = -Infinity;

  /**
   * Starts over after an hour, or when the reader, the database file, the T3 profile or T3's own tables
   * are others, and says so. `at` is when the reads began that this pass goes by. For a pass that
   * reuses the answers of an earlier one that is when the earlier one began, so in a quiet hour no
   * thread grows too old between two passes and is read alone.
   */
  startOver(profile: string | null, at: number): boolean {
    if (profile === this.profile && at - this.since < T3_READ_ALL_MS) return false;
    this.profile = profile;
    this.since = at;
    this.threads.clear();
    return true;
  }

  /** Copies of the rows, so a caller that changes them changes only its own. */
  get(threadId: string, key: string): Omit<Kept<Row>, 'key'> | null {
    const kept = this.threads.get(threadId);
    return kept?.key === key ? { ...kept, rows: kept.rows.map((row) => ({ ...row })) } : null;
  }

  set(threadId: string, key: string, rows: readonly Row[], scanned: number, gone: ReadonlySet<string>): void {
    this.threads.set(threadId, { key, rows: rows.map((row) => ({ ...row })), scanned, gone });
  }

  /** Lets go of threads that are not listed any more. */
  keepOnly(threadIds: ReadonlySet<string>): void {
    for (const id of this.threads.keys()) if (!threadIds.has(id)) this.threads.delete(id);
  }
}
