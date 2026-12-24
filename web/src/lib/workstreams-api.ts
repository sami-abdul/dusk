import { apiFetch } from './api';
import type { TrackerSnapshot, WorkstreamContext, WorkstreamContextUpdate } from './types';

export type {
  Tracker, TrackerSnapshot, TrackerWorkstream, TrackerIssue, TrackerPullRequest, ReviewPill, WorkstreamContext, WorkstreamSource,
} from './types';

const base = '/api/workstreams/tracker';

export async function fetchWorkstreams(refresh = false, signal?: AbortSignal): Promise<TrackerSnapshot> {
  const snapshot = await apiFetch<TrackerSnapshot>(
    refresh ? base + '/refresh' : base,
    refresh ? { method: 'POST', body: '{}', signal } : { signal },
  );
  if (!Array.isArray(snapshot?.workstreams) || !Array.isArray(snapshot.configured) || !Array.isArray(snapshot.unavailable)) {
    throw new Error('Incomplete tracker response');
  }
  return snapshot;
}

/** Null goes back to the context of the workstream's workspace. Returns the one it belongs to now. */
export async function assignContext(workstreamId: string, contextId: string | null): Promise<WorkstreamContext> {
  const saved = await apiFetch<WorkstreamContext>(`${base}/${encodeURIComponent(workstreamId)}/context`, {
    method: 'PATCH', body: JSON.stringify({ contextId } satisfies WorkstreamContextUpdate),
  });
  if (saved?.id !== workstreamId || typeof saved.contextId !== 'string' || typeof saved.contextLabel !== 'string') {
    throw new Error('Incomplete answer from the server');
  }
  return saved;
}
