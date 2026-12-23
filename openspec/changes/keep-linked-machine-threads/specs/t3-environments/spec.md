## ADDED Requirements

### Requirement: Only a Full List Changes What a Machine Holds
The server SHALL replace a paired machine's thread list only with a `snapshot` of T3's thread list stream that carries no `resolvedRepositoryIdentityRoots`. A `snapshot` that carries that field holds repository details. It SHALL NOT change the thread list, close a card or stop a thread's live updates. The kinds `synchronized`, `snapshot-required`, `cursor`, `project.updated`, `project.removed` and `thread.patched`, and any kind the server does not know, SHALL change nothing in the inbox. A thread row or a message the server cannot read SHALL leave every thread, card and the connection as they were.

#### Scenario: Details after the full list
- **WHEN** T3 sends its full thread list and then a message with repository details and no threads
- **THEN** the machine's threads and open cards stay

#### Scenario: Details while a thread runs
- **WHEN** a message with repository details arrives while a thread is running
- **THEN** the thread's next message still reaches the inbox without a new list

#### Scenario: The order T3 sends
- **WHEN** T3 sends the full list, details, a thread update, details again, and the connection then drops and comes back
- **THEN** every listed thread and every card that still waits is shown after each step

#### Scenario: Thread archived in T3
- **WHEN** T3 reports a thread as removed, or a new full list no longer names it
- **THEN** the thread leaves the inbox and its cards close

#### Scenario: Thread row that cannot be read
- **WHEN** the full list or an update holds a row for a known thread that the server cannot read
- **THEN** that thread and its cards stay as they were, and the other rows apply

### Requirement: A Card Returns With Its Thread
A machine's card that closed only because its thread was missing from T3's list SHALL open again when T3 lists the thread and what T3 shows says that the thread still waits on the person. When a full read shows that the person answered, that the run recovered or that a later message replaced the ask, the card SHALL close for that reason instead. A card the person answered SHALL stay closed, and one on a thread snoozed in T3 SHALL stay hidden until the snooze ends. An ask from before the update that comes back, or that is seen for the first time after it, SHALL raise no alert.

#### Scenario: Update after the fault closed cards
- **WHEN** the server starts with cards that closed because their threads were missing, and T3 lists those threads
- **THEN** the cards of the threads that still wait are open again, each once, and no alert goes out

#### Scenario: Answered while the card was gone
- **WHEN** the person answered such an ask in T3 before the update
- **THEN** its card stays closed

#### Scenario: Failed run
- **WHEN** the thread of such a card for a failed run is listed as failed on the same run
- **THEN** that card opens again and no second card is filed for the run

#### Scenario: Ask the fault kept out
- **WHEN** a full read shows an ask from before the update that the inbox never held
- **THEN** its card is filed without an alert

#### Scenario: New ask after the update
- **WHEN** a thread asks for something after the update
- **THEN** its card is filed and alerts once

#### Scenario: Read that fails once
- **WHEN** the full read of an idle thread fails and T3 answers the next one
- **THEN** the thread's card is shown without a reconnect
