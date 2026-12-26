## ADDED Requirements

### Requirement: Asks Under RUNNING Or DONE On A Linked Machine
What a message under `RUNNING` or `DONE` asks SHALL make the same card for a thread of a linked machine as for one of this computer: the same points, priority, defaults and alerts. A linked thread SHALL have at most one such card beside its newest question, and the next message with a `Needs operator:` line SHALL replace it. It SHALL NOT close a question that the agent stopped for, nor be hidden by one. When the agent stops for something newer, both SHALL close with the reason that the agent asked again on a newer card, with the same line in Recent activity as for this computer. Words a person types in T3 SHALL close a card under `RUNNING` or `DONE` only when they fit what it asks. What another card of the thread asks already SHALL have no card of its own. A question in plain words SHALL go on with such a card only when it asks every point there, and otherwise have a card beside it. A message under `RUNNING` or `DONE` that holds a draft SHALL have a card with its text.

On a linked thread a newer question that the agent stops for SHALL also take the place of a card in Later, of a failed run that asks nothing, and of a draft that the agent stopped for. That draft SHALL go on waiting under Drafts in Comms. A question that an earlier version left out SHALL stay away when the card of its message was answered, because the answer ended the ask there.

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
- **WHEN** a question waits in a thread on a linked machine, and the thread ends ten more runs with `DONE` and another wish each time
- **THEN** the question and the newest wish are open, and the nine wishes before it are closed

#### Scenario: Asked twice, and then something else
- **WHEN** an agent on a linked machine stops for a question, ends a later run with `DONE` and the same question, and then stops for another one
- **THEN** only the last question is open, and the first is closed because the agent asked again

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
