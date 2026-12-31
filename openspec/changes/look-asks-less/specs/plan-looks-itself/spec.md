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

## ADDED Requirements

### Requirement: Dusk reads each linked conversation in parts
Dusk SHALL search linked messages in its own memory. It SHALL limit the memory per thread and in total, check access before each read, and read only one part at a time per link with up to twenty seconds per request. Dusk SHALL wait nine times the time each request took before asking for another part on that link. A pause for this limit or an offline computer SHALL leave the look running without asking the plan or counting a failure.

#### Scenario: A long interruption
- **WHEN** a part fails or the plan has no room for several hours
- **THEN** the existing result stays on the card and the look resumes where it stopped

#### Scenario: Another look
- **WHEN** a new look needs a conversation still in memory
- **THEN** Dusk reads from the newest part back to the first known message

#### Scenario: Older messages do not fit
- **WHEN** the conversation exceeds the limit
- **THEN** Dusk searches the newest part, reports that older messages were left out and treats missing earlier questions as unknown
