## ADDED Requirements

### Requirement: Drafts Send Only While Current In T3
Right before a draft is confirmed or sent back for revision, the server SHALL read T3 by ID in one statement and SHALL send only when the draft's source message is present, no later draft for the same person and channel follows it, and no later user message follows it in that thread. In every other case, including a read that fails, it SHALL send nothing, and a retry SHALL read again.

#### Scenario: Source message deleted
- **WHEN** a draft's source message is gone from T3 and the person confirms the draft
- **THEN** the confirmation is refused and nothing is sent, also on a retry

#### Scenario: Replacement lands during the earlier read
- **WHEN** a replacement draft lands while the read before the send is out
- **THEN** the confirmation is refused and nothing is sent

#### Scenario: Draft edited in place
- **WHEN** T3 edits a draft's source message in place, with no new message or time
- **THEN** the confirmation is refused and nothing is sent

#### Scenario: A good draft in an old thread
- **WHEN** a draft is still the newest for its person and channel in a thread older than the scan window
- **THEN** the confirmation sends

#### Scenario: Revision of a draft that is no longer pending
- **WHEN** a revision is asked for a draft that is archived or already sent
- **THEN** it is refused and nothing is sent

### Requirement: Alerts Push Only After A Clean Check
Right before an alert for a card from this device's T3 is pushed, the server SHALL read its thread, and for a request card its row, by ID, and SHALL push only when the thread exists under an allowed title and the request is still active. A failed read SHALL hold the alert until a later check passes.

#### Scenario: Exclusion lookup fails
- **WHEN** a due alert's thread is renamed to an excluded title and the lookups fail
- **THEN** no push goes out

#### Scenario: Question removed before its first push
- **WHEN** a waiting question's row is gone from T3 before its first push
- **THEN** no push goes out

### Requirement: A Failed Request Lookup Is Tried Again
When the lookup by ID of requests missing from the list of open requests fails, the next watch tick SHALL look again, also when the database did not change.

#### Scenario: Lookup locked
- **WHEN** the lookup by ID fails because the database is locked
- **THEN** the next tick runs the lookup again
