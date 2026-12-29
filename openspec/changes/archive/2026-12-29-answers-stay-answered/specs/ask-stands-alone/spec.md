## MODIFIED Requirements

### Requirement: A Question Needs Nothing Else
A card SHALL show each thing that an agent asks in a box of its own: what is asked, what it is about, until when, what happens without an answer, what it points at, and its own answers. The number that the agent gave it SHALL stand there, and none where the agent gave none. A time SHALL be on the clock of the person, with the agent's own time and place beside it where the two differ. A text for somebody SHALL stand there whole and word for word, with who gets it and where, with Copy, and with a way to that conversation where Dusk has it. Where the sentence of the plan shares no word with what the agent wrote, the agent's words SHALL stand beside it.

#### Scenario: Two things in one message
- **WHEN** an agent asks where the reviews go, with "browser" or "email" to say, and asks the person to send Nora a text by 18:30 in Istanbul
- **THEN** the card has two boxes
- **AND** the first one offers "Browser" and "Email", and the second one shows the text for Nora with Copy, and 20:30 with "18:30 in Istanbul" beside it for a person in Karachi

#### Scenario: The agent did not give the text
- **WHEN** an agent asks the person to send Nora the text, and no message holds one
- **THEN** the box says that Dusk found no text for Nora in the messages it read, and one press asks the agent for it. The question stays open

#### Scenario: A changed text
- **WHEN** the person changes the text for Nora, sends it by hand and presses "Done"
- **THEN** the agent reads the text that went out
- **AND** the change is still in its place when that answer could not go out

#### Scenario: Another answer while the text is open
- **WHEN** the person changes the text and then picks "Not now" or another answer, also with a key
- **THEN** the text closes and that answer shows as chosen
- **AND** what was changed is there again once the text is opened

#### Scenario: A changed text and "Not now"
- **WHEN** the person has changed the text and puts the question off to Monday
- **THEN** the question says "On its way" until the agent has that answer
- **AND** then the changed text stands in the box of the question, closed, as what "Done" will tell the agent, and "Change the text" opens it as the person left it

#### Scenario: Questions to pass on
- **WHEN** earlier lines say what to ask somebody but give no draft
- **THEN** the card quotes the lines and asks the agent for text ready to copy

## ADDED Requirements

### Requirement: Each answer stays with its part
A new reading SHALL keep answered rows settled. The plan SHALL see each row by its own words with the answer and time, or just the fact of an answer for access requests. Its first page SHALL take up to twenty messages and 20,000 characters, preferring the ask, replies and their run endings, the two latest endings, then recent messages with progress updates last. Routine program messages SHALL take at most 200 characters each. After a request for a secret the next three replies SHALL stay out of the reading even if the agent writes between them. A card about access alone SHALL keep ordinary replies.

#### Scenario: A later reading after many scheduled checks
- **WHEN** the plan names an answered part again while the agent has since confirmed the rest
- **THEN** the card closes with the reason in activity and Undo remains available

#### Scenario: Whose words count
- **WHEN** the plan cites the agent's own later confirmation about the same matter
- **THEN** that can settle a plain request
- **AND** a login, password, outside action, default, dated request or something the person put off still needs the person

#### Scenario: The agent mentions the subject without confirming it
- **WHEN** a later sentence asks about the same payment, sets a condition or says it has yet to happen
- **THEN** the row stays open

#### Scenario: A quote shows only the first sentence
- **WHEN** the plan reads a long question again and leaves it out
- **THEN** Dusk matches the original question and keeps its answer, buttons and text to copy
