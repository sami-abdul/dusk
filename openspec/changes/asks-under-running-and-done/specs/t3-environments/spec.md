## ADDED Requirements

### Requirement: Asks Under RUNNING Or DONE On A Linked Machine
What a message under `RUNNING` or `DONE` asks SHALL make the same card for a thread of a linked machine as for one of this computer: the same points, priority, defaults and alerts. A report SHALL be replaced by the next message with a `Needs operator:` line. It SHALL NOT close a question of a `NEEDS YOU` message, nor be hidden by one. Words a person types in T3 SHALL close it only when they fit what it asks. A linked thread SHALL keep its ten newest questions under `DONE`. One that another card of the thread asks already SHALL have no card of its own, and SHALL get one when that card goes without an answer. A message that holds a draft SHALL always have a card with its text.

#### Scenario: A report every hour on a linked machine
- **WHEN** an agent on a linked machine writes the same four questions every hour in slightly other words
- **THEN** at every hour there is one card with four points

#### Scenario: A question and a report
- **WHEN** a question under `NEEDS YOU` waits and the agent reports under `RUNNING` with another question
- **THEN** both cards are open

#### Scenario: Something else typed in T3
- **WHEN** a report waits on a linked machine and the person types words there that speak of something else
- **THEN** its card stays open

#### Scenario: A schedule that ends with DONE
- **WHEN** a thread on a linked machine ends its eleventh run with `DONE` and yet another question
- **THEN** the ten newest are open, and the oldest is closed

#### Scenario: Asked twice, and then something else
- **WHEN** an agent on a linked machine stops for a question, ends a later run with `DONE` and the same question, and then stops for another one
- **THEN** both questions are on the list, each on one card

#### Scenario: A draft while the agent goes on
- **WHEN** a question waits, and the agent on the linked machine closes with `RUNNING` and a draft to somebody
- **THEN** the draft has a card with its text
- **AND** when a later message holds a newer text to the same person, the thread offers only that one

#### Scenario: A failed run after a report
- **WHEN** the run after a report fails
- **THEN** the failure has its own card and the report's card stays

#### Scenario: Connected now
- **WHEN** the person connects a machine whose threads ended with `DONE` and a wish weeks ago
- **THEN** those wishes make no cards, and a thread whose newest report still asks something makes one card without an alert
