import type { DashboardSnapshot } from './types';

/**
 * Which snapshot the page shows: the one it has, or the one that just came. Those of one start of the
 * server are in order by their number. The live stream is always of the server that runs now. Any
 * other answer can be a late one of a server that has ended since, so it must not be older. A server
 * that went back to the inbox of an earlier day is older too, and only the stream can tell the two apart.
 *
 * `ended` holds the starts that another one has replaced on this page.
 */
export function laterSnapshot(
  shown: DashboardSnapshot | null, next: DashboardSnapshot, ended: Set<string>, isLive: boolean
): DashboardSnapshot {
  if (!shown?.serverBootId || !next.serverBootId) return next;
  if (next.serverBootId === shown.serverBootId) {
    return (next.snapshotSeq ?? Infinity) < (shown.snapshotSeq ?? -Infinity) ? shown : next;
  }
  if (!isLive && (ended.has(next.serverBootId) || Date.parse(next.syncedAt) < Date.parse(shown.syncedAt))) return shown;
  ended.add(shown.serverBootId);
  return next;
}
