# contexts Specification

## Purpose
Lets the operator group work into contexts, which the app calls groups, and choose which ones appear, while all of them keep running in the background.

## Requirements

### Requirement: Contexts Come From the Settings
A workspace in the settings MAY name a `context`. Workspaces that name the same one SHALL form one context, and a workspace that names none SHALL be a context by itself. The older setting name `venture` SHALL keep working, and `context` SHALL win when a workspace has both.

#### Scenario: Two workspaces share a context
- **WHEN** two workspaces name the context `Studio`
- **THEN** Settings lists one context named Studio, and its switch covers both workspaces

#### Scenario: Settings from before contexts
- **WHEN** no workspace names a context
- **THEN** each workspace is its own context, and all of them are visible

#### Scenario: Older setting name
- **WHEN** a workspace sets only `venture`
- **THEN** that value names its context

### Requirement: Choose Which Contexts Appear
Settings SHALL have a Groups section that lists every group of the Workstreams page, in its order, with a switch and the number of items waiting in it. A hidden one SHALL be marked `Hidden`, and `Show all groups` SHALL bring every one back. The choice SHALL be kept in the database and SHALL reach every open browser at once. A choice that cannot be saved SHALL be undone on screen, with the reason.

#### Scenario: Operator hides a context
- **WHEN** the operator switches a group off
- **THEN** its cards, conversations, workstreams, tracker items, activity, counts and its place in the filter leave the app at once, and so do its threads on paired machines

#### Scenario: Operator shows it again
- **WHEN** the operator switches the group back on
- **THEN** its work returns as it is now, with everything that arrived while it was hidden and without waiting for a sync

#### Scenario: Selected workspace is hidden
- **WHEN** the operator hides the group that the filter is on
- **THEN** the filter goes back to All

#### Scenario: Every context is hidden
- **WHEN** the operator hides the last visible group
- **THEN** Needs you and Comms say `All groups are hidden` and offer to open Settings unless something that stands in no group is left to show there, Workstreams lists the hidden groups with a way to show each, and Health and Settings work as usual

### Requirement: Hidden Contexts Keep Working
Hiding a group SHALL change only what the app shows and which alerts it sends. Sync, collectors, trackers, automation and storage SHALL treat it like any other. Its cards SHALL send no push alerts, and showing it again SHALL NOT send the ones it missed. Alerts about the host, such as a broken connector or a machine to pair again, SHALL stay in Needs you whatever is hidden.

#### Scenario: An ask arrives while its context is hidden
- **WHEN** a thread in a hidden group asks for a decision
- **THEN** the card is stored and no push alert is sent, and the card is there once the group is shown

#### Scenario: A connector breaks while its workspace is hidden
- **WHEN** a connector alert is filed under a hidden group
- **THEN** it is in Needs you under All and names no group, and its push alert is sent
