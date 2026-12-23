## ADDED Requirements

### Requirement: Only a Full List Changes What a Machine Holds
The server SHALL replace a paired machine's thread list only with a `snapshot` of T3's thread list stream that carries no `resolvedRepositoryIdentityRoots`. A `snapshot` that carries that field holds repository details. It SHALL NOT change the thread list, close a card or stop a thread's live updates. The kinds `synchronized`, `snapshot-required`, `cursor`, `project.updated`, `project.removed` and `thread.patched`, and any kind the server does not know, SHALL change nothing in the inbox. A thread row the server cannot read SHALL remove no thread and close no card, unless it says that its thread was archived, settled or deleted, and the server SHALL go on with what that thread itself sends. A message the server cannot read SHALL leave every thread, card and the connection as they were.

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
- **THEN** that thread and its cards stay, and the other rows apply

#### Scenario: Thread row that cannot be read after a reconnect
- **WHEN** the connection comes back and the new list holds a row for a known thread that the server cannot read
- **THEN** what was written in that thread meanwhile and afterwards still opens and closes its cards

#### Scenario: Row that does not say which thread it is
- **WHEN** the full list holds a row whose thread ID the server cannot read, and does not name a known thread
- **THEN** that thread and its cards stay, and a thread whose row says it was settled still leaves

### Requirement: A Card Returns With Its Thread
A machine's card that closed only because its thread was missing from T3's list SHALL open again when T3 lists the thread and what T3 shows says that the thread still waits on the person. When a full read shows that the person answered, that the run recovered or that a later message replaced the ask, the card SHALL close for that reason instead. A card the person answered SHALL stay closed, and one on a thread snoozed in T3 SHALL stay hidden until the snooze ends, after a restart of the server and while the machine is offline too. An ask written before the first start of the updated server that comes back, or that is seen for the first time after it, SHALL raise no alert.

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

#### Scenario: Ask written just before the update
- **WHEN** an ask was written after the earlier version last synced and before the updated server first started
- **THEN** its card is shown without an alert

#### Scenario: Snoozed thread and a machine that is away
- **WHEN** the server restarts while the machine of a thread snoozed in T3 is offline
- **THEN** the thread's card stays hidden, and shows when the snooze ends

#### Scenario: New ask after the update
- **WHEN** a thread asks for something after the update
- **THEN** its card is filed and alerts once

#### Scenario: Read that fails once
- **WHEN** the full read of an idle thread fails and T3 answers the next one
- **THEN** the thread's card is shown without a reconnect

#### Scenario: Read that keeps failing
- **WHEN** three reads of an idle thread fail in a row, in T3 or while the inbox takes them in
- **THEN** the server reads it again only after news of the thread or a new connection

### Requirement: A Failed Run Alerts Once
A failed run of a paired machine SHALL raise one alert, whether T3's list names the run first or the agent's own FAILED report on it arrives first, also when the server restarts in between. The link of that alert SHALL open the card that stands for the run, also once the report has taken the place of the card the alert names. Another run that fails SHALL raise its own alert.

#### Scenario: The list comes first
- **WHEN** T3 lists a thread whose run failed, an alert goes out, and the agent's report on that run arrives after it
- **THEN** the report's card takes the place of the run's card and no second alert goes out

#### Scenario: The report comes first
- **WHEN** the agent's report on a run arrives and T3 then lists that run as failed
- **THEN** one card is shown and one alert goes out

#### Scenario: Restart in between
- **WHEN** the server restarts after the alert and before it read the report
- **THEN** the report's card is shown without an alert

#### Scenario: The link of the alert
- **WHEN** the person opens the alert after the report took the place of the run's card
- **THEN** the report's card opens

### Requirement: A Failed Run Keeps Its Card
A failed run of a paired machine SHALL have its card while T3 says that this run failed, also when a row of T3's thread list that still calls the run active arrives after the thread's own message that it failed. When T3 runs the same run again and it fails again, its card SHALL open again. What the thread itself sends SHALL say which run failed and when, before T3's list does. A failure SHALL count as being from when its run ended, so a later change of the thread, such as a new title, raises no alert for a run that failed before the first start of the updated server.

#### Scenario: The list is a moment behind
- **WHEN** a thread's own message says that its run failed, a list row that still calls the run active comes after it, and the next row says that the run failed
- **THEN** the run has one card and has raised one alert

#### Scenario: The same run tried again
- **WHEN** T3 starts a failed run again under the same ID and it fails again
- **THEN** the run's card is open again

#### Scenario: Right after the run before it
- **WHEN** a run fails before T3's list has named it
- **THEN** its card stands for that run, and no second card or alert follows with the list

#### Scenario: Old failure in a renamed thread
- **WHEN** a run failed before the update and its thread is renamed after it
- **THEN** its card is shown without an alert
