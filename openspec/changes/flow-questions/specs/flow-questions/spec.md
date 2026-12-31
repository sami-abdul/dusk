## Purpose

Show the agent questions that still need a person's answer in Flow.

## ADDED Requirements

### Requirement: The question owns its card

Each agent question SHALL have one stored decision card by question ID. The card SHALL keep the question and subject, have no thread or group, count today and follow other cards under Flow in question order. Standard questions SHALL have no card.

#### Scenario: A question moves or changes words

- **WHEN** the list changes where a question stands or what it says
- **THEN** it keeps the same card and any postponement

#### Scenario: Another way to answer

- **WHEN** an older page tries to answer or close the card outside Flow
- **THEN** the server refuses and directs the person to Flow without starting an agent

#### Scenario: Select all

- **WHEN** a person selects cards together
- **THEN** Flow questions stay out of the selection and the server moves the other cards in a mixed batch

#### Scenario: Tidying

- **WHEN** tidying, a plan or a rule runs
- **THEN** it cannot change, hide, merge or settle a Flow question

### Requirement: Cards follow the list and its answers

Cards SHALL close with the answer while it stands and when the question leaves. They SHALL return after Undo, failure or expiry if the question remains.

#### Scenario: The file goes away

- **WHEN** the list cannot be read
- **THEN** cards follow the last good list until restart, then close quietly until the list returns

#### Scenario: Closed history

- **WHEN** a question leaves or the list is unavailable at startup
- **THEN** only an answered question belongs in Closed and automatic closures take no places there

#### Scenario: Delivery after removal

- **WHEN** an answer comes back after its question leaves
- **THEN** Closed omits that question and the phone stays quiet
- **AND** a delivered answer keeps its original date and words if the question reopened after a day and then left

#### Scenario: First reading in progress

- **WHEN** a restart leaves Dusk waiting for a folder or a file
- **THEN** it keeps the existing cards as they stand and holds their pending alerts until the reading ends

#### Scenario: No list

- **WHEN** the person has never set a file
- **THEN** there is no card, heading, alert or change to counts

### Requirement: New questions arrive together

The first list, repeats and returning questions SHALL be quiet. New questions on a later list SHALL alert together under the usual settings.

#### Scenario: Pending alert

- **WHEN** a question disappears temporarily during quiet hours
- **THEN** a pending alert survives its return and an alert already delivered stays silent

#### Scenario: Rollback

- **WHEN** an earlier server starts after the first list
- **THEN** its alert log already covers the quiet cards

#### Scenario: Delivery fails

- **WHEN** the person's answer comes back
- **THEN** the question opens and alerts once
