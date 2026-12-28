## MODIFIED Requirements

### Requirement: Each answer stays with its part
A new reading SHALL keep answered rows settled. The plan SHALL see each row by its own words with the answer and time, or just the fact of an answer for access requests. Within 20,000 characters Dusk SHALL prefer the ask, replies with their run endings, then related messages and recent endings over progress. After the ask only related program messages may appear, at most 80 characters each. Before the ask the existing limits apply. The next three replies after a request for a secret SHALL stay out. A card about access alone SHALL keep ordinary replies. The request must name the secret within four words of asking for it. After the third reply, and when earlier messages are unavailable, only likely secrets SHALL be masked.

#### Scenario: A later reading after many scheduled checks
- **WHEN** an older open card gets its first reading after the update and the evidence lies between scheduled checks
- **THEN** settled rows fold with the words that settled them, and once all rows are settled the card closes with the reason in activity and Undo

#### Scenario: Whose words count
- **WHEN** the plan cites the agent for a binding action
- **THEN** Dusk asks once more about those pairs together and accepts only an explicit verdict of over for each row
- **AND** a refused pair stays refused, a missing answer leaves the row open, and the question counts towards the sixty an hour but no thread turn
- **AND** access and pending automatic actions still need the person and a moved row stays

#### Scenario: The agent mentions the subject without confirming it
- **WHEN** a later sentence asks about the same payment, sets a condition or says it has yet to happen
- **THEN** the row stays open

#### Scenario: A quote shows only the first sentence
- **WHEN** the plan reads a long question again and leaves it out
- **THEN** Dusk matches the original question and keeps its answer, buttons and text to copy

#### Scenario: A new question
- **WHEN** the plan finds a different request in a later message
- **THEN** only the latest eligible ending holds the old card until its check finds nothing or it has its own card. With no agreement, an older message or a message for another agent the old card closes
- **AND** settled rows fold while the check waits
