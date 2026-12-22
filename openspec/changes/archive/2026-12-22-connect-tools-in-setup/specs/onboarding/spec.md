## ADDED Requirements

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
