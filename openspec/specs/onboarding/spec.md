# onboarding Specification

## Purpose
What first-run setup's tools screen offers and saves, and the plain words and subscription logos on setup's first and third screens.

## Requirements

### Requirement: Connect Tools During Setup
Setup's tools screen SHALL list every service in the connector catalog except Gmail and the WhatsApp bridge, and a WhatsApp row whose Connect opens the same panel as Settings, each with its real logo where Simple Icons has one, and each with its own Connect action that finishes the connection on that screen. The user MAY connect any number of services, or none, and continue. Setup SHALL NOT record services to connect later. Settings, Connectors SHALL show what is connected and how. This requirement supersedes "Connectors Screen on the Connector Registry".

#### Scenario: Connect during setup
- **WHEN** the user connects Linear on the tools screen and continues
- **THEN** Linear is connected before setup ends, and Settings, Connectors shows it as connected

#### Scenario: Continue without connecting
- **WHEN** the user continues without connecting anything
- **THEN** setup moves on and nothing is marked for later

#### Scenario: Preferences saved by an earlier build
- **WHEN** stored setup preferences still hold connector picks
- **THEN** they load without them, and nothing else in them changes

### Requirement: Honest T3 Wording on the Tools Screen
The tools screen SHALL NOT say that T3 has no MCP servers when Dusk could not ask T3. It SHALL say that Dusk could not ask T3 and what to do, such as pairing on the earlier step.

#### Scenario: Before pairing
- **WHEN** the user reaches the tools screen without pairing this device
- **THEN** the screen says Dusk is not paired with T3 yet, so it cannot read T3's list

### Requirement: Plain Words on Screens One and Three
Screen 1 SHALL explain under its title that Dusk reads the operator's T3 threads and pulls out every ask that needs them, which waits until they answer. Screen 3 SHALL describe the threads it leaves out as threads agents started, SHALL describe background tidying in words a newcomer understands, and SHALL NOT show a read-only pill.

#### Scenario: First screen
- **WHEN** the sample inbox opens
- **THEN** the copy says what Dusk does with T3 threads and how many sample threads need the operator, without the old "nothing here gets sent" line

#### Scenario: Left-out threads
- **WHEN** the scan leaves out threads that agents started
- **THEN** the count is labelled as threads agents started, not as subagents

### Requirement: Every Subscription With Its Logo
Screen 3 SHALL list every subscription that can run tidying, with no fold, each with its provider's own logo when Dusk has one, and SHALL always have one picked when any exists.

#### Scenario: Five subscriptions
- **WHEN** T3 has five subscriptions that can run tidying
- **THEN** all five are listed and the one with the most room is picked
