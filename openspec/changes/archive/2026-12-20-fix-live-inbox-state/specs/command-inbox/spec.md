## MODIFIED Requirements

### Requirement: Operator-Opened T3 Thread Scope
The system SHALL include all unsettled operator-created root threads subject to archive, deletion, title, lineage and scheduled thread exclusions. It SHALL close cached non-user asks when T3 confirms their origin. A settled override or settlement newer than any reopening SHALL hide the thread, its asks and native requests.

#### Scenario: Agent-opened root thread is excluded from Inbox and Workstreams
- **WHEN** an agent creates a thread or a scheduled task starts one
- **THEN** neither view includes it and a successful lookup closes its legacy asks

#### Scenario: Settlement between syncs
- **WHEN** T3 confirms settlement for a cached thread
- **THEN** its workstream disappears and its outstanding asks close with reason `settled_in_t3`

#### Scenario: Completed turn
- **WHEN** a turn ends with RUNNING text but has no unfinished running or starting run
- **THEN** the thread stays in All, leaves Running and appears in Blocked on you if it has open asks

### Requirement: Urgent, Due, and Elapsed Queue Ordering
Open cards SHALL preserve first-seen ask time and display a deadline, Now or No deadline. Needs You SHALL sort by earliest deadline, followed by immediate and urgent undated requests, then other requests by priority and longest wait. Urgent cards SHALL retain their visual styling.

#### Scenario: Urgent and soonest-due open cards surface ahead of undated asks
- **WHEN** a normal card has a deadline and three undated cards include one urgent ask
- **THEN** the dated card comes first, followed by the urgent ask and then the other asks in priority and wait order

#### Scenario: Competing times
- **WHEN** an ask and its default mention a start time and an explicit deadline
- **THEN** the deadline controls ordering and the badge uses the deadline clock's zone and applicable day

### Requirement: Simplified Queue, Workstreams, and Health Surfaces
Command Inbox SHALL group open cards under Due, Urgent and Waiting, without buried-turn counters, filters or dividers. Workstreams SHALL group threads by Blocked on you, Running, Waiting and Idle. All SHALL show idle rows by default and allow the operator to collapse them. The view SHALL omit compaction chips, quota bars and empty columns. Health SHALL focus on connector faults and authentication issues, keeping Push, Voice and Rules settings available without quota bars or tracker tables.

#### Scenario: Healthy host with quota-limited subscriptions shows a calm Health view
- **WHEN** no connector is broken and no subscription is signed out
- **THEN** Health shows the authenticated accounts summary without an alert banner, rail badge or quota bars

#### Scenario: Quiet workstreams
- **WHEN** an unsettled root has no recent messages or open requests
- **THEN** All still shows it with a Settle action

## ADDED Requirements

### Requirement: Settle a workstream
The system SHALL offer Settle on each row and validate the thread ID, exclusion policy and write access before dispatching the action through local T3 MCP.

#### Scenario: Settlement result
- **WHEN** an operator selects Settle
- **THEN** the row prevents repeat submission and success confirms settlement with a refreshed snapshot
- **AND** failure leaves local work intact and reports the error

### Requirement: Retired workspace recovery
The system SHALL reclassify cached open cards, workstreams, comms and tracker items with retired IDs using current workspace rules even when a source is offline.

#### Scenario: Split workspace
- **WHEN** a snapshot removes the selected workspace
- **THEN** all views switch to All and preserve drafts and valid selections
