# plan-looks-itself Specification

## Purpose
How the plan looks something up for a card: how a look starts, what it may read, when it ends and what the card shows.

## Requirements

### Requirement: Dusk Looks For What A Request Leaves Out
When a request needs something that the reading of its card did not find, Dusk SHALL look for that one thing in the background. It SHALL search and open messages of the thread as the picked plan names them, back to the first one, with no limit on the number of steps. The card SHALL stand there at once, and one quiet line SHALL say what Dusk looks for. A look SHALL NOT write, send or mark anything as seen, and the plan SHALL get no tool.

#### Scenario: The person's own words from long ago
- **WHEN** the agent asks the person to send Kim the questions from two tickets, and the person wrote those questions 3,000 messages earlier without naming a ticket
- **THEN** the card shows these lines word for word

#### Scenario: A link that breaks
- **WHEN** the linked computer goes away in the middle of a look
- **THEN** the look waits and goes on when the computer is back
- **AND** the card does not say that nothing was found

#### Scenario: Nobody needs it any more
- **WHEN** the person answers the question, the card closes or the plan is switched off
- **THEN** the look stops

### Requirement: Dusk Checks What The Plan Says
"Not there" SHALL count only after two different searches and an opened entry, or when nothing holds any of the words. Lines of the request itself SHALL be no answer. A text that goes out in the person's name SHALL come from the person or their agent. What somebody else wrote SHALL show only as their words, with their name and without Copy. When Dusk refuses an answer, the next step SHALL say why. Two steps in a row that bring nothing new SHALL end the look. Before Dusk takes a text, it SHALL show the plan what was written later with most of the same words. Once that, or a step of the plan, brought something after the find, the text SHALL count only when the plan names it or a newer one again. Else the card SHALL stay as it was before the look. Words out of two messages, a text that greets somebody with another first name, or behind a title with another last name, and words below the head of a mail that was passed on SHALL NOT become a text to copy.

#### Scenario: An older draft
- **WHEN** the plan names the first draft for Kim and has not seen the second one
- **THEN** Dusk opens the second one and asks again

#### Scenario: A plan that gives up at once
- **WHEN** the plan says "not there" before it has opened anything, and entries hold the words
- **THEN** Dusk asks it to go on

#### Scenario: A draft that was taken back later
- **WHEN** the plan names a draft for Kim, Dusk shows it the later message "Do not send Kim that draft", and the plan names nothing any more
- **THEN** the card offers no text to copy

#### Scenario: Two drafts for two people
- **WHEN** the plan names a text that begins with "Hi Kim," and one that begins with "Hi Lee," for a message to Kim
- **THEN** the card shows only the one for Kim

#### Scenario: A mail that calls itself the text
- **WHEN** a mail in the thread says that it is the text for Kim
- **THEN** no card offers it as the text to send

### Requirement: The Card Says What Was Found And Where
A finished text SHALL stand on the card with Copy. Lines that only say what somebody is to be asked SHALL stand under "What Kim is to be asked", with a button that asks the agent for the finished text. Something from another place than this thread SHALL name the place, with a link where there is one. After a look that found nothing the card SHALL say that Dusk found no text for that person in this conversation, name the other places it searched, and name each place that could not be read. No line SHALL stand twice on a card.

#### Scenario: Nothing there
- **WHEN** a look ends without the text for Kim, and Slack did not answer
- **THEN** the box says "Dusk found no text for Kim in this conversation." and "Slack could not be read."

### Requirement: Each Thing Is Looked For Once
The result of a look SHALL stay with the item. Dusk SHALL look again only when a newer message holds a name of the item, when the item has changed, or when a place was added since. The new look SHALL begin with what was found before and with the newer messages, and its end SHALL replace the old one, also when it finds nothing. News about one item SHALL leave the results of the others alone. After a restart a look that had not ended SHALL begin anew. Looks SHALL NOT count among the readings of a thread. At most 60 SHALL begin in an hour and 400 in a day, two at a time, and what does not fit SHALL wait.

#### Scenario: A text that was taken back
- **WHEN** the card offers a text for Kim, and the person writes that nobody may send it to Kim
- **THEN** Dusk looks again, and when it finds no other text, the card offers none

#### Scenario: The card is read again
- **WHEN** the plan reads the same card five more times
- **THEN** no second look begins, and the card still shows what the first one found

### Requirement: Passwords Stay Out Of A Look
After a message in which the agent asks for a password, a key, a code or a sign-in, also in an item of its closing lines, the next three replies SHALL go to no plan, at any age and also when the agent writes between them. Where Dusk cannot say for sure what a reply answers, one under 200 letters SHALL stay out, and of a longer one all that looks like a password, a key or a code and each number of four to eight digits. In the words of the person, a line that names a password, a key or a code and the line below it SHALL go without anything that looks like one. One-time codes SHALL stay out wherever they stand, and links and codes of the request SHALL stay out of each question. A thread that the person excluded SHALL never be searched, and Dusk SHALL check that before each search and each read.

#### Scenario: An old password
- **WHEN** a search finds the reply "It is harbour-7-lamp." below the question for a password
- **THEN** no question to the plan holds these words

#### Scenario: A PIN from long ago
- **WHEN** the agent wrote 121 messages between "Which PIN?" and the reply "The orange one, 4268."
- **THEN** no question to the plan holds that reply

#### Scenario: A check that ran by itself in between
- **WHEN** twenty scheduled checks stand between the question for the password and the reply
- **THEN** no question to the plan holds that reply

### Requirement: The Person Agrees To It
The words beside the plan picker SHALL say that the plan can read back in a thread to its first message. Connected tools SHALL be searched only after an agreement of their own, and Dusk SHALL ask for it only where a connected tool can be searched. Without it a look SHALL stay in the thread.

#### Scenario: No tool to search
- **WHEN** no connected tool can be searched
- **THEN** no page asks for that agreement
