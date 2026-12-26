## ADDED Requirements

### Requirement: Find a missed question in a finished run

The server SHALL let the picked plan read the last message of a completed run in a visible thread of the person when no later message, pending T3 request, closing lines or ordinary question takes precedence. It SHALL treat conversation text as bounded data, give the plan no tools and accept only a quote from the last message.

#### Scenario: The agent waits
- **WHEN** the plan points to a question the rules missed or mistook for an offer
- **THEN** the collectors use that quote as an ordinary question with the usual reply and Undo

#### Scenario: The session kit hides a question
- **WHEN** the rules find a question but cannot show it because of the session kit
- **THEN** the plan checks it just as it checks a message the rules missed

#### Scenario: A quote contains a link or a gap
- **WHEN** the quote includes a numbered link, hidden key or omitted passage
- **THEN** the server restores the link locally, keeps the longest piece between gaps and verifies it against the original last message

#### Scenario: No question
- **WHEN** the agent reports progress or offers more after finishing
- **THEN** the plan adds no card and closes nothing

#### Scenario: A repeated read
- **WHEN** the thread, message ID and text match a saved result
- **THEN** the server reuses either result across restarts and ignores a result for different text

### Requirement: Bound the work

The server SHALL share the thread limit with ask readings and limit discovery across threads.

#### Scenario: First start
- **WHEN** the server starts with this feature
- **THEN** it checks the latest three days newest first within budget and sends no alerts for those discoveries

#### Scenario: Unavailable plan
- **WHEN** there is no plan, room or response
- **THEN** the rules stand and the server can try again while the same message still qualifies

#### Scenario: An invalid answer
- **WHEN** the plan gives an unusable answer twice for the same message and text
- **THEN** the server stops asking about it and adds no card

### Requirement: Ask before reading finished runs

The server SHALL require a separate record that the person agreed to checks of finished runs for this plan and profile. It SHALL check the sender again in the latest conversation, protect password replies even when older messages fall outside the prompt, and count the shared thread limit across restarts.

#### Scenario: First plan pick
- **WHEN** someone picks a plan after seeing what finished runs it reads
- **THEN** setup saves that agreement in the same press

#### Scenario: Earlier agreement
- **WHEN** someone agreed before finished runs were named
- **THEN** their existing features continue and only Settings offers Turn on at the plan until they agree
