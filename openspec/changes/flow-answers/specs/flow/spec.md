## ADDED Requirements

### Requirement: Accept one answer
The server SHALL check each signed-in press against its list, refuse stale reasons, missing questions, changed choices, empty answers and missing destinations, and keep a press only once.

#### Scenario: Two windows
- **WHEN** both windows answer the same question within a day
- **THEN** only one answer stands, unless it came back or the person took it back

### Requirement: Undo survives closing the page
The server SHALL remember Undo even before a press arrives. It SHALL hold each press for five seconds, give it five seconds again after a short sleep or restart and return a late press unsent.

#### Scenario: Another window takes it back
- **WHEN** Undo reports undone
- **THEN** no server sends that press, even after a restart

### Requirement: Deliver the current question
The server SHALL build the message from its latest list, check the destination and T3 prompts, preserve other open asks and send in thread order. It SHALL retry temporary failures for up to two minutes under one identity.

#### Scenario: The list changed
- **WHEN** a question has shorter text or a new thread when the answer leaves
- **THEN** the latest text and thread apply, but an entry whose reason changed or a choice that disappeared comes back unsent

#### Scenario: Several answers go to one thread
- **WHEN** Undo ends while an earlier answer is still going to that thread
- **THEN** this answer enters going and has two minutes of its own, including time in the queue
- **AND** if that time runs out before its first try, Dusk says T3 did not take it

### Requirement: Show what happened
The server SHALL publish waiting, going, sent or back, retain the words and explain failures, record successful sends in Activity and prune records older than 90 days.

#### Scenario: A question returns
- **WHEN** a question disappears and returns within a day
- **THEN** its answer stands again, while entries without a question lose their answer when state, step, reason or since changes

### Requirement: Start independently of the file
The server SHALL start even when a file opens and never answers a read.

#### Scenario: A sleeping share
- **WHEN** a read stalls
- **THEN** Health explains the delay and the API keeps the last reading or returns 404 until the first one arrives

### Requirement: Recover an interrupted delivery
A surviving server SHALL pick up waiting and interrupted answers. A clock change SHALL NOT make an Undo or retry timer longer than its original interval or grant more than two minutes to deliver.

#### Scenario: A server dies as the message leaves
- **WHEN** another server finds an interrupted attempt
- **THEN** it checks T3 for a message that may have left, repeats only a named send under the same identity, and sends a try that had never left
- **AND** only a definite refusal removes its dispatch record
