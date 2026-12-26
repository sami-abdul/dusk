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

### Requirement: An Older List Row Takes Nothing Back
T3 numbers the rows of its thread list and the messages of a single thread alike. A row with a lower number than the last message in which the thread itself spoke of its latest run SHALL NOT change which run that is, how it stands or when it started and ended. A row with a lower number than the last message in which the thread itself spoke of its requests SHALL NOT take a pending request away. A request that T3 said is no longer pending SHALL NOT come back with a row, and a row that still names it SHALL NOT take another request away. The rest of such a row SHALL apply. A full list SHALL count as newer than everything before it, and a row without a number SHALL apply as a whole. When the thread's own list of its runs says that the run the row calls active has ended, the thread SHALL show the run that is active now, or else the one that started last, and with a run that is newer than the ended one the next list row SHALL decide.

#### Scenario: Failed run
- **WHEN** a thread's own message says that its run failed and a list row from before that comes after it
- **THEN** the run's card stays, and the run has raised one alert

#### Scenario: Failure in the message that opens the thread's stream
- **WHEN** the server starts to follow a thread that the list calls running, the first message says that its run failed, and a list row from before that comes after it
- **THEN** the run's card stays

#### Scenario: Newer run in the message that opens the thread's stream
- **WHEN** that first message says that the run failed and that a newer run is active or has ended
- **THEN** no card is filed and no alert goes out for the failed run, unless T3's next list row still names it

#### Scenario: Question or approval
- **WHEN** a thread's own message says that it asks a question or for an approval, and a list row from before that comes after it
- **THEN** the card stays, and it has raised one alert

#### Scenario: Answered in T3
- **WHEN** a thread's own message says that a request is no longer pending, and a list row from before that still names it
- **THEN** its card stays closed

#### Scenario: Row that names the run before
- **WHEN** two runs of a thread fail one right after the other, and the list row from when only the first had failed comes last
- **THEN** the card of the second run stays

### Requirement: A Card Opens Again When T3 Names Its Ask Again
The card of a failed run that closed because T3 no longer said that the run failed SHALL open again when T3 says so again. The card of a question or an approval that closed because T3 no longer said that it waits SHALL open again when T3 names it as pending again. Neither SHALL raise a second alert. A failure SHALL count as being from when its run ended, or from when the agent wrote its own report on it: what the person wrote before that does not answer it, and a later change of the thread, such as a new title, raises no alert for a run that failed before the first start of the updated server.

#### Scenario: The same run tried again
- **WHEN** T3 starts a failed run again under the same ID, the person writes in the thread meanwhile, and the run fails again
- **THEN** the run's card is open again and takes an answer

#### Scenario: Closed over such a row before the update
- **WHEN** the server starts with a card that an earlier version closed over an older list row, and T3 still lists the run as failed or the request as pending
- **THEN** the card is open again, without an alert

#### Scenario: Old failure in a renamed thread
- **WHEN** a run failed before the update and its thread is renamed after it
- **THEN** its card is shown without an alert

### Requirement: A Machine That Ended Its Pairing Alerts Once
The card of a machine whose T3 no longer takes the pairing SHALL be as old as the first refusal, which SHALL be stored with the machine until T3 takes a pairing again. The card SHALL raise one alert once the machine has refused the pairing for more than six minutes, counted from the first refusal the running server sees, and no second one after a restart. After three minutes without a refusal the six minutes SHALL start over. When the person connected the machine again and T3 ends that pairing too, the card SHALL alert once more. A machine that does not answer SHALL raise no such alert.

#### Scenario: Pairing ended in T3
- **WHEN** the person ends the pairing in that machine's T3, or it runs out
- **THEN** the machine's card is shown, and one alert goes out some minutes later

#### Scenario: Restart after the alert
- **WHEN** the server restarts while T3 still refuses the pairing
- **THEN** the card is shown with the same age and no second alert goes out

#### Scenario: Pairing ended while the server was off
- **WHEN** the server starts after a longer stop and a machine refuses the pairing
- **THEN** no alert goes out at once, and one goes out when the machine still refuses it six minutes later

#### Scenario: Computer that slept
- **WHEN** the computer sleeps for a night shortly after a machine refused the pairing
- **THEN** no alert goes out as it wakes up, and one goes out when the machine still refuses it six minutes later

#### Scenario: Check without an answer
- **WHEN** a machine refuses the pairing, does not answer some checks and then refuses it again
- **THEN** the six minutes count from its first refusal

#### Scenario: Ended again
- **WHEN** the person connected the machine again and T3 ends that pairing weeks later
- **THEN** one new alert goes out

#### Scenario: One address refuses
- **WHEN** a machine refuses the pairing on one address and takes it on another a moment later
- **THEN** no alert goes out

#### Scenario: Browser that signed up while the machine was away
- **WHEN** a browser signs up for alerts while a machine is away, and the machine then refuses the pairing
- **THEN** the alert goes to that browser too

#### Scenario: Ended while alerts were off
- **WHEN** a pairing ends while the person has alerts for agents' questions turned off, and turns them on later
- **THEN** no alert goes out for it, also after a restart
