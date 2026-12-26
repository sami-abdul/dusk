## ADDED Requirements

### Requirement: A direct invitation to object

Dusk SHALL treat an agent saying it will act unless the person objects as an ordinary ask in plain words, just as it treats “unless you say otherwise”.

#### Scenario: The agent names the action first
- **WHEN** the agent writes “I will rotate the staging API keys in 30 minutes unless you object first.”
- **THEN** Dusk finds an ordinary ask

#### Scenario: The agent invites an objection first
- **WHEN** the agent writes “Unless you object within 2 hours, I will archive the logs.”
- **THEN** Dusk finds an ordinary ask

### Requirement: Adjacent questions after a lead-in

Dusk SHALL keep both questions in the title when the first sentence also says the agent needs answers.

#### Scenario: Two questions in a paragraph
- **WHEN** the agent writes “I need two answers: Should the export include archived rows? Which currency should the totals use?”
- **THEN** the title includes both questions in order
