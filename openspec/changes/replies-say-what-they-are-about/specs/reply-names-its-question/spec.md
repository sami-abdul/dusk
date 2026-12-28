## ADDED Requirements

### Requirement: A reply says what it is about
Where a reply needs the line that names its question, that line SHALL stand first, in one bracket on one line: the question in the agent's words, whole up to 300 letters, then `About:` with at most 240 letters, then the day and clock time of the message that asked, with the zone. No bracket and no upright bar of the agent's or the plan's words SHALL stand in it. `About:` SHALL be the sentence and the explanation that the card shows for that question, or the title of the card when the answer is for several questions at once. Without a reading, and when the question says too little by itself, it SHALL be the last paragraph, or line of a list, of the agent's own that holds every telling word of the question. A question without a telling word SHALL get the agent's last paragraph, and only when it is the only question of its card. Else there SHALL be no `About:`. It SHALL be left out where it says no more than the question. When a reply needs the line SHALL stay as it was.

#### Scenario: A short question among many
- **WHEN** the agent asks to hear "go", the card shows what it would start, and the person answers after more messages
- **THEN** the agent gets its own words, what they were about and when it wrote them, above the person's words

#### Scenario: No plan has read the card
- **WHEN** a question such as "say go" stands under a paragraph of the agent
- **THEN** the line has that paragraph, cut at the end of a sentence or a word
- **AND** a mail that the agent quotes and a block of code are no such paragraph

#### Scenario: A text by somebody else, or one that hides something
- **WHEN** the message holds a draft below its heading, a mail that was passed on, "Dana wrote: ..." or a table, or the paragraph holds a password or a key
- **THEN** none of that stands behind `About:`

#### Scenario: A word that only begins like another
- **WHEN** the question names a port and the last paragraph is about a portfolio
- **THEN** that paragraph is not taken for it

#### Scenario: A message that reports on several matters
- **WHEN** no plan has read "approve #16", and the agent wrote one line about #16 and more about other matters below it
- **THEN** the line has the one about #16
- **AND** it has no `About:` when nothing in the message holds all that the question names

#### Scenario: Several answers at once
- **WHEN** the person answers several questions of one card with one press
- **THEN** the line names the first of them and has the title of the card

#### Scenario: A reply at the longest that T3 takes
- **WHEN** the line would make the message too long
- **THEN** what stands beside the question is left out first, then the line, and never a word of the person

### Requirement: The agent gets the line that the page showed
A reply SHALL go out with the line that stood in the preview when the person pressed, also over a link, after a wait and when a plan has read the card again since. The server SHALL take that line only when it quotes the question that is answered, as it is asked now or was before a plan read it, and when its time is a time and nothing else. Otherwise the server SHALL write its own line and still send the answer. Where only the `About:` is one that the server does not know for this question, its own SHALL take that place.

#### Scenario: The reading changes in between
- **WHEN** the person presses Send and the plan words the question anew before the message leaves
- **THEN** the agent gets the line from the preview, letter by letter

#### Scenario: A line about another question
- **WHEN** a page sends the line of another question, or words that nobody wrote about this one
- **THEN** the agent gets the server's own line above the answer

### Requirement: Only the question of the line counts
Every reader of a reply SHALL take the question from the line, and the person's words from below it. What the line says beside the question SHALL NOT count as an answer, a day, a lane or a confirmation, and SHALL NOT go to a plan as words of the person. Lines of earlier versions SHALL name their question as before. Two tries of one reply SHALL be the same when the question and the person's words are.

#### Scenario: The context holds an answer
- **WHEN** what the line says beside the question holds "go", "yes", "done" or "tomorrow" and the person asks something back
- **THEN** the question stays open and no day moves

#### Scenario: A second try with other context
- **WHEN** a reply may have arrived and goes out again after the plan read the card anew
- **THEN** Dusk finds the first one in T3 and sends nothing twice

#### Scenario: A line from before the update
- **WHEN** a thread holds a reply whose line was cut at 100 letters
- **THEN** it still answers its question

#### Scenario: A second try after the update
- **WHEN** an earlier version sent an answer whose question holds an upright bar or a link, and the person sends it again
- **THEN** Dusk finds the first one in T3, and sends the answer once when none arrived
