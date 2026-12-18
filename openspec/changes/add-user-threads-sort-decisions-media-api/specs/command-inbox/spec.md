## ADDED Requirements

### Requirement: Operator-Opened T3 Thread Scope
The T3 collector SHALL ingest only non-archived, non-deleted root threads opened directly by the operator (`createdBy = 'user'`, no parent thread lineage, and not scheduled `thread:project:*` threads), excluding agent-spawned threads, subagents, delegated tasks, and excluded titles, and SHALL auto-close legacy open cards from non-user threads when T3 sync succeeds.

#### Scenario: Agent-opened root thread is excluded from Inbox and Workstreams
- **WHEN** an agent opens a root T3 thread via MCP (`createdBy = 'agent'`) or a scheduled project run creates `thread:project:...`
- **THEN** Command Inbox omits that thread from both `cards` and `workstreams` and closes any legacy open cards previously created from it

### Requirement: Granular Multi-Decision Parsing, Real Defaults, and Per-Decision Dispatch
The T3 collector SHALL extract individual decision items with exact `ask`, `defaultAction`, `hasDefault`, `reversible`, `deadlinePkt`, and ISO `deadlineAt` values from closing blocks and numbered body decision lists without fabricating a fake `'wait'` default when none was proposed, and `POST /api/cards/:id/decide` SHALL allow choosing `default`, `override`, `hold`, or `done` per item with server-side safety enforcement, verbatim reply composition, optional lane directive, and attachment paths.

#### Scenario: Multi-decision ask with mixed defaults allows per-item choice and blocks unsafe defaults
- **WHEN** an open card has item 1 with a reversible default and item 2 with no default (`hasDefault: false`)
- **THEN** `POST /api/cards/:id/decide` rejects `choice: "default"` on item 2 with HTTP `400`
- **AND** accepts `{ index: 0, choice: "default" }` plus `{ index: 1, choice: "override", overrideText: "..." }` while echoing item 1's exact default verbatim to the owning T3 thread

#### Scenario: Partial decision keeps card open until remaining items resolve
- **WHEN** the operator answers item 1 and places item 2 on `hold`
- **THEN** `POST /api/cards/:id/decide` dispatches the reply, records the answered progress on the card, and keeps the card `open`

### Requirement: Urgent, Due, and Elapsed Queue Ordering
Open cards SHALL preserve their original first-seen `askCreatedAt` across background syncs and SHALL be sorted strictly by urgent priority first, earliest `dueAt` deadline second, and oldest `askCreatedAt` (longest elapsed wait time) third, without buried-turn score inflation.

#### Scenario: Urgent and soonest-due open cards surface ahead of undated asks
- **WHEN** open cards include an urgent card, a normal card due in 2 hours, an older undated normal card, and a newer undated normal card
- **THEN** the sorted order places the urgent card first, the due-in-2-hours card second, the older undated card third, and the newer undated card last

### Requirement: Connector-Fault and Re-Auth-Only Health Notifications
Health alerts, `connector_alert` inbox cards, Tier-1 health push notifications, and `counts.healthIssues` SHALL trigger strictly for faulty connectors (broken vault sources, stale WhatsApp bridge, broken T3/updater reader, or Linear/Plane auth failures) and subscriptions requiring re-authentication (`signed_out` or broken login check), and SHALL NEVER fire for low or exhausted subscription usage quotas, routing conditions, or routine host/fleet notes.

#### Scenario: Exhausted subscription quota emits no Health alert or inbox card
- **WHEN** a subscription reaches 100% weekly quota (`state: 'limited'`) or fleet health reports `t3.accounts` or `routing` broken due to quota
- **THEN** zero `connector_alert` cards are created, `counts.healthIssues` stays `0`, and zero push notifications are sent

#### Scenario: Signed-out subscription raises an immediate re-auth Health alert
- **WHEN** a subscription reports `state: 'signed_out'`
- **THEN** a `sub-auth:<name>` broken health check and urgent `connector_alert` card are created and counted in `counts.healthIssues`

### Requirement: Structured Comms History and Full-Table Actionable Counts
Vault communications ingestion SHALL preserve up to 40 structured per-message turns (`id`, `sender`, `isOperator`, `sentAt`, `text`) in `CommsItem.messages`, and `DashboardSnapshot.counts` SHALL report full-table actionable comms counts per workspace alongside `healthIssues`.

#### Scenario: WhatsApp and Missive logs retain per-sender bubble history
- **WHEN** `collectVaultComms` reads a multi-turn WhatsApp or Missive log
- **THEN** the resulting `CommsItem.messages` contains individual sender-attributed turns with operator flags and timestamps

### Requirement: Authenticated Local Media, Text Artifacts, and File Uploads
Command Inbox SHALL expose `POST /api/uploads` (allowlisted extensions, 15 MB max, 14-day retention), `GET /api/media`, `GET /api/media/text`, and `GET /api/threads/:threadId/messages/:messageId` guarded by origin, host, token, `realpath` root allowlisting, sensitive-segment and excluded-project denial, extension-derived MIME types, `nosniff`, and sandboxed SVG CSP.

#### Scenario: Path traversal and excluded directories are denied by media endpoints
- **WHEN** a request asks `/api/media` for a path outside allowlisted roots, inside `.git`/`.ssh`/`.env`, or matching an excluded title pattern
- **THEN** the server rejects the request with HTTP `403` without reading file contents
