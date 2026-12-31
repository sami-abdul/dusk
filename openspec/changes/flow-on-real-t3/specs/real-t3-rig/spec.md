## ADDED Requirements

### Requirement: Try Flow with both T3 versions

The check SHALL run Flow alone and in the full check, once with each T3 version next to the inbox. It SHALL compare answers with the exact messages in T3 and report each point separately.

#### Scenario: The server imports a shared script

- **WHEN** the rig installs a build with a `scripts/lib` directory
- **THEN** it installs that build's library at the same relative path and keeps no files from a previous build

#### Scenario: The shop supplies a list

- **WHEN** the check starts without a file and then adds one
- **THEN** it checks the tab, counts, order and alerts before and after the change

#### Scenario: The person answers

- **WHEN** the page or an inbox card sends an answer, someone undoes it, the server restarts or T3 goes away
- **THEN** the check compares the card, the page and the messages, and rejects missing or repeated deliveries

#### Scenario: T3 takes time to reconnect

- **WHEN** T3 returns after 90 seconds away
- **THEN** the check waits for automatic reconnection and reports either one delivery with a closed card or no delivery with the words and reason on an open question

#### Scenario: The program revises the list

- **WHEN** the shop revises, moves, removes or restores a question, names a thread or loses the file
- **THEN** the check follows card identity, postponement, alerts and file health

#### Scenario: Thousands of points

- **WHEN** the page opens a list of 2,500 points and 80 questions
- **THEN** the check times the page, a color and a card separately and fails any that take more than a second
