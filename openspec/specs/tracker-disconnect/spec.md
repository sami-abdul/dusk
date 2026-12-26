# tracker-disconnect Specification

## Purpose
How disconnecting Linear or Plane stops its settings-file key and clears its items, how an earlier Disconnect survives an upgrade, and how a task stops when the account changes mid-task.

## Requirements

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

### Requirement: An earlier Disconnect survives the upgrade

When a database from a build without the Disconnect record is opened, the system SHALL record, once, each connector the person disconnected on that build, and SHALL NOT hold back a connector that was never disconnected or was connected again afterwards.

#### Scenario: Disconnected on the old build
- **WHEN** Linear's stored status is disconnected and its latest sign of life is the Disconnect's `token_revoked` event
- **THEN** after the upgrade its settings-file key is ignored

#### Scenario: Never disconnected or connected again
- **WHEN** a connector has no Disconnect event, or a later sign-in, key check or successful probe
- **THEN** after the upgrade its settings-file key is read as before

### Requirement: A task stops when the account changes between its requests

A tracker read or change that sends more than one request SHALL check, before each request, that the connector's account is the one the task started with, and SHALL stop with a plain message when it is not.

#### Scenario: Disconnect during a close
- **WHEN** the person disconnects Linear or Plane while a close is looking up the completed state
- **THEN** no write is sent and the change reports that the tracker was disconnected or connected to another account

#### Scenario: Disconnect during a paged read
- **WHEN** the person disconnects while a read is between pages
- **THEN** no further page is requested and the read reports the same message

#### Scenario: Disconnect during a Workstreams read
- **WHEN** the person disconnects Linear or Plane while Workstreams is reading it, including while it waits out a rate limit
- **THEN** no further page, related-item read or retry is sent with the old key, and open Workstreams windows read again

#### Scenario: Disconnect and reconnect of the same settings file
- **WHEN** the person disconnects Linear or Plane and connects the same settings file again while a task that started before is still running
- **THEN** that task sends nothing more, while a sign-in linked meanwhile leaves a settings-file task running

#### Scenario: Window hidden during a Disconnect
- **WHEN** a Workstreams window is hidden when a tracker is disconnected and shows again while an earlier request is still out
- **THEN** that request's answer is dropped and the window reads again

#### Scenario: Read failed after a Disconnect
- **WHEN** a tracker is disconnected and the Workstreams read after it fails
- **THEN** open windows have already taken that tracker's rows off and keep the other trackers' rows

### Requirement: A card change goes out only for the account its item was read with

Each stored tracker item SHALL record which account read it, as a settings-file key with its count of Disconnects or a linked sign-in's generation, and a close or due date change SHALL be refused with a plain message when the account now in use is a different one.

#### Scenario: Account changed since the read
- **WHEN** the item was read with one Linear or Plane account and another one is in use when the person closes it or moves its date
- **THEN** nothing is sent, the person is told the item was read with a different account, and the tracker is read again

#### Scenario: Item stored by an older build
- **WHEN** the item was stored before items recorded their account
- **THEN** the change is refused with a plain message and the tracker is read again, after which the change goes through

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
