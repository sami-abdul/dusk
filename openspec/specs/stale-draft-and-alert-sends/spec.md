# stale-draft-and-alert-sends Specification

## Purpose
What Dusk looks up by its ID right before an alert goes out, and what it does when that lookup fails.

## Requirements

### Requirement: Alerts Push Only After A Clean Check
Right before an alert for a card from this device's T3 is pushed, the server SHALL read its thread, and for a request card its row, by ID, and SHALL push only when the thread exists under an allowed title and the request is still active. A failed read SHALL hold the alert until a later check passes.

#### Scenario: Exclusion lookup fails
- **WHEN** a due alert's thread is renamed to an excluded title and the lookups fail
- **THEN** no push goes out

#### Scenario: Question removed before its first push
- **WHEN** a waiting question's row is gone from T3 before its first push
- **THEN** no push goes out

### Requirement: A Failed Request Lookup Is Tried Again
When the lookup by ID of requests missing from the list of open requests fails, the next watch tick SHALL look again, also when the database did not change. A lookup that fails again SHALL wait for the normal schedule.

#### Scenario: Lookup locked
- **WHEN** the lookup by ID fails because the database is locked
- **THEN** the next tick runs the lookup again

#### Scenario: Lookup keeps failing
- **WHEN** the lookup fails again after its retry
- **THEN** later ticks read only the fingerprint until the database changes

### Requirement: IDs Are Looked Up, Not Judged By Shape
The server SHALL quote any T3 ID for a lookup and SHALL NOT refuse one for its characters or length. An ID it cannot hand to the reader SHALL count as unreadable, never as stale or gone. The fingerprint's lists of watched IDs SHALL stay under the reader's argument limit, counted in bytes; IDs left out for size wait for the five-minute read.

#### Scenario: Approval request with a long ID
- **WHEN** an approval request's ID holds `%3A` and runs to hundreds of characters
- **THEN** its alert is pushed

#### Scenario: Good draft in an old thread
- **WHEN** a current draft with such an ID sits in a thread older than the scan window
- **THEN** the first confirmation and the first revision send
