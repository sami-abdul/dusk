## Tasks

- [x] Extend `OpenPullRequest` and extract rich `pr.snapshot` metadata in `server/src/collectors/t3.ts`
- [x] Create shared `web/src/lib/subscriptions.ts` helper and reuse in `NewWorkstreamModal`, `WorkstreamsView`, and `HealthView`
- [x] Add rich PR badges, status/search filters, expandable inline `Recent messages` peek, model presets, and 1-click quota failover to `WorkstreamsView.tsx`
- [x] Add dual 5h/7d quota bars, routing badges, bound stream counts, and batch failover to `HealthView.tsx`
- [x] Add tracker search, due-date filter pills, full pagination toggle, priority badges, and quick/custom rescheduling (`Tomorrow`, `+3d`, `Next Mon`, date picker) to `HealthView.tsx`
- [x] Add unit tests for `normalizeOpenPullRequests`, verify build + `impeccable shot` screenshots + privacy scan + `max`-lane `review-loop`
