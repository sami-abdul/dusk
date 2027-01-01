## ADDED Requirements

### Requirement: A shown text gives context to a card

The plan SHALL read successful texts shown through T3 in time order on either machine. A step alone SHALL NOT create, change, close or announce a card or count as the newest message. The reading SHALL keep the same limits and continue if the extra linked read fails.

#### Scenario: A draft contains a question

- **WHEN** an agent shows a draft with a question and then asks whether to send it
- **THEN** the first reading can bring the draft and only the request to send it counts

#### Scenario: A shown question asks for access

- **WHEN** an agent asks for a key in a shown text
- **THEN** the same replies stay private as after an ordinary request for a key
- **AND** uncertain history gets the same protection as any other unknown history
