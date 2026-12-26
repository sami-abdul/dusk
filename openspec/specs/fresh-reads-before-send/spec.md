# fresh-reads-before-send Specification

## Purpose
Why no message and no alert goes out on old knowledge: Dusk reads T3 again right before it sends.

## Requirements

### Requirement: Sends Decide On A Fresh Read
Every path that sends a message to T3 on the person's behalf SHALL read T3 past any kept answer before it decides, either the ask's thread by ID or a full watch read, and SHALL send nothing when that read fails.

#### Scenario: A draft replaced during a running run
- **WHEN** a running assistant replaces a draft and the person confirms the old one
- **THEN** the confirmation is refused with 409 and nothing is sent

#### Scenario: The read fails
- **WHEN** the fresh read before a send fails
- **THEN** the send is refused with 503 and nothing is sent

### Requirement: Pushes Decide On A Fresh Read
A push for a card from this device's T3 SHALL follow a read that reused no kept answer.

#### Scenario: Thread renamed to an excluded title of the same length
- **WHEN** a thread with a waiting push is renamed to an excluded title
- **THEN** no push goes out for it

### Requirement: Kept Answers Stay Honest
The fingerprint SHALL change when an ask or draft message in a running run changes, when a row behind an open card or request changes or disappears, and kept answers SHALL expire by a clock that does not run backwards.

#### Scenario: A new draft during a run
- **WHEN** a running assistant writes a new draft
- **THEN** it shows on the next watch tick

#### Scenario: A request removed after it finished
- **WHEN** a request row is removed from T3
- **THEN** its card closes

#### Scenario: Clock moved backwards
- **WHEN** the system clock moves back
- **THEN** kept answers still expire five minutes after they were read

#### Scenario: A failed read with no database change
- **WHEN** a read fails and the database file does not change
- **THEN** the next watch tick reads T3
