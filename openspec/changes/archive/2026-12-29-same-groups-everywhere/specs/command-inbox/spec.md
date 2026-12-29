## MODIFIED Requirements

### Requirement: Workspace-Scoped Left-Rail Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active group filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts the rows of open cards in the group that stand under `Overdue` or `Today` in the viewer's clock and time zone (excluding future-day and `No date` rows); `Comms` counts the people in the group with at least one inbound `needs_reply` conversation, meaning a client or team member is waiting for the operator's response, counts each person once, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty, degraded and unchecked connectors and signed-out subscriptions, but no quota-limited ones. `Workstreams` SHALL have no counter, because its threads that wait on the operator are already counted in `Needs you`.

#### Scenario: Switching workspace filters updates Needs you and Comms badges accurately
- **WHEN** the operator switches the filter from `All` to a single group
- **THEN** the `Needs you` and `Comms` rail badges update to match the exact actionable counts for that group while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Future-day and No date cards do not inflate the Needs you badge
- **WHEN** a group has one card needed today, one card needed next Tuesday, and one undated offer under `No date`
- **THEN** the `Needs you` rail badge and tab title show `1`
- **AND** once Tuesday arrives at local midnight, the `Needs you` badge count increases to include Tuesday's card

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a group holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that group is hidden

#### Scenario: One person in two conversations
- **WHEN** the same person waits in two conversations in one group
- **THEN** the `Comms` rail badge counts them once
