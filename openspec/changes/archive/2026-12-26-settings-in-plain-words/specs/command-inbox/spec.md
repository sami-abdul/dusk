## ADDED Requirements

### Requirement: One Word For One Thing In Settings
The app SHALL call an area of work a workspace wherever it names one, and SHALL NOT also call it a context. Settings SHALL call the work that Dusk does by itself tidying, as setup does, and SHALL NOT call it maintenance, automation, reconciliation or triage. Each thing that tidying does SHALL say what happens to the person's cards or conversations. The result of a run SHALL say what was cleared, added or closed, and SHALL say so when there was nothing to do. What an earlier version stored in other words SHALL be shown in today's words.

#### Scenario: A newcomer opens Settings
- **WHEN** someone who just finished setup opens Settings
- **THEN** the first page is called "General" and speaks of alerts, workspaces and tidying
- **AND** tidying lists "Clear old asks", "Clear answered conversations", "Watch tools and sign-ins" and "Summarize who waits", each with one sentence on what happens

#### Scenario: Hiding an area of work
- **WHEN** the person hides Personal in Settings
- **THEN** the switch is under "Workspaces", and once all of them are hidden the other screens say "All workspaces are hidden" and the filter by workspace says "None visible"

#### Scenario: Moving a project in Workstreams
- **WHEN** the person opens the menu on a project's row
- **THEN** the menu is headed "Workspace"

#### Scenario: A run with nothing to do
- **WHEN** tidying looks through the asks and finds no old one
- **THEN** the run says "No old asks to clear."

#### Scenario: Update from an earlier version
- **WHEN** the earlier version stored a run named "Reconcile open cards" that said "Closed 2 superseded or resolved cards."
- **THEN** after the update the run is named "Clear old asks" and says "Cleared 2 old asks."

#### Scenario: Pressed while it runs
- **WHEN** the person presses "Tidy now" while the same work runs on its schedule
- **THEN** the message says that it is running already, and does not say that it failed

#### Scenario: Tidying is off
- **WHEN** a plan is picked, tidying is off, and the person presses "Run now" on the summaries
- **THEN** the run says that tidying is off, and does not ask for a plan

#### Scenario: A run that could do nothing
- **WHEN** a run comes back that wrote or cleared nothing, because tidying is off
- **THEN** the message is headed with the name of what ran, and says why nothing was done, and does not say "done"

### Requirement: Command-K Names Settings By What Is In It
Command-K SHALL offer Settings by that name with what its first page holds, and SHALL find it by the words on that page, by the names of its other pages, and by the words an earlier version used. Reading every source again SHALL be called "Check everything now", both in Command-K and on the button in the side bar.

#### Scenario: Looking for alerts
- **WHEN** the person types "alerts", "phone", "workspaces", "tidying" or "connectors"
- **THEN** Command-K offers "Settings"

#### Scenario: An old habit
- **WHEN** the person types "automation cleanup"
- **THEN** Command-K still offers "Settings"

## MODIFIED Requirements

### Requirement: Unified Extensible Background Automation Service and Settings
The app SHALL keep one set of choices for tidying (`GET/PATCH /api/automation/settings`, `POST /api/automation/run`): one plan with its model and effort, one schedule, and one switch for each thing that tidying does (`reconcile_cards`, `reconcile_comms`, `triage_degraded_health`, `summarize_comms`). Settings SHALL show them under "General", in the words of setup.

#### Scenario: Duplicate heartbeat asks and merged PR asks reconcile automatically
- **WHEN** `reconcile_cards` runs against a thread containing superseded duplicate heartbeat asks, refreshed identical sign-in links, or a review/merge ask for a PR whose snapshot state is `MERGED` or `CLOSED`
- **THEN** duplicate and terminal-PR asks close cleanly with audit reasons while distinct open asks, distinct accounts, and `OPEN` PRs remain open

#### Scenario: Degraded connector requiring re-authentication files a deduplicated Needs You card
- **WHEN** `triage_degraded_health` inspects a degraded or broken connector or signed-out subscription whose diagnostics indicate an authentication failure rather than a transient HTTP 429 rate limit
- **THEN** it files one deduplicated Urgent card under `Needs you` and auto-resolves that card once the connector or subscription recovers to `ok`
