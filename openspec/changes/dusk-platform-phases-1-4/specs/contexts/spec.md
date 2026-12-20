## Purpose
Lets the operator group work into contexts, choose which ones appear in the app and say which context each workstream belongs to, while all of them keep running in the background.

## ADDED Requirements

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
Settings SHALL have a Contexts section that lists every context with a switch and the number of items waiting in it. A hidden context SHALL be marked `Hidden · syncing in background`, and `Show all contexts` SHALL bring every one back. The choice SHALL be kept in the database and SHALL reach every open browser at once. A choice that cannot be saved SHALL be undone on screen, with the reason.

#### Scenario: Operator hides a context
- **WHEN** the operator switches a context off
- **THEN** its cards, conversations, workstreams, tracker items, activity, workspace tabs and counts leave the app at once, and so do its threads on paired machines

#### Scenario: Operator shows it again
- **WHEN** the operator switches the context back on
- **THEN** its work returns as it is now, with everything that arrived while it was hidden and without waiting for a sync

#### Scenario: Selected workspace is hidden
- **WHEN** the operator hides the context of the selected workspace
- **THEN** the app goes back to all visible workspaces

#### Scenario: Every context is hidden
- **WHEN** the operator hides the last visible context
- **THEN** Needs you, Workstreams and Comms say `All contexts are hidden` and offer to open Settings, while Health and Settings work as usual

### Requirement: Hidden Contexts Keep Working
Hiding a context SHALL change only what the app shows and which alerts it sends. Sync, collectors, trackers, automation and storage SHALL treat it like any other. Its cards SHALL send no push alerts, and showing it again SHALL NOT send the ones it missed. Alerts about the host, such as a broken connector or a machine to pair again, SHALL stay in Needs you while any context is visible, and in Health or Connections when none is.

#### Scenario: An ask arrives while its context is hidden
- **WHEN** a thread in a hidden context asks for a decision
- **THEN** the card is stored and no push alert is sent, and the card is there once the context is shown

#### Scenario: A connector breaks while its workspace is hidden
- **WHEN** a connector alert is filed under a hidden workspace
- **THEN** it appears under a visible workspace, and its push alert is sent

### Requirement: Every Workstream Belongs to a Context
Each workstream SHALL show the context it belongs to: the one the operator picked for it, or otherwise its workspace's. A menu on the row SHALL list every context, mark the default and the hidden ones, and move the workstream to the one picked. When there is only one context, the row SHALL show its name without a menu. Opening or using the menu SHALL NOT expand or collapse the row. The choice SHALL be kept in the database, so it lasts through restarts and new tracker readings. Picking the default SHALL remove the stored choice. The server SHALL refuse a context that is not in the settings and a workstream it does not list.

#### Scenario: Operator moves a workstream
- **WHEN** the operator picks Beta for a workstream that belongs to Alpha
- **THEN** the row shows Beta at once, and still does after a reload, a new tracker reading and a server restart

#### Scenario: Choice cannot be saved
- **WHEN** the server refuses the choice or cannot be reached
- **THEN** the row keeps its context and a message says that the workstream could not be moved

#### Scenario: Picked context leaves the settings
- **WHEN** the context picked for a workstream is no longer in the settings
- **THEN** the workstream goes back to its workspace's context, and returns to the picked one when the settings name it again

### Requirement: Workstreams Follow Their Context
Hiding a context SHALL hide every workstream that belongs to it, including those moved in from another workspace, and SHALL leave in view those moved out of it. The trackers SHALL still be read for hidden contexts, so showing one SHALL bring its workstreams back at once.

#### Scenario: Context of a moved workstream is hidden
- **WHEN** a workstream was moved from Alpha to Beta and the operator hides Beta
- **THEN** the workstream leaves the Workstreams tab, and showing Beta brings it back with its latest issues and no new tracker reading

#### Scenario: Workstream moved to a hidden context
- **WHEN** the operator moves a workstream to a hidden context
- **THEN** the row leaves the tab and a message says which context it went to

#### Scenario: One workspace is selected
- **WHEN** the operator selects a workspace
- **THEN** the tab lists the workstreams of that workspace that are still in its context, and those moved into that context from outside it
