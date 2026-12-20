import { apiFetch } from './api';
import type { TrackerSnapshot } from '../../../server/src/workstreams/types';

export type {
  Tracker, TrackerSnapshot, TrackerWorkstream, TrackerIssue, TrackerPullRequest, ReviewPill,
} from '../../../server/src/workstreams/types';

export async function fetchWorkstreams(refresh = false, signal?: AbortSignal): Promise<TrackerSnapshot> {
  const base = '/api/workstreams/tracker';
  const snapshot = await apiFetch<TrackerSnapshot>(
    refresh ? base + '/refresh' : base,
    refresh ? { method: 'POST', body: '{}', signal } : { signal },
  );
  if (!Array.isArray(snapshot?.workstreams) || !Array.isArray(snapshot.configured) || !Array.isArray(snapshot.unavailable)) {
    throw new Error('Incomplete tracker response');
  }
  return snapshot;
}
