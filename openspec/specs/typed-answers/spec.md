# typed-answers Specification

## Purpose
How words that a person typed as an answer go out, and what happens to them when the page or the card changes first.

## Requirements

### Requirement: Typed Answers Outlast Another Reading
An answer in the person's own words, and a "Not now", SHALL go out while the agent's ask is the same message with the same text, however the plan has cut it into questions since the person saw it. When the card no longer has that question as one, the reply SHALL name the agent's words that the person had before them, with the number of the question where it has one. The server SHALL take those words from the agent's message. What the page sends SHALL only find them there, and when they are not in it the answer SHALL be refused. This SHALL hold over a link and through T3 on this computer, and also when the plan reads the card while the answer is on its way.

Where the message holds these words more than once, the answer SHALL go to the question at the place where the person saw it, as its number and its order among those with the same words tell. The reply SHALL say that number or that order. When the place is not certain, the answer SHALL go out only to a question that did not change, with as many questions in its words as before, and SHALL be refused otherwise. The place of a question in the list of the card SHALL decide nothing once the plan has read the card again.

On the card such an answer SHALL settle, or put off, each question whose words lie within what was answered. A question that also asks something else SHALL stay open. A press of an answer that the plan offered, of a word in quotation marks that the agent asked for, of a default, of an approval or of "Done" SHALL stay refused after another reading. A question for a password or a key SHALL keep its own rules.

#### Scenario: Two parts became one question
- **WHEN** the person types an answer to one part of a question, and the plan has joined the parts by then
- **THEN** the agent gets the answer with the words of that part, and the joined question stays open

#### Scenario: One question became two
- **WHEN** the person types an answer to a whole question, and the plan has split it by then
- **THEN** the agent gets one answer with the words of the whole question, and both parts are settled

#### Scenario: Not now after another reading
- **WHEN** the person puts a question off to a day, and the plan has split it by then
- **THEN** the agent hears of it once, and each part waits for that day

#### Scenario: A second try after another reading
- **WHEN** the agent got an answer, nobody heard of that, and the plan has read the card again before the same answer is sent once more
- **THEN** the agent has it once, whichever label the question has by now

#### Scenario: A button after another reading
- **WHEN** the person presses an answer that the plan offered, and the plan has read the card again by then
- **THEN** nothing goes out

#### Scenario: A quoted word after another reading
- **WHEN** the agent asks to hear "fix it", the person presses that word before the plan has read the card, and the plan has worded the question anew by then
- **THEN** nothing goes out, neither the word nor an answer typed beside it, and the card asks again

#### Scenario: Words that the agent never wrote
- **WHEN** an answer names words that are not in the agent's message
- **THEN** nothing goes out

#### Scenario: The agent changed its text
- **WHEN** the agent changes its message before the answer goes out
- **THEN** nothing goes out for a question that changed with it, nor for one that the plan has cut another way, also where the new text still has its words

#### Scenario: Two questions in the same words
- **WHEN** the agent asks "Which day?" for the hall and for the barn, the person answers for the hall, and the plan has read the card again by then
- **THEN** the answer goes out for the hall alone, and the question for the barn stays open

#### Scenario: Another question was read anew
- **WHEN** the agent asks "Which day?" in its report and once more at the end, the person answers it, and the plan has read only another question of the card anew by then
- **THEN** the answer goes out for this question

#### Scenario: Nobody can tell which question it was
- **WHEN** the agent asks "Which day?" three times, the card that the person saw had two of them, and the plan has read the card again by then
- **THEN** nothing goes out, and the words stay with the person

### Requirement: A Failed Send Gives Way To The Next
A message that was not sent SHALL give way to a new Send that answers every question it answered which is still open, and that has its note, its files and its lane where it had them. For the same question the newer answer SHALL count. Typed words of the old message that are not in the new one SHALL be offered with Copy by the notice that says that the new one was sent.

When the old message holds more, nothing SHALL go out. The notice SHALL say first why the old one was not sent, in the words that stand under the conversation, and SHALL have one button that brings it back into the box beside what stands there. For the same question what stands in the box SHALL count, and older words for it SHALL be offered with Copy.

No notice SHALL show what the person typed for a question about a password, a key or a code.

A message that may have arrived SHALL give way to nothing.

#### Scenario: The same answers again
- **WHEN** an answer in the person's own words was refused, and they give the same answers and press Send again
- **THEN** the answers go out once, and the refused message is gone

#### Scenario: Other words for the same question
- **WHEN** the person types other words for the question of a refused message and presses Send
- **THEN** the newer words go out, and the notice that says so has the older ones to copy

#### Scenario: Another word for a password
- **WHEN** the refused answer was for a password, and the person types another one and presses Send
- **THEN** the newer one goes out, and no notice shows the older one

#### Scenario: The old message had a note
- **WHEN** a refused message has a note, and the person answers its question again without one and presses Send
- **THEN** nothing goes out, the notice says why the first one was refused, and its button puts the note back beside the new answer

#### Scenario: A message that may have arrived
- **WHEN** a message stopped after a try that may have brought it to T3, and the person answers the same question again
- **THEN** nothing goes out, and the notice says to look at that one first
