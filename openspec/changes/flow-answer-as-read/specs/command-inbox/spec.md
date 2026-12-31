## ADDED Requirements

### Requirement: Close consecutive rows and keep names intact

The inbox SHALL accept Done on consecutive rows of one card. Chat and activity SHALL display Flow names as written.

#### Scenario: Close another row immediately

- **WHEN** pressing Done opens another row of the same card
- **THEN** Done works on that row immediately

#### Scenario: A Flow name contains formatting marks

- **WHEN** chat or activity shows the name
- **THEN** the marks appear literally and ordinary card titles still use Markdown
