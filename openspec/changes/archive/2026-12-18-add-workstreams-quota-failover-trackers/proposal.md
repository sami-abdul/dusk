# Change: Rich PR Metadata, Workstream Filtering, Quota Failover, and Tracker Triage

## Why

1. **Workstreams lack PR diagnostics and quick inspection:** Open pull requests on workstreams currently show only `repo#number` and reviewer label, hiding CI pass/fail status, draft state, review decision, and diff size. Operators also cannot filter workstreams by state/query or peek at recent thread messages inline without leaving the page.
2. **Quota exhaustion requires manual one-by-one switching:** Subscription cards show only the 7-day bar (hiding 5-hour quota pressure, routing priority, and bound workstream counts), and reassigning active workstreams off a limited or signed-out slot requires editing each thread individually.
3. **Tracker triage is capped and rigid:** `HealthView` slices trackers at 30 rows with no search, no due-date buckets (`Overdue`, `Due Today`, `Upcoming`, `No Date`), and only a single `Tomorrow` reschedule button.

## What Changes

- Extract rich PR snapshot metadata (`title`, `headBranch`, `isDraft`, `checksState`, `reviewDecision`, `mergeability`, `additions`, `deletions`, `changedFiles`, `updatedAt`) from T3 thread payloads in `server/src/collectors/t3.ts` and render CI status dots, review/draft pills, and `+add/-del` counts in `WorkstreamsView`.
- Add instant search, status filter pills (`All`, `Needs you`, `Running`, `Waiting`, `Compaction risk`), expandable inline `Recent messages` peek (race-safe per thread), model presets, and one-click failover on stressed workstreams in `WorkstreamsView`.
- Create shared `web/src/lib/subscriptions.ts` helper for provider family matching, model presets, target model selection, and healthiest same-family failover targeting, reused across `WorkstreamsView`, `HealthView`, and `NewWorkstreamModal`.
- Upgrade `HealthView` subscription cards with dual 5-hour and 7-day quota bars, routing badges, bound stream counts, and one-click batch reassignment (`Reassign N streams -> <target>`) with resilient per-stream reporting.
- Upgrade `HealthView` tracker triage with live search, due-date filter pills, expandable pagination (`Show all N`), priority/project badges, and flexible rescheduling (`Tomorrow`, `+3d`, `Next Mon`, custom date picker).

## Impact

- Affected specs: `command-inbox`
- Affected server code: `server/src/types.ts`, `server/src/collectors/t3.ts`
- Affected web code: `web/src/lib/types.ts`, `web/src/lib/api.ts`, `web/src/lib/subscriptions.ts`, `web/src/components/WorkstreamsView.tsx`, `web/src/components/HealthView.tsx`, `web/src/components/NewWorkstreamModal.tsx`
