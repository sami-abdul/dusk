## ADDED Requirements

### Requirement: Disconnect stops a tracker's settings-file key everywhere

When the person disconnects Linear or Plane, the system SHALL stop reading that tracker's settings-file key in every reader and writer until the person connects it again with that file, and SHALL keep that choice across a restart. The system MUST NOT edit or delete the settings file.

#### Scenario: Disconnect after reading a settings file
- **WHEN** Linear is read through `linear.env` and the person presses Disconnect
- **THEN** the next sync, Workstreams read and tracker change send no request with the file's key

#### Scenario: Connect again with the settings file
- **WHEN** the person connects the tracker again with its settings file
- **THEN** the settings-file key is read again

#### Scenario: Connect again with a key or sign-in
- **WHEN** the person connects the tracker again with a pasted key or a sign-in
- **THEN** that key or sign-in is used and the settings-file key stays ignored

#### Scenario: Never disconnected
- **WHEN** an install reads a settings file and the person never pressed Disconnect
- **THEN** the file is read as before

### Requirement: A disconnected tracker's items go away

When a disconnected tracker has no key to read with, the system SHALL remove its stored items so its triage cards close, and SHALL keep the items when a read fails or times out.

#### Scenario: Pasted key disconnected
- **WHEN** a Linear account connected with a pasted key is disconnected
- **THEN** the next sync removes Linear's items and closes its triage card

#### Scenario: Failed read
- **WHEN** a tracker read fails
- **THEN** its items and cards stay as they were
