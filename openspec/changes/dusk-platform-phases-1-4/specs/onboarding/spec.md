## Purpose
Takes a new T3 user from opening Dusk to a working inbox in five screens, showing the value first and changing nothing until the user agrees.

## ADDED Requirements

### Requirement: Five-Screen First Run
On a new install Dusk SHALL show five screens in this order: sample inbox, connect T3, import preview, connectors, then alerts and phone. The operator SHALL be able to go back, skip setup and finish later. Progress SHALL be stored on the server, so it survives a reload and a server restart and a phone sees the same state as a desktop. Choices SHALL stay a draft until the last screen commits them, and a write from a window holding an older version SHALL be refused.

#### Scenario: Interrupted setup
- **WHEN** the operator reloads the page on the third screen
- **THEN** onboarding opens on the third screen with the earlier choices kept

#### Scenario: Skipping setup
- **WHEN** the operator skips setup or presses Escape
- **THEN** the draft is not committed and nothing in the running inbox changes

#### Scenario: Existing install
- **WHEN** an install that already has synced cards upgrades
- **THEN** onboarding does not open by itself, and the operator can start it from Settings

#### Scenario: Replay from Settings
- **WHEN** the operator runs setup again from Settings
- **THEN** it starts on the first screen and saves nothing it is shown

### Requirement: Safe Sample Inbox
The first screen SHALL present invented cards that the operator can approve, answer by voice and mute. The voice answer SHALL be a rehearsal that records no audio. Nothing done there SHALL be sent, saved to the real inbox or passed to T3, and the screen SHALL make no request to the server.

#### Scenario: Approving a sample card
- **WHEN** the operator approves a sample card
- **THEN** the card shows what would happen next, and no message, thread change or stored card results

#### Scenario: Voice answer on any host
- **WHEN** the operator holds Space on the voice card, on a host with or without dictation
- **THEN** a sample transcript is queued, and no audio is recorded, uploaded or transcribed

### Requirement: Connect Screen on Live Machines
The connect screen SHALL draw this device and every machine already linked in Settings, Connections. In a first run it SHALL offer T3 Connect sign-in and direct pairing through the same service as Settings. Leaving a machine out or picking a route on the map SHALL apply only after setup is committed. A replay SHALL read the live machines but SHALL NOT pair or change anything, and SHALL show sample machines only when none are linked.

#### Scenario: Signing in during setup
- **WHEN** the operator starts T3 Connect sign-in on the connect screen
- **THEN** the screen shows the code and T3's sign-in address while it waits, can be cancelled, and reports the machine it paired

#### Scenario: Machine left out
- **WHEN** the operator leaves a machine out on the map and then skips setup
- **THEN** the machine stays on

#### Scenario: Pairing in a replay
- **WHEN** the operator tries to sign in or pair during a replay
- **THEN** nothing is paired, and the screen says to add machines in Settings, Connections

### Requirement: Import Preview Before Any Change
Before anything is saved, Dusk SHALL show the workspaces it found in T3, grouped by project, with their thread and buried-ask counts, and SHALL let the operator rename and merge them. A merge that would loop SHALL be refused. Reading SHALL NOT change anything in T3, and the scan SHALL refuse any statement that could write. Background cleanup SHALL use a subscription the operator already has in T3, ranked by the quota it has left, or run on rules alone, and SHALL NOT ask for another API key.

#### Scenario: Operator declines cleanup
- **WHEN** the operator picks rules only, or no subscription can run cleanup
- **THEN** maintenance runs without a model and spends no tokens

#### Scenario: Operator leaves during the preview
- **WHEN** the operator closes the preview without finishing setup
- **THEN** the real inbox is unchanged and T3 has received nothing

#### Scenario: Host without T3
- **WHEN** no T3 answers on the host
- **THEN** the preview shows a sample and says so

### Requirement: Connectors Screen on the Connector Registry
The connectors screen SHALL list the MCP servers the paired T3 already holds, read from the connectors platform, and SHALL offer GitHub, Linear, Gmail and Slack through OAuth and the import of one MCP settings file. It SHALL search no disk for accounts. When setup is committed, the chosen T3 servers SHALL be turned on. OAuth and file choices SHALL stay requests that Settings, Connectors marks as picked in setup, each still behind its own consent step.

#### Scenario: T3 server chosen in setup
- **WHEN** the operator picks a T3 server and finishes setup
- **THEN** the server is turned on in Connectors, and servers that were not picked are left as they were

#### Scenario: A chosen server cannot be turned on
- **WHEN** a picked T3 server fails to turn on at commit
- **THEN** setup names that server and says where to turn it on, and the other choices stay saved

#### Scenario: Account picked in setup
- **WHEN** the operator picks Gmail in setup and opens Settings, Connectors
- **THEN** Gmail is marked as picked in setup and is not connected until the operator agrees to its access

### Requirement: Quiet Alerts and Phone Pairing
The last screen SHALL turn on alerts for asks that block an agent and for urgent failures, and SHALL leave routine agent turns muted. The committed choices SHALL decide which Tier-1 pushes are sent. Quiet hours SHALL be set in the operator's own time zone. The screen SHALL offer a QR code and a short typed code that pair a phone. Each code SHALL work once, expire after ten minutes, and stop working when a newer code is issued.

#### Scenario: Default alerts
- **WHEN** the operator accepts the suggested alerts
- **THEN** an ask that blocks an agent notifies the phone, and an ordinary completed turn does not

#### Scenario: Pairing code used again
- **WHEN** a QR code that has been used or has expired is scanned
- **THEN** pairing is refused and the operator can create a new code

#### Scenario: Phone redeems a code before it has a session
- **WHEN** the phone app sends a fresh code to the host, which requires an API token, without one
- **THEN** the host marks the phone paired, returns no token, leaves the setup draft's version as it was, and accepts at most ten such attempts a minute
