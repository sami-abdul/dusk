## Purpose
Takes a new T3 user from opening Dusk to a working inbox in six screens, showing the value first and changing nothing until the user agrees.

## ADDED Requirements

### Requirement: Six-Screen First Run
On a new install Dusk SHALL show six screens in this order: sample inbox, connect T3, the plan for tidying, connectors, the operator's workstreams, then alerts and phone. Without T3 on this computer it SHALL leave out the screen for the plan, as "Without T3 Setup Asks For No Plan" says. The operator SHALL be able to go back, skip setup and finish later. Progress SHALL be stored on the server, so it survives a reload and a server restart and a phone sees the same state as a desktop. Choices SHALL stay a draft until the last screen commits them, except what counts at once: a machine or a tool that is connected, the choice for alerts in this browser, and what the operator changes in the list of workstreams. A write from a window holding an older version SHALL be refused.

#### Scenario: Interrupted setup
- **WHEN** the operator reloads the page on the third screen
- **THEN** onboarding opens on the third screen with the earlier choices kept

#### Scenario: Skipping setup
- **WHEN** the operator skips setup or presses Escape
- **THEN** the draft is not committed, and nothing in the running inbox changes but for what counted at once

#### Scenario: Existing install
- **WHEN** an install that already has synced cards upgrades
- **THEN** onboarding does not open by itself, and the operator can start it from Settings

#### Scenario: Replay from Settings
- **WHEN** the operator runs setup again from Settings
- **THEN** it starts on the first screen and saves nothing it is shown

### Requirement: Safe Sample Inbox
The first screen SHALL present invented cards that the operator can approve, answer by voice and hide. The voice answer SHALL be a rehearsal that records no audio. Nothing done there SHALL be sent, saved to the real inbox or passed to T3, and the screen SHALL make no request to the server.

#### Scenario: Approving a sample card
- **WHEN** the operator approves a sample card
- **THEN** the card shows what would happen next, and no message, thread change or stored card results

#### Scenario: Voice answer on any host
- **WHEN** the operator holds Space on the voice card, on a host with or without dictation
- **THEN** a sample transcript is queued, and no audio is recorded, uploaded or transcribed

### Requirement: Connect Screen on Live Machines
The connect screen SHALL list this device, every machine in Settings, Connections and every machine T3 links to. In a first run it SHALL connect them, and take a pairing link or code for another, through the same service as Settings. A replay SHALL read the live machines but SHALL NOT pair or change anything, and SHALL show sample machines only when no other machine is known.

#### Scenario: Connecting during setup
- **WHEN** the operator connects a machine on the connect screen
- **THEN** the screen says when it is connected or why it is not, and Settings, Connections shows the same

#### Scenario: Machine left out
- **WHEN** the operator goes on without a machine that is connected already or not
- **THEN** the machine stays as it was

#### Scenario: Pairing in a replay
- **WHEN** the operator opens the connect screen during a replay
- **THEN** nothing on it pairs or changes a machine

### Requirement: Setup Only Reads T3
Reading T3 for setup SHALL NOT change anything in T3, and the scan SHALL refuse any statement that could write. Background cleanup SHALL run on the subscription in T3 that the operator picked, and SHALL NOT ask for another API key. The quota each has left SHALL only decide in which order they are offered or stand in.

#### Scenario: Operator leaves before the end
- **WHEN** the operator closes setup on the screen with their workstreams
- **THEN** the cards in the real inbox are unchanged and T3 has received nothing

### Requirement: Quiet Alerts and Phone Pairing
The last screen SHALL suggest alerts for asks that block an agent and for urgent failures, and SHALL leave routine agent turns muted. Whether this browser gets any is a choice of its own, as "The Last Screen Turns Alerts On" says. The committed choices SHALL decide which Tier-1 pushes are sent. Quiet hours SHALL be set in the operator's own time zone. The screen SHALL show how Dusk gets on a phone, with the code that `phone-access` describes.

#### Scenario: Default alerts
- **WHEN** the operator accepts the suggested alerts and turns alerts on
- **THEN** an ask that blocks an agent notifies the phone, and an ordinary completed turn does not

#### Scenario: A phone signs in during setup
- **WHEN** a phone signs in with the code while setup is open
- **THEN** the setup draft's version stays as it was, so the next choice saves
