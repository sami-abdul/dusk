# Design: Rich PR Metadata, Workstream Filtering, Quota Failover, and Tracker Triage

## Rich Pull Request Extraction

- `normalizeOpenPullRequests` inspects `pr.snapshot` on open pull requests attached to each T3 thread and normalizes `checksState` (`passing`, `failing`, `pending`, `unknown`), `reviewDecision`, `isDraft`, `title`, `headBranch`, `mergeability`, `additions`, `deletions`, `changedFiles`, and `updatedAt`. All new fields are optional on `OpenPullRequest` so older SQLite snapshots deserialize cleanly without schema breakage.

## Quota-Aware Failover and Subscription Helpers

- `web/src/lib/subscriptions.ts` centralizes `inferProviderFamily`, `MODEL_PRESETS_BY_PROVIDER`, `chooseTargetModel`, and `findBestFailoverTarget`.
- `findBestFailoverTarget(currentProviderId, subscriptions)` selects only `canServe === true` slots in the same provider family (excluding the current slot), preferring non-last-resort accounts, lowest `routingOrder`, and lowest `sevenDayPct`.
- Batch failover in `HealthView` reassigns bound workstreams sequentially via `api.configureThread`, recording successes and failures individually so a single transient error never aborts remaining streams, and updates the live snapshot cleanly afterward.

## Workstream Peek and Tracker Rescheduling

- Expandable inline `Recent messages` peek in `WorkstreamsView` tracks per-thread cache and request nonces so concurrent peeks or refreshes never cross-contaminate thread rows.
- Tracker due-date helpers (`pktDateOffset`, `nextMondayPktDate`) compute PKT calendar dates (`UTC+5`) matching `getTodayPkt()` on the server, and custom date inputs validate `YYYY-MM-DD` before dispatching `api.mutateTracker`.
