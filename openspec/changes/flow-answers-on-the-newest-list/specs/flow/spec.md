## ADDED Requirements

### Requirement: Flow checks the newest file for each answer

Flow SHALL check the file after Undo before choosing a thread and again after asking T3 before dispatch. It SHALL send only with a successful check and the same question.

#### Scenario: The writer changes a thread ID before the first try

- **WHEN** a new file assigns the same thread name a new ID before Undo ends
- **THEN** the answer goes once to the new ID and never to the old ID

#### Scenario: The writer changes the ID during the try

- **WHEN** the ID changes while Flow asks T3 about the chosen thread
- **THEN** the words come back without a send

#### Scenario: The file cannot be read

- **WHEN** the newest file cannot be read
- **THEN** Flow retries within the existing two minutes and sends only if the file recovers and the answer still fits
- **AND** on expiry Flow returns the words with the file problem or the existing warning if an earlier send might have arrived
