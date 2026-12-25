## ADDED Requirements

### Requirement: Setup Map Flags For Disconnect And Opening
While this device is not paired, its entry in `GET /api/environments/setup-map` SHALL include `disconnected: true` when the person has disconnected this device, and SHALL omit `disconnected` otherwise. It SHALL include `opening: true` only when this device has not been disconnected, no pairing failure stands, T3's files are ready, and either T3 is not answering yet or its unconfigured `t3` command is missing; it SHALL omit `opening` in all other cases, including after a failed pairing attempt or when `T3_CLI_BIN` is configured to a missing file.

#### Scenario: Disconnected this device
- **WHEN** the person disconnects this device in Connections
- **THEN** `GET /api/environments/setup-map` reports `disconnected: true` and omits `opening` on this device's entry until the person connects it again

#### Scenario: Opening states
- **WHEN** T3's data folder is ready without a prior pairing failure and T3 is not yet answering, or its unconfigured `t3` command is missing
- **THEN** `GET /api/environments/setup-map` reports `opening: true` on this device's entry

#### Scenario: Refusal or missing configured T3_CLI_BIN
- **WHEN** a pairing attempt on this device has failed, or `T3_CLI_BIN` is configured to a missing file
- **THEN** `GET /api/environments/setup-map` omits `opening` on this device's entry
