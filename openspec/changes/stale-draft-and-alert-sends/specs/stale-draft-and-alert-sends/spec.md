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

### Requirement: IDs Are Looked Up, Not Judged By Shape
The server SHALL quote any T3 ID for a lookup and SHALL NOT refuse one for its characters or length. An ID it cannot hand to the reader SHALL count as unreadable, never as stale or gone. The fingerprint's lists of watched IDs SHALL stay under the reader's argument limit; IDs left out for size wait for the five-minute read.

#### Scenario: Approval request with a long ID
- **WHEN** an approval request's ID holds `%3A` and runs to hundreds of characters
- **THEN** its alert is pushed

#### Scenario: Good draft in an old thread
- **WHEN** a current draft with such an ID sits in a thread older than the scan window
- **THEN** the first confirmation and the first revision send

### Requirement: Only Real Signals Retire A Draft
A later message SHALL retire a draft when it is the operator's and holds a word of stopping or changing, or is not housekeeping or a general follow-up question. The inbox's own confirm and revision messages SHALL NOT retire another draft. A later draft for the same person and channel SHALL replace it when it says so, says it is a revised or new version, or closes with the same ask. Messages of a rolled-back run SHALL count as gone. A long tail of rows SHALL be read on, not taken as proof.

#### Scenario: Two channels for one person
- **WHEN** the WhatsApp draft for a person is confirmed and the Email draft for the same person is confirmed next
- **THEN** both send

#### Scenario: Hold off
- **WHEN** the operator writes "hold off" after a draft
- **THEN** the draft is refused on every try

#### Scenario: Many pings
- **WHEN** 201 status pings follow a good draft
- **THEN** it still sends
