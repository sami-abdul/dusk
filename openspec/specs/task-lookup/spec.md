# task-lookup Specification

## Purpose
How the plan looks up a task or a pull request that an ask is about, and what it gets to read there.

## Requirements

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

#### Scenario: Before contacting a tracker
- **WHEN** a card names a Linear or Plane ticket or asks for a search
- **THEN** Dusk may contact that tracker only if the card's group has a workspace that lists it, Workstreams places a task or project from it in that group, or no workspace lists it
- **AND** otherwise Dusk omits the tracker from the places searched and sends it neither ticket IDs nor search words

#### Scenario: An entry changes groups or writers
- **WHEN** the settings or Workstreams assign an entry to a different client
- **THEN** Dusk omits it from searches and opened entries, including saved copies
- **AND** a named team or project claim for another client always excludes a task. When Workstreams places the task in the card's group, that takes precedence over ownership of a whole tracker
- **AND** for a task Workstreams cannot place, if any workspace lists the tracker, only the group of its assigned owner may see it. A task without an owner stays out. If no workspace lists the tracker, the task may appear
- **AND** if somebody else last edited the person's words, Dusk treats them as another writer's

#### Scenario: A task that Workstreams has not seen
- **WHEN** another group claims a Linear initiative or Plane module and Workstreams knows only the project or has no record of the task
- **THEN** Dusk omits that task and marks the search incomplete
- **AND** while Workstreams cannot answer who owns an entry, Dusk reports a failed read so it can try again later

#### Scenario: Limited access or a partial search
- **WHEN** a service refuses access to one named entry
- **THEN** Dusk skips it and continues to the next entry
- **AND** a failed search, missing comment page, account failure or rate limit still interrupts the read

#### Scenario: An unreadable search result
- **WHEN** a search includes a row Dusk cannot read
- **THEN** Dusk skips the row, marks the search incomplete and keeps the other results
- **AND** Plane identifiers may begin with digits or letters such as İ and Ş
