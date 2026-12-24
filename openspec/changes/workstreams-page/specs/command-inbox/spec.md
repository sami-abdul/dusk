## MODIFIED Requirements

### Requirement: Simplified Queue, Workstreams, and Health Surfaces
The system SHALL group open cards under Due, Urgent and Waiting, without buried-turn counters, filters or dividers. Workstreams SHALL show what the person works on, as the `workstreams-page` capability describes, without thread groups, thread actions, compaction chips or quota bars. Health SHALL focus on connector faults and authentication issues, keeping Push, Voice and Rules settings available without quota bars or tracker tables.

#### Scenario: Healthy host with quota-limited subscriptions shows a calm Health view
- **WHEN** no connector is broken and no subscription is signed out
- **THEN** Health shows the authenticated accounts summary without an alert banner, rail badge or quota bars

#### Scenario: Quiet workstreams
- **WHEN** a workstream had no news for a while and nothing in it waits on anybody
- **THEN** Workstreams folds it into the line of the quiet ones at the end of its group

#### Scenario: Workspace filtering isolates domains
- **WHEN** the operator switches the workspace tab to a single workspace
- **THEN** only the cards and conversations of that workspace, and the workstreams of its group, are shown
