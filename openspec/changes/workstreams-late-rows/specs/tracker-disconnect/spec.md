## ADDED Requirements

### Requirement: A Workstreams answer asked for before a Disconnect is never shown

A Workstreams window SHALL cancel the request it has out when the first event naming a disconnected tracker arrives, and SHALL not show that request's answer.

#### Scenario: Earlier answer lands before the reload
- **WHEN** a request sent before a Disconnect answers after the event that takes the tracker's rows off and before the reload event
- **THEN** the disconnected tracker's rows stay off

#### Scenario: Reload event never arrives
- **WHEN** a Workstreams window gets the Disconnect event but not the reload that follows it, as when the live stream dropped
- **THEN** the window reads again by itself after a short wait

### Requirement: The stored read account reveals nothing about the key

The account a tracker item was read with SHALL be stored as a hash keyed by a secret kept outside the database, and stamps written without that key SHALL be treated like rows that recorded no account.

#### Scenario: Copy of the database
- **WHEN** someone holds a copy of the database and a candidate settings-file key
- **THEN** the stored account does not let them check the key without the install's connector key

#### Scenario: Stamp from the previous build
- **WHEN** a tracker item holds an account stamp written before stamps were keyed
- **THEN** the stamp is cleared on open, a change to the item is refused once with a plain message, and after the next read the change goes through

#### Scenario: Restart
- **WHEN** the service restarts with the same connector key
- **THEN** stored stamps still match and changes go through; a stamp made with another key reads as not read since, not as another account

#### Scenario: Row kept from a malformed answer
- **WHEN** a read lists an item but its answer is malformed, so the stored row is kept
- **THEN** the row takes the account of that read, so a change to it is not refused for good
