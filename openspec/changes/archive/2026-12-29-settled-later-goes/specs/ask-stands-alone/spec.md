## MODIFIED Requirements

### Requirement: Each answer stays with its part
A new reading SHALL keep answered rows settled. The plan SHALL see each row by its own words with the answer and time, or just the fact of an answer for access requests. Within 20,000 characters Dusk SHALL prefer the ask, replies with their run endings, then related messages and recent endings over progress. After the ask only related program messages may appear, at most 80 characters each. Before the ask the existing limits apply. The next three replies after a request for a secret SHALL stay out. A card about access alone SHALL keep ordinary replies. After the third reply, and when earlier messages are unavailable, only likely secrets SHALL be masked.

#### Scenario: A later reading after many scheduled checks
- **WHEN** an older open card gets its first reading after the update and the evidence lies between scheduled checks
- **THEN** settled rows fold with the words that settled them, and once all rows are settled the card closes with the reason in activity and Undo

#### Scenario: Whose words count
- **WHEN** the plan cites the agent for a binding action
- **THEN** Dusk asks once more about those pairs together and accepts only an explicit verdict of over for each row
- **AND** a refused pair stays refused, a missing answer leaves the row open, and the question counts towards the sixty an hour but no thread turn
- **AND** only the person can settle an access request or an action the agent takes by default, even after its deadline

#### Scenario: The cited line has a qualification
- **WHEN** Dusk checks the agent’s evidence
- **THEN** it includes up to 300 characters on each side of the line in that message, masking links and keys before cutting the text
- **AND** those words can invalidate the evidence but cannot prove completion. A change to them lets the plan reconsider an earlier refusal

#### Scenario: The agent mentions the subject without confirming it
- **WHEN** a later sentence asks about the same payment, sets a condition or says it has yet to happen
- **THEN** the row stays open

#### Scenario: A quote shows only the first sentence
- **WHEN** the plan reads a long question again and leaves it out
- **THEN** Dusk matches the original question and keeps its answer, buttons and text to copy

#### Scenario: A cut in a long message
- **WHEN** a reading cites words that settled a row
- **THEN** only a whole sentence of the original can count, and the card and activity show the same evidence
- **AND** for a binding decision the sentence must fit in 1,500 characters and no cut may split a sentence on its line

#### Scenario: A new question
- **WHEN** a reading finds a new request in a later agent message and no card waits for it or shows it
- **THEN** the earlier card stays intact until the person writes again, the check finds nothing in those exact words or the request gets a card. An offer holds nothing
- **AND** with consent to check missed questions, Dusk checks at most two messages per reading, newest first. Only the ending check can supply a verified quote. Readings of the same ending share the check and its cost. Only a request handed over by message ID can stand beside the earlier card. Both can stay open through a restart
- **AND** without consent the earlier card stays and no retry runs. A scheduled run changes nothing

#### Scenario: The check cannot answer
- **WHEN** the check has no room, fails or returns an unusable answer for the first time
- **THEN** Dusk saves the reading and shows its buttons, dates and texts. It keeps the card open, saves no verdict and retries after the usual pause

#### Scenario: A question too long to send or two unusable answers
- **WHEN** the question exceeds 24,000 characters or the ending check twice gives no usable answer about a message
- **THEN** the old card stays open with its buttons, no new card appears and checking stops for that version of the message, even across a restart
- **AND** only an explicit empty quote means the check found nothing
