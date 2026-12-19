import type { DashboardSnapshot, TimelineUpdatedEvent } from './types';

type TimelineListener = (event: TimelineUpdatedEvent) => void;
type SnapshotListener = (snapshot: DashboardSnapshot) => void;

const timelineListeners = new Set<TimelineListener>();
const snapshotListeners = new Set<SnapshotListener>();

export function subscribeTimelineUpdated(listener: TimelineListener): () => void {
  timelineListeners.add(listener);
  return () => {
    timelineListeners.delete(listener);
  };
}

export function notifyTimelineUpdated(event: TimelineUpdatedEvent): void {
  for (const listener of timelineListeners) {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeLiveSnapshot(listener: SnapshotListener): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

export function notifyLiveSnapshot(snapshot: DashboardSnapshot): void {
  for (const listener of snapshotListeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

export function clearLiveEventListeners(): void {
  timelineListeners.clear();
  snapshotListeners.clear();
}
