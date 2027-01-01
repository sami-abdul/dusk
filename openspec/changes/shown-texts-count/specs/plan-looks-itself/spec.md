## ADDED Requirements

### Requirement: A look can open shown texts

A look SHALL search and open shown texts as the agent's words and protect replies after a shown request for access. A look reads shown texts throughout local history and only in the four newest parts over a link, where older parts give messages alone. A step identifier SHALL NOT become a message link.

#### Scenario: A draft stands far back

- **WHEN** a card refers to a draft shown thousands of messages ago on this computer
- **THEN** a look can bring its exact words without a link to a missing message

#### Scenario: The linked thread has more than four parts

- **WHEN** a look reaches the fifth part
- **THEN** it continues from the same cursor with messages alone and judges replies there from those messages
- **AND** this switch leaves the look complete
- **AND** a refresh starts counting again at the newest part
