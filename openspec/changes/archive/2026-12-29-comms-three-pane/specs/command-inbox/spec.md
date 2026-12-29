## MODIFIED Requirements

### Requirement: Structured Comms History and Full-Table Actionable Counts
Vault communications ingestion SHALL preserve up to 40 structured per-message turns (`id`, `sender`, `isOperator`, `sentAt`, `text`) in `CommsItem.messages`, `DashboardSnapshot.counts` SHALL report full-table actionable comms counts per workspace alongside `healthIssues`, where actionable means `direction = 'inbound'` and `state = 'needs_reply'`, and the snapshot SHALL include every counted comms row so the default Comms list can show everyone the badge counts.

#### Scenario: WhatsApp and Missive logs retain per-sender bubble history
- **WHEN** `collectVaultComms` reads a multi-turn WhatsApp or Missive log
- **THEN** the resulting `CommsItem.messages` contains individual sender-attributed turns with operator flags and timestamps

#### Scenario: Badge count equals the default Comms list
- **WHEN** the store holds more comms rows than the snapshot's recent-row cap, including older inbound `needs_reply` rows
- **THEN** every inbound `needs_reply` row is present in `DashboardSnapshot.comms`, their number per workspace equals `counts.commsActionableByWorkspace`, and the badge equals the number of people in the default Comms list

### Requirement: Workspace-Scoped Left-Rail Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active workspace filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in the workspace that fall under `Overdue` or `Today` in the viewer's clock and time zone (excluding future-day and `No date` cards); `Comms` counts the people in workspace with at least one inbound `needs_reply` conversation, meaning a client or team member is waiting for the operator's response, counts each person once, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty, degraded and unchecked connectors and signed-out subscriptions, but no quota-limited ones. `Workstreams` SHALL have no counter, because its threads that wait on the operator are already counted in `Needs you`.

#### Scenario: Switching workspace filters updates Needs you and Comms badges accurately
- **WHEN** the operator switches the workspace filter from `All` to a single workspace
- **THEN** the `Needs you` and `Comms` rail badges update to match the exact actionable counts for that workspace while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Future-day and No date cards do not inflate the Needs you badge
- **WHEN** a workspace has one card needed today, one card needed next Tuesday, and one undated offer under `No date`
- **THEN** the `Needs you` rail badge and tab title show `1`
- **AND** once Tuesday arrives at local midnight, the `Needs you` badge count increases to include Tuesday's card

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a workspace holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that workspace is hidden

#### Scenario: One person in two conversations
- **WHEN** the same person waits in two conversations in one workspace
- **THEN** the `Comms` rail badge counts them once

### Requirement: Chat Bubble Threads for Inbox and Comms
Thread and comms history SHALL render through one shared `ChatThread`: agent or contact messages on the left with an avatar, operator messages on the right with a delivery mark, consecutive messages from one sender within five minutes grouped with tightened corner radii, sticky date pills in the viewer's own time zone (`Today`, `Yesterday`, or a day and month), history longer than 14 lines clamped behind `Show more`, truncated messages fetched in full on demand, and the ask never clamped. `CommsView` SHALL render `CommsItem.messages` this way and SHALL show a pending outbound draft in the composer under them, marked as not sent, with inline editing and the copy and slide-to-confirm gate.

#### Scenario: Comms conversation shows who said what
- **WHEN** the operator opens a WhatsApp conversation with messages from the contact and the operator on two days
- **THEN** contact messages sit on the left, operator messages on the right, and a date pill separates the two days

#### Scenario: Pending draft is visibly unsent
- **WHEN** a conversation has a `pending_review` outbound draft
- **THEN** the composer holds the draft marked as not sent, with the copy and slide-to-confirm controls, and it is never transmitted automatically

### Requirement: Human-Waiting Comms Attention Filter
The vault communications collector SHALL mark an inbound item `needs_reply` only when a person is waiting for the operator, and SHALL mark it `waiting` with a stored reason when the last message is the operator's (`operator_replied`), when the sender or content is automated (`automated`: `noreply`, `no-reply`, `donotreply`, `mailer-daemon`, `postmaster`, notification, alert, billing, receipt, update, and newsletter mailboxes, known notification services, one-time codes, security and sign-in alerts, digests, calendar notices, and email or Missive bodies containing `unsubscribe`, `manage preferences`, `do not reply`, or `view in browser`), when every inbound message since the operator's last message is a short closing acknowledgment without a question (`acknowledged`), or when the item is a call summary (`call`). The server count, the badge, and the default `Waiting on you` tab SHALL use the same rule, `direction = 'inbound'` and `state = 'needs_reply'`, and the badge and the tab SHALL count each person once.

#### Scenario: Real client message raises the badge
- **WHEN** a client's last WhatsApp message is "Looks good, can we launch Monday?" and the operator has not replied
- **THEN** the item is `inbound` and `needs_reply` and the Comms badge for its workspace counts it once

#### Scenario: Team member comment raises the badge
- **WHEN** the newest entry in a Missive conversation is an internal comment from a teammate asking the operator a question
- **THEN** the item is `inbound` and `needs_reply`

#### Scenario: Automated mail never raises the badge
- **WHEN** an email arrives from `noreply@service.example`, from `billing@vendor.example`, with a one-time code subject, or with an `unsubscribe` footer
- **THEN** the item is stored as `waiting` with reason `automated` and the Comms badge does not count it

#### Scenario: Closing acknowledgment never raises the badge
- **WHEN** the operator's last message is followed only by "ok thanks 👍" from the contact
- **THEN** the item is stored as `waiting` with reason `acknowledged`

#### Scenario: A question before the thanks still needs a reply
- **WHEN** the operator's last message is followed by "Can you also add the export?" and then "thanks"
- **THEN** the item stays `needs_reply`

#### Scenario: Calls and operator-last conversations never raise the badge
- **WHEN** an item is a call summary, or the operator sent the last message
- **THEN** the item is `waiting` and is not counted

#### Scenario: Default Comms tab matches the badge
- **WHEN** the operator opens Comms
- **THEN** the `Waiting on you` tab is selected and lists exactly the people the Comms rail badge counts for the active workspace filter
