## ADDED Requirements

### Requirement: Rich PR Diagnostics, Workstream Filtering, and Inline Peek
The T3 collector SHALL extract PR snapshot metadata (`title`, `headBranch`, `isDraft`, `checksState`, `reviewDecision`, `mergeability`, `additions`, `deletions`, `changedFiles`, `updatedAt`) for open pull requests, and `WorkstreamsView` SHALL display CI status, review/draft state, diff size, status/keyword filters, expandable inline recent thread messages, and one-click failover when a workstream's bound subscription is limited, signed out, or at or above 85% weekly quota.

#### Scenario: Failing CI and diff size surface on workstream card
- **WHEN** an open pull request attached to a T3 thread has `checksState: "failing"` and `additions`/`deletions` counts
- **THEN** `WorkstreamsView` renders a failing CI indicator, review/draft status, and `+add/-del` count next to the PR link

### Requirement: Dual Quota Bars, Batch Subscription Failover, and Tracker Rescheduling
`HealthView` SHALL render both 5-hour and 7-day quota bars when reported, SHALL show active bound workstream counts and one-click same-family batch failover for constrained slots, and SHALL provide tracker search, due-date bucket filtering (`Overdue`, `Due Today`, `Upcoming`, `No Date`), full pagination beyond 30 items, and quick rescheduling (`Tomorrow`, `+3d`, `Next Mon`, or custom `YYYY-MM-DD` date).

#### Scenario: Batch reassignment moves streams off a limited subscription slot
- **WHEN** a subscription slot is `limited` or `signed_out` with active bound workstreams and a healthy same-family slot is serving
- **THEN** `HealthView` exposes a one-click batch failover control that reassigns each bound stream to the healthiest same-family target and reports per-stream results
