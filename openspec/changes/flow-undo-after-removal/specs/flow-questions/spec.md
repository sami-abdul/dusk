## ADDED Requirements

### Requirement: Undo after removal

A question that leaves Flow before its waiting answer is withdrawn SHALL close as a missing question without showing the withdrawn answer.

#### Scenario: The list changes during Undo

- **WHEN** a question leaves after a press and the person takes back that press in time
- **THEN** the card records that the question left and stays out of Closed
- **AND** it returns without an answer or an alert if the list asks it again
