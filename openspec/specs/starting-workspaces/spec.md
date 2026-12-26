# starting-workspaces Specification

## Purpose
Which workspaces a new install starts with, and that an existing inbox keeps its own.

## Requirements

### Requirement: New Installs Start With Work And Personal

A new install without `workspaces.json` SHALL start with two workspaces, Work and Personal. Threads, conversations and host alerts that no pattern names SHALL go to Work.

#### Scenario: Fresh install
- **WHEN** the server starts for the first time with no database and no `workspaces.json`
- **THEN** the workspaces are Work and then Personal, and an unmatched thread goes to Work

### Requirement: Existing Inboxes Keep Their Workspaces

An inbox whose database existed before this version SHALL keep the workspaces it had: the same IDs, names, order, sorting rules and history, whether its owner changed them or not and whether setup has finished or not. The choice SHALL be recorded once and kept at every later start.

#### Scenario: Untouched inbox from an earlier version
- **WHEN** a database made by an earlier version, with the built-in defaults never changed, starts on this version
- **THEN** it keeps Primary Client, Agency & Products and Personal with their IDs and patterns, and its cards stay in them

#### Scenario: Inbox in the middle of setup
- **WHEN** a database made by an earlier version with setup started but not finished starts on this version
- **THEN** it keeps the original three workspaces

#### Scenario: Names chosen by the owner
- **WHEN** `workspaces.json` names workspaces
- **THEN** those are used, as before, on a new or an existing inbox
