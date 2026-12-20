## Purpose
Takes a new T3 user from opening Dusk to a working inbox in five screens, showing the value first and changing nothing until the user agrees.

## ADDED Requirements

### Requirement: Five-Screen First Run
On a new install Dusk SHALL show five screens in this order: sample inbox, connect T3, import preview, connectors, then alerts and phone. The operator SHALL be able to go back, skip a screen and finish later, and progress SHALL survive a reload and a server restart.

#### Scenario: Interrupted setup
- **WHEN** the operator reloads the page on the third screen
- **THEN** onboarding opens on the third screen with the earlier choices kept

#### Scenario: Existing install
- **WHEN** an install that already has synced cards upgrades
- **THEN** onboarding does not open by itself, and the operator can start it from Settings

### Requirement: Safe Sample Inbox
The first screen SHALL present invented cards that the operator can approve, answer by voice and mute. Nothing done there SHALL be sent, saved to the real inbox or passed to T3.

#### Scenario: Approving a sample card
- **WHEN** the operator approves a sample card
- **THEN** the card shows what would happen next, and no message, thread change or stored card results

#### Scenario: Host without dictation
- **WHEN** the host cannot transcribe audio
- **THEN** the sample offers a typed answer and shows no microphone button

### Requirement: Import Preview Before Any Change
Before importing, Dusk SHALL show which environments and how many open asks it found, and which asks the cleanup step would merge or leave out. Reading SHALL NOT change anything in T3 until the operator sends something. Cleanup SHALL use a model the operator already has in T3 and SHALL NOT ask for another API key.

#### Scenario: Operator declines cleanup
- **WHEN** the operator turns cleanup off in the preview
- **THEN** every open ask is imported as found and no model is called

#### Scenario: Operator leaves during the preview
- **WHEN** the operator closes the preview without importing
- **THEN** the real inbox is unchanged and T3 has received nothing

### Requirement: Quiet Alerts and Phone Pairing
The last screen SHALL turn on alerts for blockers, sign-ins and broken connectors, and SHALL leave routine agent turns muted. It SHALL offer a QR code that pairs a phone, and each code SHALL work once and expire within minutes.

#### Scenario: Default alerts
- **WHEN** the operator accepts the suggested alerts
- **THEN** an ask that blocks an agent notifies the phone, and an ordinary completed turn does not

#### Scenario: Pairing code used again
- **WHEN** a QR code that has been used or has expired is scanned
- **THEN** pairing is refused and the operator can create a new code
