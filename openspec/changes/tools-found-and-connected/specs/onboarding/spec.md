## MODIFIED Requirements

### Requirement: Connect Tools During Setup
Setup's tools screen SHALL list every service that can be connected on this install except Gmail, and on a Mac a WhatsApp row whose Connect opens the same panel as in Settings, each with its real logo, and each with its own action that finishes the connection on that screen. The screen SHALL ask once before it looks for tools on this computer, and then SHALL say which it found. The user MAY connect any number of services, or none, and continue. Setup SHALL NOT record services to connect later. Settings, Connectors SHALL show what is connected and how. This requirement supersedes "Connectors Screen on the Connector Registry".

#### Scenario: Connect during setup
- **WHEN** the user connects Linear on the tools screen and continues
- **THEN** Linear is connected before setup ends, and Settings, Connectors shows it as connected

#### Scenario: Continue without connecting
- **WHEN** the user continues without connecting anything
- **THEN** setup moves on and nothing is marked for later

#### Scenario: Continue while the scan runs
- **WHEN** the user continues before the scan or a first read has ended
- **THEN** setup moves on at once

#### Scenario: Continue without the scan
- **WHEN** the user never lets Dusk look for tools
- **THEN** every tool can still be connected from its row, and setup moves on

#### Scenario: Replay of setup
- **WHEN** the user replays setup from Settings and presses a tool's button
- **THEN** nothing is connected or disconnected, and the row says where to do it

#### Scenario: Preferences saved by an earlier build
- **WHEN** stored setup preferences still hold connector picks
- **THEN** they load without them, and nothing else in them changes

## REMOVED Requirements

### Requirement: Honest T3 Wording on the Tools Screen
**Reason**: The tools screen no longer asks T3 which tools the agents use, so it has nothing to say about T3.
**Migration**: The settings files of the agent apps name the same tools. See "Scan for Tools on This Computer" in `connector-setup`.
