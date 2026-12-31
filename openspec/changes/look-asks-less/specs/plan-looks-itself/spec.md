## MODIFIED Requirements

### Requirement: Dusk Looks For What A Request Leaves Out
When a request needs something that the reading of its card did not find, Dusk SHALL look for that one thing in the background. It SHALL search and open messages of the thread as the picked plan names them, back to the first one that fits, with no limit on the number of steps. The card SHALL stand there at once, and one quiet line SHALL say what Dusk looks for. A look SHALL NOT write, send or mark anything as seen, and the plan SHALL get no tool.

#### Scenario: The person's own words from long ago
- **WHEN** the agent asks the person to send Kim the questions from two tickets, and the person wrote those questions 3,000 messages earlier without naming a ticket
- **THEN** the card shows these lines word for word

#### Scenario: A link that breaks
- **WHEN** the linked computer goes away in the middle of a look
- **THEN** the look waits and goes on when the computer is back, even the next day
- **AND** the card does not say that nothing was found

#### Scenario: Nobody needs it any more
- **WHEN** the person answers the question, the card closes or the plan is switched off
- **THEN** the look stops

### Requirement: Each Thing Is Looked For Once
The result of a look SHALL stay with the item. Dusk SHALL look again only when a newer message holds a name of the item, when the item has changed, or when a place was added since. The new look SHALL begin with what was found before and with the newer messages, and its end SHALL replace the old one, also when it finds nothing. News about one item SHALL leave the results of the others alone. After four consecutive failures the card SHALL say what could not be read. A newer message that holds a name of the item, a new place or a restart SHALL start that look again. After a restart a look that had not ended SHALL begin anew. Looks SHALL NOT count among the readings of a thread. At most 60 SHALL begin in an hour and 400 in a day, two at a time, and what does not fit SHALL wait.

#### Scenario: A text that was taken back
- **WHEN** the card offers a text for Kim, and the person writes that nobody may send it to Kim
- **THEN** Dusk looks again, and when it finds no other text, the card offers none

#### Scenario: The card is read again
- **WHEN** the plan reads the same card five more times
- **THEN** no second look begins, and the card still shows what the first one found

#### Scenario: Four reads fail in a row
- **WHEN** a fourth attempt fails without a successful part or plan step in between
- **THEN** the card says that the conversation could not be read and no hourly attempt follows

## ADDED Requirements

### Requirement: Dusk reads each linked conversation in parts
Dusk SHALL search linked messages in its own memory. It SHALL limit the memory per thread and in total, check access before each read, and read only one part at a time per link with at most six seconds of requests per minute. A pause for this limit or an offline computer SHALL leave the look running without asking the plan or counting a failure.

#### Scenario: Another look
- **WHEN** a new look needs a conversation still in memory
- **THEN** Dusk reads from the newest part back to the first known message

#### Scenario: Older messages do not fit
- **WHEN** the conversation exceeds the limit
- **THEN** Dusk searches the newest part, reports that older messages were left out and treats missing earlier questions as unknown
