# reply-names-its-question Specification

## Purpose
What the line above a reply to an agent says, and how Dusk reads it back.

## Requirements

### Requirement: A reply says what it is about
Where a reply needs the line that names its question, that line SHALL stand first, in one bracket on one line: the question in the agent's words, whole up to 300 letters, then `About:` with at most 240 letters, then the day and clock time of the message that asked, with the zone. No bracket and no upright bar of the agent's or the plan's words SHALL stand in it. `About:` SHALL be the sentence and the explanation that the card shows for that question, or the title of the card when the answer is for several questions at once. Without a reading there SHALL be no `About:`, and neither where what the plan says of the question or the title holds a password or a code. It SHALL be left out where it says no more than the question. When a reply needs the line SHALL stay as it was.

#### Scenario: A short question among many
- **WHEN** the agent asks to hear "go", the card shows what it would start, and the person answers after more messages
- **THEN** the agent gets its own words, what they were about and when it wrote them, above the person's words

#### Scenario: No plan has read the card
- **WHEN** the agent asked to hear "go" and no plan has read that
- **THEN** the line has the question and the time of the message, and the agent finds its own message by these

#### Scenario: A reading that names a password
- **WHEN** what the plan says of a question holds a password
- **THEN** the line has no `About:`, in the preview and in the message

#### Scenario: Several answers at once
- **WHEN** the person answers several questions of one card with one press
- **THEN** the line names the first of them and has the title of the card

#### Scenario: A reply at the longest that T3 takes
- **WHEN** the line would make the message too long
- **THEN** what stands beside the question is left out first, then the line, and never a word of the person

### Requirement: The server writes the line
The server SHALL write the line above a reply itself, and SHALL take no words for it from the page. The preview SHALL be made by the same function, with the times in the same zone, which the page names with the reply. When a plan reads the card between the look and the press, the newer line SHALL go out.

#### Scenario: The person sends what the preview shows
- **WHEN** the person presses Send in a browser in Berlin
- **THEN** the agent gets the line from the preview, with the time in Berlin

#### Scenario: The reading changes in between
- **WHEN** a plan reads the card after the person looked and before the message leaves
- **THEN** the agent gets the person's words with the line of the new reading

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
