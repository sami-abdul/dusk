## MODIFIED Requirements

### Requirement: Trustworthy Workspace-Scoped Left-Rail Notification Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active group filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in the group; `Workstreams` counts `needs_you` and `failed` streams in the group; `Comms` counts strictly inbound `needs_reply` items in the group, meaning a client or team member is waiting for the operator's response, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty connectors and signed-out subscriptions only.

#### Scenario: Switching workspace filters updates Needs you, Workstreams, and Comms badges accurately
- **WHEN** the operator switches the filter from `All` to a single group
- **THEN** the `Needs you`, `Workstreams`, and `Comms` rail badges update to match the exact actionable counts for that group while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a group holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that group is hidden
