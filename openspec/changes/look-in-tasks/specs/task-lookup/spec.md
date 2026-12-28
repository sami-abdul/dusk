## ADDED Requirements

### Requirement: Look up tasks and pull requests
With permission Dusk SHALL let the reader search and open work of any age through connected accounts at Linear, Plane, Jira, GitHub and GitLab. It SHALL use only reading operations, keep the author's identity and omit replies to requests for access. It SHALL give neither search results nor messages from a hidden group or another client.

#### Scenario: A name or link
- **WHEN** an agent names a ticket or links a pull request
- **THEN** Dusk opens that entry with available comments and reviews
- **AND** a bare number only identifies work in the card's repository

#### Scenario: Search by words
- **WHEN** a connected service supports searching for the words the plan requests
- **THEN** Dusk includes closed work and returns up to thirty matching entries
- **AND** it identifies what another person or a program wrote as theirs

#### Scenario: An interrupted look
- **WHEN** an account asks for a pause or has refused the sign-in
- **THEN** Dusk reports that the service could not be read and respects any wait
- **AND** the Inbox goes first and an opened entry can serve another look for ten minutes
