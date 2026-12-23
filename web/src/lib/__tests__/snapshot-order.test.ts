import { describe, expect, it } from 'vitest';
import type { DashboardSnapshot } from '../types';
import { laterSnapshot } from '../snapshot-order';

/** A snapshot of one start of the server, with its last sync at this hour. */
const of = (serverBootId: string, hour: number, snapshotSeq = 1) =>
  ({ serverBootId, snapshotSeq, syncedAt: `2026-12-24T${String(hour).padStart(2, '0')}:00:00.000Z` }) as DashboardSnapshot;

/** A page that takes in one answer after the other, and says which one it shows. */
function page() {
  const ended = new Set<string>();
  let shown: DashboardSnapshot | null = null;
  const take = (isLive: boolean) => (next: DashboardSnapshot) => (shown = laterSnapshot(shown, next, ended, isLive));
  return { stream: take(true), answer: take(false) };
}

describe('Which snapshot the page shows', () => {
  it('goes by the number within one start of the server', () => {
    const { stream, answer } = page();
    const newest = stream(of('new', 12, 5));
    expect(answer(of('new', 12, 4))).toBe(newest);
    expect(answer(of('new', 12, 6))).not.toBe(newest);
  });

  it('follows a server that went back to an older inbox, also when another answer of it came first', () => {
    const { stream, answer } = page();
    const newer = stream(of('newer inbox', 12, 9));
    expect(answer(of('older inbox', 10))).toBe(newer);
    const older = of('older inbox', 10, 2);
    expect(stream(older)).toBe(older);
    // From here on every answer of that server counts, and none of the one before.
    const next = of('older inbox', 10, 3);
    expect(answer(next)).toBe(next);
    expect(answer(of('newer inbox', 13, 10))).toBe(next);
  });

  it('follows a server that starts with an empty inbox, which has no sync yet', () => {
    const { stream } = page();
    stream(of('full', 12));
    const empty = { ...of('empty', 0), syncedAt: new Date(0).toISOString() };
    expect(stream(empty)).toBe(empty);
  });

  it('leaves out a late answer of a server that has ended, seen before or not', () => {
    const { stream, answer } = page();
    stream(of('first', 9));
    const now = stream(of('third', 11));
    expect(answer(of('first', 12))).toBe(now);
    expect(answer(of('second', 10))).toBe(now);
  });
});
