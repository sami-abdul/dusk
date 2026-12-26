## ADDED Requirements

### Requirement: Find a missed question in a finished run

The server SHALL let the picked plan read the last message of a completed run in a visible thread of the person when no later message, pending T3 request, closing lines or ordinary question takes precedence. It SHALL treat conversation text as bounded data, give the plan no tools and accept only a quote from the last message.

#### Scenario: The agent waits
- **WHEN** the plan points to a question the rules missed or mistook for an offer
- **THEN** the collectors use that quote as an ordinary question with the usual reply and Undo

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
- **WHEN** there is no plan, room or valid answer
- **THEN** the rules stand and the server can try again while the same message still qualifies
