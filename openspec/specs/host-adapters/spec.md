# host-adapters Specification

## Purpose
Keeps integrations that exist only on some hosts optional: quota readings, the watch bridge, a local vault and local dictation. The product has to run the same way on a host that has none of them.

## Requirements

### Requirement: Optional Host Integrations
The server SHALL reach quota readings, the watch bridge, the local vault and local dictation only through optional adapters. An adapter whose tool or folder is absent SHALL return an empty result and report itself unavailable, and SHALL NOT throw, start a process, raise an alert or log an error.

#### Scenario: Host with none of the tools
- **WHEN** the server syncs on a host that has none of these tools or folders
- **THEN** the sync completes, and no health check, inbox card or log line mentions them

#### Scenario: Tool installed later
- **WHEN** a tool appears at its configured path while the server is running
- **THEN** the next sync uses it without a restart

#### Scenario: Installed tool stops working
- **WHEN** a tool that is present fails or its file cannot be read
- **THEN** the fault is reported as before, and alerts raised earlier stay open until a good reading arrives

#### Scenario: Dictation without all of its parts
- **WHEN** the dictation worker's script is there and its Python packages are not
- **THEN** dictation is reported as unavailable, because every recording would fail

### Requirement: No Unrequested Reading
The server SHALL read a vault only from a folder the operator configured, or from the default folder when that folder carries the vault's own sync file. It SHALL NOT search the disk for tools, vaults or accounts.

#### Scenario: Unrelated folder with the default name
- **WHEN** the home folder contains a `vault` folder without the vault's sync file, and no vault is configured
- **THEN** the server does not list or open anything in it, does not serve its files, and reports no vault

#### Scenario: Configured vault
- **WHEN** the operator's settings name a vault folder
- **THEN** the server reads it as before

### Requirement: Capabilities in the Health Endpoint
`GET /api/health` SHALL add a `capabilities` object with the booleans `quota`, `watch`, `vault` and `voice`, and SHALL keep every field it already returned. The object SHALL NOT contain paths, account names or error text, because the endpoint needs no sign-in.

#### Scenario: Host without the optional tools
- **WHEN** a client requests `/api/health` on a host with none of the optional tools
- **THEN** the response is 200 with its earlier fields unchanged and all four capabilities false

#### Scenario: Token-protected host
- **WHEN** a client without a session requests `/api/health` on a host that requires a token
- **THEN** it receives the capability booleans and nothing else about the host's tools
