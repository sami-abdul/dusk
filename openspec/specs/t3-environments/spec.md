# t3-environments Specification

## Purpose
How Dusk connects to one or more T3 servers over whichever route works, keeps each sign-in, and shows one inbox for all of them.

## Requirements

### Requirement: This Device Joins on Its Own
On an existing install, or once setup is completed, the server SHALL add this device to Connections at startup when no stored environment has a local route. It SHALL pair over T3's own interface when the local T3 server answers, and SHALL fall back to compatibility mode only when local history can be read. A fresh install SHALL NOT add this device on its own, and SHALL NOT open a T3 session for the provider catalog, before the operator finishes setup. Disconnecting a machine SHALL be remembered under its environment ID across restarts until the operator pairs it again, also when T3 is stopped and its ID cannot be read. The server's own check SHALL NOT clear that mark or pair that machine again, and a disconnect SHALL cancel a check that is pairing this device. The server SHALL NOT pair this device on its own while its identity is the `local` placeholder. On an install not bound yet, the operator's removal of the placeholder SHALL count as removing this device, so the server SHALL NOT add this device on its own under the ID T3 writes later; the operator's own pairing of this device SHALL take back both marks. Compatibility mode SHALL require the local history reader, T3's database in the folder the server found, and a check through the reader that read T3's own tables and returned the row it asked for. Pairing this device SHALL run that check first, so the pairing starts with local history on whenever the reader works. That check SHALL end within a bound below the pairing's own deadline. When it fails or times out, a pairing over T3's interface SHALL be stored with local history off: the reader SHALL NOT fail such a pairing. Before the inbox is bound to a T3 profile, this device SHALL be the stored environment whose ID is the T3 environment ID the server reads, which is the ID written in the data folder it reads, and a configured environment ID SHALL stand in only while that folder holds none. Once the inbox is bound, this device SHALL be the bound profile. Connections SHALL call a machine this device only when the server marks it so.

Once the person connects this device, the server SHALL renew its session in the last seven days and pair it again if T3 moves ports, including during setup and after Skip.

#### Scenario: Skip after connecting
- **WHEN** the person connects this device, skips setup and restarts Dusk in the last week of the session
- **THEN** Dusk renews the connection unless the person disconnected it

#### Scenario: Existing install starts
- **WHEN** an existing install starts with no environments stored and the local T3 server answers
- **THEN** this device appears in Connections, marked as this device and named with T3's label or the host name, online over its local route, with no click

#### Scenario: Local server not answering
- **WHEN** an existing install starts, the local T3 server does not answer, and local history can be read
- **THEN** this device appears in compatibility mode, and the server tries T3's interface again later

#### Scenario: Fresh install before setup
- **WHEN** a fresh install starts and the person has neither connected this device nor completed setup
- **THEN** no environment is stored and no T3 session is opened for the provider catalog until the operator completes setup

#### Scenario: Operator disconnected this device
- **WHEN** the operator disconnects this device and the server restarts
- **THEN** this device stays disconnected until the operator pairs it again

#### Scenario: Disconnect while a renewal runs
- **WHEN** the operator disconnects this device while the server's own check is pairing it
- **THEN** the check stores nothing, and this device stays disconnected after a restart

#### Scenario: Reader that does not read
- **WHEN** the history reader is installed and T3's database is there, but the check through the reader fails, finds a database without T3's tables, or answers with no row
- **THEN** this device is not paired in compatibility mode, and its stream keeps its asks

#### Scenario: Pairing in setup with a working reader
- **WHEN** the operator pairs this device in setup and the history reader works
- **THEN** the pairing starts with local history on

#### Scenario: Reader that hangs during a pairing
- **WHEN** the operator pairs this device, on this device or with a link, and the history reader hangs or fails
- **THEN** the pairing is stored before its deadline, with local history off

#### Scenario: Configured ID of another T3
- **WHEN** the inbox is not bound yet and the settings name an environment ID that differs from the one in the data folder the server reads
- **THEN** this device is the T3 of that folder, and Connections marks no other machine as this device

#### Scenario: Identity that cannot be read
- **WHEN** the inbox is bound and T3's environment ID cannot be read, because T3 stopped and its identity files are gone
- **THEN** the bound machine shows offline, no placeholder or second copy is added, each open ask shows once, and no local action runs until the ID reads again and matches

#### Scenario: Disconnected machine answers again
- **WHEN** the operator disconnects a machine, its identity comes back, and the server restarts
- **THEN** the server does not pair it again until the operator does

#### Scenario: Restart onto another T3 profile
- **WHEN** the server restarts reading another T3 profile than the one the inbox is bound to
- **THEN** nothing of that profile is paired, renewed or read, the bound machine stays this device and shows offline, and Connections, setup and Health say which profile the data folder belongs to

#### Scenario: T3 on another port
- **WHEN** this device is paired over T3's interface and T3 starts again on another local port
- **THEN** the server finds it, checks that it is this device, and pairs again without operator action

#### Scenario: Placeholder removed before T3 wrote its ID
- **WHEN** on an install not bound yet the operator deletes this device's placeholder, and T3 writes its ID later
- **THEN** the server adds nothing on its own, at once or after a restart, until the operator pairs this device, which binds the install and clears both marks

#### Scenario: Placeholder from an earlier run
- **WHEN** an earlier run stored this device under the placeholder `local` and T3 has written its ID since
- **THEN** after a restart Connections lists this device once, under T3's ID

#### Scenario: Nothing to read
- **WHEN** neither the local T3 server nor the local history reader is available
- **THEN** nothing is stored, no error is shown, and the server tries again later

#### Scenario: T3 stopped after pairing
- **WHEN** this device is paired over T3's interface, T3 stops, and the operator pairs this device in compatibility mode
- **THEN** the stored T3 route and its session are kept, and the device uses local history until T3 answers again

#### Scenario: T3 writes its identity after the server started
- **WHEN** the server started before T3 wrote its environment ID, and the local T3 server later answers
- **THEN** the server adopts T3's ID for this device, and the queue shows one card and one thread per ask

### Requirement: One Card per Ask on a Self-Paired Host
An ask the paired stream of this device reports SHALL wait for the local history reader to file it only while the reader has not failed its check. It SHALL NOT wait longer than 15 seconds from when the inbox first stored it, whatever the reader does: answering slowly, hanging, ignoring `SIGTERM`, exiting with an error, answering no rows or the wrong rows, failing on one thread among good ones, or being replaced during its check. While an ask waits, the stream SHALL add no card, push alert or reply target for it. Once the reader files it, the store's card SHALL be its only copy. A failed run's placeholder SHALL also be held by a stored card for the FAILED report it names when T3 gives nothing to tie that report to the run: the report names no run, the run has no start, and nothing was written after the report, by a person or the agent. A report SHALL hold only the run it was first held for, and any other run that fails SHALL get its own card and one alert. A read whose rows the sync cannot use SHALL make the sync report the reader as broken, and SHALL NOT stop the sync. A reader run that passes its bound SHALL be killed together with every process it started, and treated as unreadable for that cycle. Each ask SHALL be alerted once. Every card of this device's store that names a T3 SHALL show as this device's, since the inbox reads only the T3 profile it is bound to. A card filed through the placeholder of an install not bound yet names no T3, and SHALL give way to another paired machine that holds its ask open. Live run state and the reply route SHALL still come from the stream. Without the reader, the stream SHALL remain the only source of this device's asks. A rejected or expiring session of this device SHALL be renewed through the local `t3` command. The automatic check SHALL mint a code through the command no more than once every five minutes, whether or not the pairing worked; a try that could not run the command, because it is missing, cannot start, or cannot name T3's folder, SHALL NOT start the five minutes. A restart or a completed setup SHALL check at once. A pairing for local history SHALL NOT delay the move to T3's interface.

#### Scenario: Ask seen by both sources
- **WHEN** this device is paired and the local reader and the stream both see the same open ask
- **THEN** the queue shows one card and sends at most one push alert

#### Scenario: Failed run on a self-paired host
- **WHEN** a run fails on this device and the reader files no card for it
- **THEN** the stream does not add a card of its own for the failed run

#### Scenario: Session of this device expires
- **WHEN** this device's stored session is rejected and the local `t3` command is installed
- **THEN** the server pairs again through the command without operator action

#### Scenario: Restart with a slow reader
- **WHEN** the server restarts and the stream reports an open ask before the reader's first check answers
- **THEN** no card and no alert come from the stream while the ask waits, the reader's card is the only card once the reader files the ask, and the stream's card shows within 15 seconds when it does not

#### Scenario: Reader found unusable
- **WHEN** the reader's check finds it unusable while the stream holds an open ask
- **THEN** the stream's card shows at once and is alerted once

#### Scenario: Reader that hangs
- **WHEN** the history reader ignores `SIGTERM` and never answers while the stream holds an open ask
- **THEN** the reader and the processes it started are killed at its bound, and the ask shows and is alerted once within 15 seconds

#### Scenario: Reader that fails on one thread
- **WHEN** the reader passes its check but cannot read one thread among good ones while the stream holds an open ask
- **THEN** the stream's card shows within 15 seconds and is alerted once

#### Scenario: Card filed under an earlier configured ID
- **WHEN** an earlier build filed a card under an environment ID from the settings that no machine here has
- **THEN** the card shows once, as this device's

#### Scenario: Upgrade with an open ask
- **WHEN** an install that `main` ran, with an open ask its reader filed, starts this version and the stream reports the same ask, then restarts
- **THEN** this device is paired once with one code and one session, and the ask stays one card with no new alert

#### Scenario: Upgrade with an old failed run
- **WHEN** an install that `main` ran, with a FAILED report its reader filed and alerted, starts this version, and the stream reports the failed run with no start and the report with no run, then restarts
- **THEN** the failure stays one card with no new alert

#### Scenario: Later run fails before it starts
- **WHEN** an old FAILED report that names no run holds the first run's failure, and a later run fails before it starts or writes anything, with or without the first run's start known
- **THEN** the later run gets its own card and one alert, and the report's card stays

#### Scenario: Reader whose rows the sync cannot use
- **WHEN** the history reader answers every query with the same row, which has none of the fields the sync reads
- **THEN** the sync reports the reader as broken and goes on, and the stream's ask shows

#### Scenario: Closing during a setup preview
- **WHEN** the server closes while a setup preview is reading T3's threads through a slow reader
- **THEN** the reader is stopped, the preview answers, and the process holds nothing open

#### Scenario: Ask filed under the bound profile
- **WHEN** an ask was synced from the bound profile, and the server restarts onto another profile with the same thread and message IDs and other text while the bound profile still runs
- **THEN** the ask shows once, as the bound profile's, with its own text, and the other profile is never contacted

#### Scenario: Placeholder and a network link before binding
- **WHEN** an install not bound yet has this device as the placeholder, the operator also paired this device's T3 by a network link, and both report one ask
- **THEN** the ask shows once, from the machine paired by the link

#### Scenario: Command that cannot start
- **WHEN** a try to pair this device found the `t3` command but could not start it, and the operator then fixes it
- **THEN** the next check runs the command without waiting five minutes

#### Scenario: Command installed after a failed try
- **WHEN** a try to pair this device found no `t3` command, and the operator then installs it
- **THEN** the next check runs the command without waiting five minutes

#### Scenario: Renewal does not repeat
- **WHEN** the `t3` command minted a code for this device less than five minutes ago, whether or not the pairing worked
- **THEN** the automatic check does not run the command again until five minutes have passed

#### Scenario: T3 answers after local history
- **WHEN** this device was paired for local history because T3 did not answer, and T3 then starts
- **THEN** the next check pairs this device over T3's interface

### Requirement: Machines Linked in T3
For each paired machine that advertises peer links, the server SHALL read the environments that machine links to in T3. Only this device's own pairing SHALL ask for the `access:read` scope that addresses need, and SHALL pair with the usual scopes and a new code when T3 refuses it; other machines SHALL be asked for reading, replies and `relay:read` alone. A machine that does not advertise peer links SHALL NOT be asked. `GET /api/environments` SHALL list, under the machine that reported them, the linked environments that are not paired here and are not this device, with their label, status and route hints reduced to origins. Settings SHALL show them on the Map and in the List with their state and one action: Connect, for a machine this device's T3 links to, which connects it with one press as `machine-connections` says, or Pair, which opens pairing with a link from that machine's own T3. Settings SHALL show an environment several machines report once, with one action, from this device's report before another machine's, and find it on the Map and in the List by its name or the reporting machine's name alike. A linked-machine answer that arrives after T3 stopped offering peer links SHALL be dropped, and a refused address list SHALL NOT be followed by a request for names once T3 stopped offering them. A linked environment with no label SHALL be named by its ID, cut to the name limit. Pairing with a link SHALL expect the machine it was opened for, and SHALL read the route from the link. A machine with no links SHALL look as it does today.

#### Scenario: This device links to another machine
- **WHEN** this device's T3 links to a machine that is not paired here and the operator presses Connect
- **THEN** it is connected with no code, and Connections lists it as a machine of its own

#### Scenario: Paired machine links to another
- **WHEN** only another paired machine reports a linked environment that is not paired here
- **THEN** Connections shows it under that machine with a Pair action, and the summary counts it once

#### Scenario: Pairing a linked environment
- **WHEN** the operator presses Pair on a linked environment and pastes a pairing link from its T3
- **THEN** it is paired over the link's address, and a machine that answers with another ID is refused

#### Scenario: T3 refuses the wider scope
- **WHEN** T3 refuses `access:read` while this device pairs
- **THEN** this device pairs with the usual scopes, and its linked environments are listed by name

#### Scenario: Searching the list
- **WHEN** the operator searches the List for a linked environment's name
- **THEN** the list shows that environment under the machine that reported it

#### Scenario: Two machines report one environment
- **WHEN** two paired machines report the same linked environment
- **THEN** the Map and the List each show one action for it, and a search finds the same environments in both

#### Scenario: Pairing link for a reported address
- **WHEN** the operator opens Pair on a linked environment reported on Tailscale and pastes a pairing link on another route
- **THEN** the route is read from the link, and it pairs

#### Scenario: Peer links withdrawn while a request is out
- **WHEN** T3 stops offering peer links while a request for them is still out
- **THEN** its late answer is dropped and the machine shows no linked environments

#### Scenario: Peer links and access withdrawn while a request is out
- **WHEN** T3 stops offering peer links and withdraws access while a request for addresses is out, and then refuses that request
- **THEN** no request for names follows, the machine stays online, and its connection stays open

#### Scenario: Server without peer links
- **WHEN** a paired T3 server does not advertise peer links, or refuses the request
- **THEN** the machine shows no linked environments, its connection stays open, and it keeps syncing

### Requirement: Actions Reach the Card's Own Machine
A reply, change of model or lane, settlement or new thread SHALL go to the machine whose environment ID is stored on the card, over that machine's own route, or SHALL be refused with the real reason. A configured environment ID that disagrees with the ID written in the data folder the server reads at startup SHALL NOT route an action. No action SHALL run on a T3 that is another profile than the inbox's, or one whose profile cannot be read.

#### Scenario: Configured ID of an earlier profile
- **WHEN** profile A was paired, the server restarts reading profile B, whose ID is written in its data folder, with A's ID still configured, both profiles hold a thread with the same ID and different asks, and the operator replies to B's card
- **THEN** the inbox stays bound to A, B is neither paired nor read, and the reply reaches no T3

#### Scenario: Data folder with another name, paired by link
- **WHEN** the data folder is not named `userdata`, this device is paired with a link, and the operator settles a thread, changes its model or reads a pending request through T3's MCP
- **THEN** the refusal says the `t3` command cannot reach that folder and to do it in T3 itself, and no command runs

### Requirement: One T3 Profile per Inbox
A Dusk data folder SHALL be bound to the T3 profile of this device's first local pairing: the environment ID of the stored machine flagged as this device, and only an ID T3's own data folder names. A fresh install SHALL have no binding until that pairing. An install upgraded with this device already stored SHALL take the binding from it at startup. When the local T3's environment ID is readable and differs from the binding, the server SHALL NOT register, pair or renew that profile as this device, SHALL NOT read its local history, and SHALL NOT route any local action, a reply, configure, settle, start, `t3` command or MCP call, to the local `t3` command or the local route. The bound machine's stored cards SHALL stay its own, and other paired machines SHALL keep working. When a binding exists and the local T3's ID cannot be read, the bound machine SHALL be treated as offline, no `local` placeholder or second copy SHALL be added, and no local action SHALL run until the ID reads again and matches. The `local` placeholder and adopting T3's runtime ID SHALL apply only to an install with no binding yet. The server SHALL NOT clear the operator's removal of the bound machine; only the operator's own pairing SHALL. On a mismatch, `GET /api/environments` SHALL carry the state, the ID the inbox is bound to, and a plain message, without that ID, saying that the T3 on this computer is not the one Dusk was set up with, that its threads are not shown, and that the README says how to use it. Connections and setup SHALL show that message as the server wrote it, and Health SHALL carry the state. The README SHALL say how to start with a fresh data folder under the heading the message names.

#### Scenario: Switching T3 profiles
- **WHEN** the operator wants this computer's Dusk to serve another T3 profile
- **THEN** the README says to start Dusk with a fresh data folder

#### Scenario: Fresh install binds at its first pairing
- **WHEN** a fresh install with a stock T3 and no history reader completes setup and pairs this device
- **THEN** the inbox is bound to that profile and shows its threads

#### Scenario: Upgrade binds once
- **WHEN** an install `main` ran, with this device stored, starts on this build and restarts
- **THEN** it is bound to that profile, this device is paired once with no duplicate card or alert, and a new ask gives one card and one alert

#### Scenario: Another profile with the earlier ID configured
- **WHEN** profile A was paired, the server restarts on B's folder with A's ID configured, both hold a thread with the same ID and different asks, and the operator replies to B's card
- **THEN** B is not paired or read, A shows offline, Connections and setup show the message, and the reply reaches no T3

#### Scenario: Another profile whose ID appears later
- **WHEN** profile A was paired and the server restarts on B's folder before B's ID is written, and B's ID is written later
- **THEN** no placeholder is added and nothing local runs while the ID cannot be read, and once it reads the inbox refuses B and names A

#### Scenario: Same IDs on a readerless profile
- **WHEN** an open ask was synced from A, and the server restarts onto readerless B, which holds the same thread and message IDs with other text, while A runs
- **THEN** A's ask shows once, as A's, with A's text, and B is never contacted

#### Scenario: Removed profile restored
- **WHEN** paired A stops, its ID and runtime files are removed, a compatibility pairing is tried, A is deleted, then A is restored and the server restarts
- **THEN** the compatibility pairing is refused, no placeholder or copy is added, and A stays disconnected until the operator pairs it

#### Scenario: Bound machine deleted after a switch
- **WHEN** the server switched from A to an empty profile B and the operator deletes A
- **THEN** nothing registers B, A's card keeps A's link and takes no action, and the inbox still names A

#### Scenario: T3 stopped and started on the same profile
- **WHEN** T3 stops and starts again on the bound profile, on another port
- **THEN** this device goes offline, comes back, and no machine, ask or card is added twice

### Requirement: A Snooze in T3 Counts Whoever Filed the Card
A card of a thread that is snoozed in T3, or of a T3 that is turned off in Connections, SHALL be neither in the inbox nor in a count, SHALL NOT make its thread count as waiting on the person, and SHALL raise no alert. This SHALL hold for the cards the history reader of this computer files as it does for those that come over a paired link, after a restart and while T3 does not answer too. While the link to a T3 is away, a snooze it last heard of SHALL NOT hold back an ask from after that, because the person may have ended the snooze since.

#### Scenario: Thread of this computer snoozed in T3
- **WHEN** a thread of this computer waits on the person, is snoozed in T3, and the history reader files its card
- **THEN** the card is not in the inbox, its context counts no card for it, and no alert goes out

#### Scenario: The snooze ends
- **WHEN** the snooze ends and the thread still waits
- **THEN** its card is in the inbox, and it alerts if it never did

#### Scenario: T3 stopped while the thread is snoozed
- **WHEN** the server starts while T3 on this computer is stopped
- **THEN** the card of the snoozed thread stays out of the inbox

#### Scenario: Ask from after the link was lost
- **WHEN** T3 on this computer no longer takes the link's session, a person ends the snooze there, and the history reader finds a new ask of that thread
- **THEN** the new ask is in the inbox and alerts, also after a restart, while what the thread asked before stays out

#### Scenario: This computer's T3 turned off
- **WHEN** a person turns this computer's T3 off in Connections while the history reader still reads it
- **THEN** its cards leave the inbox, and a new ask of its threads raises no alert until it is turned on again

### Requirement: A Card Stays While Its Agent Works On
The card of an ask of a paired T3 SHALL stay, and take an answer, until somebody answers the ask, a later closing block of the agent settles it, or the thread leaves T3's list. Whatever else the agent says and does SHALL close nothing, also when a read of the thread no longer holds the ask: T3 leaves messages out of a read and does not say so. When a person goes back in T3 to before the turn of an ask, its card SHALL close and take no answer.

#### Scenario: Long work after an ask
- **WHEN** an agent asks for something, says one more thing, uses 80 tools and ends its turn
- **THEN** the card is still there, also after a restart of the server, and an answer reaches the thread once, with the ask quoted in it

#### Scenario: An answer in the middle of that work
- **WHEN** a person answers such an ask while the agent still works on
- **THEN** the answer goes out with the ask quoted in it, and the agent has it after its turn

#### Scenario: Another turn after that
- **WHEN** another agent then writes to the thread, and its own agent answers that
- **THEN** the card is still there

#### Scenario: A person goes back
- **WHEN** a person goes back in T3 to before the turn of an ask, also when other turns followed that one
- **THEN** its card closes, and an answer from a page that still shows it is refused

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

### Requirement: A Long Thread List Gets Its Time
The server SHALL ask T3 to leave idle agent-made threads and older settled threads out of its thread list. It SHALL keep a new connection whose thread list is still arriving, however long that takes, and SHALL give up on it only when nothing but answers to its own Pings arrived for a minute. After that it SHALL connect again as after any lost connection. A machine SHALL count as connecting during its first try, and whenever something of its list arrived in the last seconds. After a lost connection it SHALL stay offline until then. An open connection SHALL end when a Ping is not answered and nothing arrived since, or only what a relay sends of its own to keep a line open.

#### Scenario: Slow line
- **WHEN** a machine's thread list takes forty seconds to arrive
- **THEN** the machine shows as connecting meanwhile, and its threads appear without a second attempt

#### Scenario: Nothing arrives
- **WHEN** T3 accepts the connection and sends nothing
- **THEN** the server gives up after a minute and connects again

#### Scenario: Line that ends in the middle
- **WHEN** part of the list arrived and then nothing more for a minute
- **THEN** the server gives up and connects again

#### Scenario: T3 that does not know the options
- **WHEN** an older T3 ignores the wish for a shorter list
- **THEN** its threads show as before, and agent-made and settled ones stay out

#### Scenario: T3 that takes long to put its list together
- **WHEN** a machine was offline, and T3 there takes the connection and sends nothing for half a minute
- **THEN** the machine stays offline until its list begins to arrive, and the server does not start over

#### Scenario: Relay that outlives the machine
- **WHEN** T3 no longer answers on an open connection, and a relay on the way keeps that connection open
- **THEN** the connection ends after the next Ping without an answer, and the machine counts as lost

### Requirement: A Slow Line Is Not an Offline Machine
A check of the address in use that fails SHALL change nothing while the connection brought something since the check began, also when a relay on the way answered in T3's place. One without any answer SHALL change nothing either while the connection waits for its first thread list. A T3 that refuses the pairing on that address SHALL count whatever the connection brings. While T3 has an open connection on an address, no other address of the same kind SHALL take its place, and the machine SHALL NOT count as signed out over what T3 said on another one. A press that connects a machine SHALL NOT pair it again while its thread list is on its way over a session that may reply. The read of a thread a person opened and each step of a reply, which reads the thread before it sends, SHALL wait up to about half a minute for T3's answer, and the read of a thread nobody opened up to two minutes, as long as the line brings something. Each SHALL end after eight seconds in which it brought nothing.

#### Scenario: Long list and the checks beside it
- **WHEN** a thread list takes a minute to arrive and leaves the checks of that address no room
- **THEN** the connection stays, and no other address takes over

#### Scenario: Another address while the list is on its way
- **WHEN** a machine's connection dropped, T3 has taken the next one, and T3 names another address of that machine before the list is here
- **THEN** the connection stays on its address, and the list does not start over

#### Scenario: Press while the list is on its way
- **WHEN** T3 on this device started again and needs longer for its list than a press waits
- **THEN** the press ends, the list goes on arriving, and nothing is paired again

#### Scenario: Pairing ended meanwhile
- **WHEN** the person ends the pairing in T3 while a long list arrives, and T3 refuses the next check
- **THEN** the connection ends, and the machine shows that it must be connected again

#### Scenario: Line that is cut
- **WHEN** neither the check nor the connection brings anything
- **THEN** that address counts as offline, and another that answers takes over

#### Scenario: Reads behind each other
- **WHEN** hundreds of idle threads are read over a slow line
- **THEN** each read gets its turn, and every card is there in the end

### Requirement: Another Clock Keeps No Machine Away
The server SHALL use the ticket T3 just gave it for a connection, whatever this device's clock says about the ticket's end.

#### Scenario: Machine whose clock is behind
- **WHEN** the clock of a paired machine is an hour behind this device's
- **THEN** the machine connects, and its threads show

### Requirement: Settings of a Newer T3 Do Not Cost the Connection
The server SHALL leave out what it cannot read of the settings T3 sends beside the thread list, and SHALL keep the connection. Providers it already knows SHALL stay when later news of them cannot be read. The check of a connection SHALL read the settings the same way. It SHALL still refuse a T3 whose settings name another machine.

#### Scenario: New kind of address
- **WHEN** a machine's T3 names an address of a kind the server does not know
- **THEN** the machine is online with its threads and cards, and that address is not used

#### Scenario: Another machine
- **WHEN** the settings name another machine than the paired one
- **THEN** the connection ends, and the machine does not count as online

### Requirement: Connecting a Machine Rings for Nothing That Already Waited
An ask that an agent wrote on another machine before the person last connected that machine SHALL get its card and SHALL NOT alert. A new ask after connection SHALL alert once. A plain reminder SHALL NOT alert again. When the agent repeats an open list before reading the reply, only a new point SHALL alert.

#### Scenario: Machine with waiting threads
- **WHEN** a person connects a machine on which thirty threads wait
- **THEN** thirty cards appear, and no alert goes out

#### Scenario: Connected again after weeks
- **WHEN** T3 ended the pairing of a machine and the person connects it again weeks later
- **THEN** the threads that began to wait meanwhile show their cards, and no alert goes out

#### Scenario: Next ask
- **WHEN** an agent on that machine asks for something afterwards
- **THEN** its card appears, and it alerts once

#### Scenario: Same question once more
- **WHEN** an agent repeats a waiting `NEEDS YOU` question word for word after connection and the person has sent no reply
- **THEN** the card stays the one it was, and it alerts once

### Requirement: A Linked Question Closes Only With Its Answer
A closing block that asks for nothing SHALL leave the open question of a linked thread open, unless it is a DONE that came in the question's own run with no message in between, or a DONE that no message of a person led to after the question's default was due. A `RUNNING` report SHALL leave a question the agent stopped for in closing lines open. A `RUNNING` report that asks for something SHALL replace earlier plain questions, keeping the card and its day or snooze when it asks the same thing. A later stop in closing lines SHALL replace the earlier stop. For plain questions Dusk SHALL track ordinary turns separately from turns another agent started. A new question in one group SHALL leave the other group's question open. A reminder SHALL leave both in place. A message the person writes in T3 SHALL count as an answer to the question the agent stopped for and to both plain questions when both wait. A prompt that T3's scheduler sends SHALL NOT count as words of a person, and neither SHALL an answer from this inbox to another card of the thread. What was written before the first start with this rule SHALL be read as before, and so SHALL what the agents of a machine passed over before a person connected it. A run that fails after the agent went on from an open question SHALL get a card beside that question.

#### Scenario: Another agent's message on a linked machine
- **WHEN** a question waits on a linked machine, another agent writes in its thread, and the agent says DONE
- **THEN** the card is still open

#### Scenario: Two of three points answered
- **WHEN** one card of a linked machine asks for three things, the operator answers two, one after the other, the server restarts, and the agent says DONE to each
- **THEN** the card is still open with the third

#### Scenario: A schedule
- **WHEN** a question waits on a linked machine, T3 sends the prompt of a schedule that a person made into its thread, and the agent says DONE
- **THEN** the card is still open

#### Scenario: Connected now
- **WHEN** a person connects a machine whose agents asked something and then said DONE to another agent
- **THEN** that question gets no card

#### Scenario: A question back from the card
- **WHEN** the operator asks something back on the card of a linked machine and the agent answers DONE
- **THEN** the card is still open and takes an answer

### Requirement: A Linked Card Opened Again Stays Open
A card that comes over the connection to T3, of a linked machine or of this computer, SHALL stay open after the operator opened it again, whether it holds a question or tells of a failed run, until it is answered, on the card or by a message a person writes in T3 after that, or until its thread leaves T3's list or a person goes back in T3 to before its turn, both after that. A DONE and another question of the agent SHALL NOT close it, and neither SHALL a restart or anything T3 showed until then. When the agent asks the same again, the card SHALL show the newer question unless a report merely reminds the person about the reopened question. Then the card SHALL keep its original message. It SHALL take an answer like any other card. While its machine is not linked any more, or its thread is not in T3's list, the card SHALL stay open, and an answer SHALL say why it cannot go out. The card of a question or an approval of T3's own SHALL close again once T3 does not wait for it.

#### Scenario: Opened again after a DONE
- **WHEN** a card of a linked machine closed, the operator opens it again, and T3 sends the thread again
- **THEN** the card is open, and an answer on it goes out

#### Scenario: A failed run
- **WHEN** a run failed, the operator answered its card, the agent goes on, ends well or fails again, and the operator opens the card again
- **THEN** the card is open after the next reads and a restart, and takes another answer

#### Scenario: The agent goes on
- **WHEN** the operator opens such a card again, another agent writes in its thread, the agent says DONE and then asks something else
- **THEN** both cards are open

#### Scenario: Not in T3's list
- **WHEN** the thread of a closed card was archived, and the operator opens the card again and answers it
- **THEN** the card stays open and the answer says that the thread is archived

#### Scenario: Answered in T3 later
- **WHEN** the operator opens such a card again and a person then writes in the thread in T3
- **THEN** the card closes

#### Scenario: A person goes back
- **WHEN** the operator opens such a card again and a person then goes back in T3 to before the question
- **THEN** the card closes

### Requirement: One Press Starts One Thread
A new thread SHALL start over the connection to the T3 of the picked machine, and only while that connection may write. The command, the first message and the thread SHALL get IDs made from the press, the machine, the project and the words, so each further try of the same press is the same command to T3, also after a restart of the app or of its computer, or a reload of the page. A start that T3 confirmed SHALL be answered from that record and sent no more. While one try runs, a second one of the same press SHALL NOT go out. Once T3 has said why it made no thread, that press SHALL be over, and the next one SHALL be a start of its own. A failure for which T3 gives no known reason, and a further try that never got as far as T3, SHALL leave the outcome unknown and the press open. A press that went over the connection before SHALL NOT run the `t3` command of this computer, which knows no IDs, until the person has said that the thread is not in T3.

The thread SHALL run with the freedom that the machine's T3 gives new threads of that project, read from T3 right before the start. The app SHALL NOT choose a freedom of its own. When that setting cannot be read, nothing SHALL be sent.

#### Scenario: The answer gets lost
- **WHEN** T3 takes a start, the connection breaks before its answer, and the person presses "Try again" once the machine is back
- **THEN** T3 has one thread with one first message, and the window says that it started

#### Scenario: This computer is no longer connected
- **WHEN** the answer to a start on this computer got lost, its pairing is gone by then, and the person takes the message back and sends it unchanged
- **THEN** nothing runs, and the window asks them to look in T3 first
- **AND** "Try again" there starts the thread through the `t3` command

#### Scenario: Two windows and one press
- **WHEN** a page is reloaded while its start is on the way, and the person tries again there
- **THEN** T3 has one thread

#### Scenario: Another text
- **WHEN** the outcome of a start is not known and the person changes the message and starts again
- **THEN** the window has said that the first one may run too, and the new start is a thread of its own

#### Scenario: A person who lets agents ask first
- **WHEN** T3 on Studio is set to ask before an agent changes something
- **THEN** a thread started from the app on Studio asks too

### Requirement: One Press on a Card Starts One Agent
Words on a card without a thread SHALL start their thread over the connection to the T3 of the machine that the box named, with IDs made from the press, the machine, the project and the person's words, as for "Start a new thread". The text that went out first SHALL be kept and sent again unchanged for each further try of that press. A start that T3 confirmed SHALL be answered from the record and sent no more. After a sure refusal the card SHALL be free again and the words SHALL stay with the reason. T3 can make a thread and fail on its first message, so a thread on its list SHALL NOT count as an answer to the start. While nobody knows the outcome, other words for the same card SHALL NOT start a second thread: they SHALL go to the first one once T3 lists it with a run, SHALL wait while its machine is away or was asked a moment ago, and SHALL start one of their own only when T3 is there and after three minutes still lists no thread with a run. When the first press is tried again and another agent has the card by then, nothing SHALL go out, and the words SHALL stay for the person to edit.

The box SHALL begin with the plan, the model and the effort that the person picked for tidying, while that plan can start a thread on that machine: T3 there has it with that model, turned on, signed in and not used up. Otherwise T3 SHALL pick them as for any new thread of that project. The person SHALL be able to pick others. The thread SHALL run with the freedom that T3 gives new threads of that project, and SHALL NOT get more than that.

#### Scenario: The plan for tidying is on this computer alone
- **WHEN** a plan is picked for tidying, and the person picks a linked machine in the box that does not have it
- **THEN** the box shows the plan that T3 picks for new threads there, and the thread runs on it

#### Scenario: The answer gets lost
- **WHEN** T3 takes the start, the connection breaks before its answer, and the message goes out again
- **THEN** T3 has one thread with one first message, and the card belongs to it

#### Scenario: T3 fails on the first message
- **WHEN** T3 makes the thread, lists it, and stops before it has the person's words
- **THEN** the words go out again under the same press, and the thread that is there gets them

#### Scenario: Another agent by then
- **WHEN** the first try got no answer, the person started another agent on the card meanwhile, and the first message is tried again
- **THEN** neither agent gets it, and the card says to edit the words

#### Scenario: A reload in the middle
- **WHEN** the person reloads the page while the start is on its way
- **THEN** the words are still there, go on under the same press, and T3 has one thread

#### Scenario: Two windows
- **WHEN** two windows send words on the same card at once
- **THEN** one thread starts, and the words of the other window reach it as a second message

#### Scenario: A task changes between two tries
- **WHEN** the outcome of the first try is not known and a task of the card changes before the next one
- **THEN** the next try is the same start to T3

### Requirement: Asks Under RUNNING Or DONE On A Linked Machine
What a message under `RUNNING` or `DONE` asks SHALL make the same card for a thread of a linked machine as for one of this computer: the same points, priority, defaults and alerts. A linked thread SHALL have at most one such card beside its waiting questions, and the next message with a `Needs operator:` line SHALL replace it. It SHALL NOT close a question the agent stopped for in closing lines, nor shall that question hide it. When the agent stops for something newer in closing lines, both SHALL close with the reason that the agent asked again on a newer card, with the same line in Recent activity as for this computer. Words a person types in T3 SHALL close a card under `RUNNING` or `DONE` only when they fit what it asks. What another card of the thread asks already SHALL have no card of its own. A question in plain words SHALL go on with such a card only when it asks every point there, and otherwise have a card beside it. A message under `RUNNING` or `DONE` that holds a draft SHALL have a card with its text.

On a linked thread a newer stop in closing lines SHALL also take the place of a card in Later, of a failed run that asks nothing, and of a draft that the agent stopped for. That draft SHALL go on waiting under Drafts in Comms. A question that an earlier version left out SHALL stay away when the card of its message was answered, because the answer ended the ask there.

#### Scenario: A report every hour on a linked machine
- **WHEN** an agent on a linked machine writes the same four questions every hour in slightly other words
- **THEN** at every hour there is one card with four points

#### Scenario: A question and a report
- **WHEN** a question under `NEEDS YOU` waits and the agent reports under `RUNNING` with another question
- **THEN** both cards are open

#### Scenario: Something else typed in T3
- **WHEN** a report waits on a linked machine and the person types words there that speak of something else
- **THEN** its card stays open

#### Scenario: A schedule that ends with DONE
- **WHEN** a question waits in a thread on a linked machine, and the thread ends ten more runs with `DONE` and another wish each time
- **THEN** the question and the newest wish are open, and the nine wishes before it are closed

#### Scenario: Asked twice, and then something else
- **WHEN** an agent on a linked machine stops under `NEEDS YOU` for a question, ends a later run with `DONE` and the same question, and then stops for another one
- **THEN** only the last question is open, and the first is closed because the agent asked again

#### Scenario: A draft while the agent goes on
- **WHEN** a question waits, and the agent on the linked machine closes with `RUNNING` and a draft to somebody
- **THEN** the draft has a card with its text
- **AND** when a later message holds a newer text to the same person, the thread offers only that one

#### Scenario: A failed run after a report
- **WHEN** the run after a report fails
- **THEN** the failure has its own card and the report's card stays

#### Scenario: Connected now
- **WHEN** the person connects a machine whose threads ended with `DONE` and a wish weeks ago
- **THEN** those wishes make no cards, and a thread whose newest report still asks something makes one card without an alert

### Requirement: Environments with Several Routes
The server SHALL support any number of T3 environments, each with one or more routes. A route SHALL be one of Local, Tailscale, LAN or T3 Connect, tried in that order unless the operator has chosen a preferred route, which is tried first. T3's own environment ID SHALL be the identity, so two routes that report the same T3 environment SHALL be treated as one environment. A check of a route SHALL give up after a few seconds, so a route that hangs cannot stall the others.

#### Scenario: Active route stops answering
- **WHEN** the active route of an environment fails and another of its routes is healthy
- **THEN** the server moves to the healthy route at once, without operator action, and the interface shows which route is in use

#### Scenario: Preferred route recovers
- **WHEN** a more preferred route becomes healthy again
- **THEN** the server returns to it only after three checks in a row succeed and at least 15 seconds after the last switch, so an unstable route does not cause constant switching

#### Scenario: No route works
- **WHEN** every route of an environment is down
- **THEN** the environment is shown as unreachable, its open cards stay in the queue and say that it is out of reach, and no ask is closed

#### Scenario: Same server added twice
- **WHEN** the operator adds a Tailscale address for a server already connected over LAN
- **THEN** the address becomes a second route of the existing environment and no card is duplicated

### Requirement: Direct Pairing
The operator SHALL be able to connect an environment by pairing with it directly, with no account. Direct pairing SHALL accept a pairing link, or a pairing code together with the machine's address. Credentials SHALL stay on the server, sealed per environment, route and address with a key file that only the service user can read, and SHALL NOT appear in API responses, live events, logs or the browser.

#### Scenario: Direct pairing
- **WHEN** the operator pairs with a T3 server directly
- **THEN** the environment connects without a T3 Connect account

#### Scenario: Pairing code without an address
- **WHEN** the operator enters a pairing code and no machine address
- **THEN** pairing is refused with a message that asks for the address, and nothing is stored

#### Scenario: Credential expires
- **WHEN** an environment rejects its stored credential
- **THEN** one sign-in card appears for that environment and the other environments keep syncing

### Requirement: Reading Through T3's Own Interface
The server SHALL read threads, messages, runs, queued work, open requests and model changes from each paired environment through T3's authenticated stream. A host without the kit's `t3-history` command SHALL still fill the inbox from its paired environments.

#### Scenario: Host without the history reader
- **WHEN** a paired environment streams threads to a host that lacks `t3-history`
- **THEN** its asks appear as cards, and no health check or card mentions the missing reader

#### Scenario: T3 omits message bodies
- **WHEN** T3 sends a thread with an open request and no message bodies
- **THEN** the server loads the ask before showing the card, and refuses an answer to a request that has since changed

### Requirement: Replies Reach the Owning Environment
Every thread, card and reply SHALL carry the identity of its environment, and a reply SHALL be sent only to the environment that owns the thread. A confirmed reply SHALL be sent once, and SHALL NOT be sent again after a reconnect.

#### Scenario: Two environments hold the same thread identifier
- **WHEN** the operator answers a card and another environment has a thread with the same identifier
- **THEN** the reply goes only to the environment the card came from

#### Scenario: Connection drops during a reply
- **WHEN** the socket to an environment drops after a reply was handed to it
- **THEN** the server does not send the reply again when it reconnects

#### Scenario: Single-host install upgrades
- **WHEN** an install with one local T3 server upgrades
- **THEN** its existing cards belong to that local environment, with none lost or duplicated

### Requirement: Connections in Settings
Settings SHALL list each environment with its routes, the route in use and its status. The operator SHALL be able to add a route, choose a preferred route, turn a machine off and on, check every route now, test reply access without writing anything, pair again, and disconnect a machine. Disconnecting SHALL delete the machine's stored credentials.

#### Scenario: Machine turned off
- **WHEN** the operator turns a machine off
- **THEN** its routes stop being checked, its cards leave the queue, and they return when it is turned on again

#### Scenario: Machine disconnected
- **WHEN** the operator confirms disconnecting a machine
- **THEN** its environment and every credential stored for it are deleted

### Requirement: T3 Stays Unmodified
Dusk SHALL work with unmodified T3 Code servers. It SHALL read T3 data without writing to T3's storage, and SHALL change threads only through T3's own interfaces.

#### Scenario: Reply to a remote thread
- **WHEN** the operator replies to a thread in a remote environment
- **THEN** the reply is delivered through T3's own interface and T3's stored data is not written directly

#### Scenario: Older T3 projection
- **WHEN** the local T3 server uses an older storage layout
- **THEN** the server reads it in compatibility mode and does not search the disk for other T3 installations
