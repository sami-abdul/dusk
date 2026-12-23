/**
 * How long a thread's rows are used without reading them again, for what no event would say. Five
 * minutes under the hour after which everything is read again, so that read finds none of them young
 * enough, however long the one before it took.
 */
const KEPT_MS = 55 * 60_000;

interface Kept<Row> {
  key: string;
  rows: Row[];
  /** How many of the thread's messages were read to find them. */
  scanned: number;
  readAt: number;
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

  /** Forgets everything when the reader, the database file, the T3 profile or T3's own tables are others. */
  readFrom(profile: string | null): void {
    if (profile === this.profile) return;
    this.profile = profile;
    this.threads.clear();
  }

  /** Copies of the rows, so a caller that changes them changes only its own. */
  get(threadId: string, key: string, now = performance.now()): { rows: Row[]; scanned: number } | null {
    const kept = this.threads.get(threadId);
    if (!kept || kept.key !== key || now < kept.readAt || now - kept.readAt > KEPT_MS) return null;
    return { rows: kept.rows.map((row) => ({ ...row })), scanned: kept.scanned };
  }

  set(threadId: string, key: string, rows: readonly Row[], scanned: number, now = performance.now()): void {
    this.threads.set(threadId, { key, rows: rows.map((row) => ({ ...row })), scanned, readAt: now });
  }

  /** Lets go of threads that are not listed any more. */
  keepOnly(threadIds: ReadonlySet<string>): void {
    for (const id of this.threads.keys()) if (!threadIds.has(id)) this.threads.delete(id);
  }
}
