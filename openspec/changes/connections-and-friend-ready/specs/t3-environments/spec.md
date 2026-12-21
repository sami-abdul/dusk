## ADDED Requirements

### Requirement: This Device Joins on Its Own
On an existing install, or once setup is completed, the server SHALL add this device to Connections at startup when no stored environment has a local route. It SHALL pair over T3's own interface when the local T3 server answers, and SHALL fall back to compatibility mode only when local history can be read. A fresh install SHALL NOT pair this device, and SHALL NOT open a T3 session for the provider catalog, before the operator finishes setup. Disconnecting a machine SHALL be remembered under its environment ID across restarts until the operator pairs it again, also when T3 is stopped and its ID cannot be read. The server's own check SHALL NOT clear that mark or pair that machine again, and a disconnect SHALL cancel a check that is pairing this device. The server SHALL NOT pair this device on its own while its identity is the `local` placeholder. Compatibility mode SHALL require the local history reader, T3's database in the folder the server found, and a check through the reader that read T3's own tables and returned the row it asked for. Pairing this device SHALL run that check first, so the pairing starts with local history on whenever the reader works. That check SHALL end within a bound below the pairing's own deadline. When it fails or times out, a pairing over T3's interface SHALL be stored with local history off: the reader SHALL NOT fail such a pairing. This device SHALL be the stored environment whose ID is the T3 environment ID the server reads, which is the ID written in the data folder it reads. A configured environment ID SHALL stand in only while that folder holds none. Connections SHALL call a machine this device only when the server marks it so. A stored environment with a local route and another ID SHALL be listed like any other machine, and this device SHALL be paired again.

#### Scenario: Existing install starts
- **WHEN** an existing install starts with no environments stored and the local T3 server answers
- **THEN** this device appears in Connections, marked as this device and named with T3's label or the host name, online over its local route, with no click

#### Scenario: Local server not answering
- **WHEN** an existing install starts, the local T3 server does not answer, and local history can be read
- **THEN** this device appears in compatibility mode, and the server tries T3's interface again later

#### Scenario: Fresh install before setup
- **WHEN** a fresh install starts and setup has not been completed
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
- **WHEN** the settings name an environment ID that differs from the one in the data folder the server reads
- **THEN** this device is the T3 of that folder, and Connections marks no other machine as this device

#### Scenario: Earlier profile with a local route
- **WHEN** Connections lists a machine with a local route that the server does not mark as this device
- **THEN** its route reads as a local address, not as this device

#### Scenario: Identity that cannot be read
- **WHEN** T3 is stopped and its environment ID cannot be read while a machine is stored
- **THEN** the server pairs no placeholder on its own, and each open ask shows once

#### Scenario: Disconnected machine answers again
- **WHEN** the operator disconnects a machine, its identity comes back, and the server restarts
- **THEN** the server does not pair it again until the operator does

#### Scenario: Restart onto another T3 profile
- **WHEN** the server restarts reading another T3 profile, with another environment ID that the server reads at startup, while the earlier profile's pairing is stored
- **THEN** Connections lists the earlier pairing as another machine, and this device pairs again under the new profile's ID

#### Scenario: T3 on another port
- **WHEN** this device is paired over T3's interface and T3 starts again on another local port
- **THEN** the server finds it, checks that it is this device, and pairs again without operator action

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
An ask the paired stream of this device reports SHALL wait for the local history reader to file it only while the reader has not failed its check. It SHALL NOT wait longer than 15 seconds from when the inbox first stored it, whatever the reader does: answering slowly, hanging, ignoring `SIGTERM`, exiting with an error, answering no rows or the wrong rows, failing on one thread among good ones, or being replaced during its check. While an ask waits, the stream SHALL add no card, push alert or reply target for it. Once the reader files it, the store's card SHALL be its only copy. A failed run's placeholder SHALL also be held by a stored card for the FAILED report it names when T3 gives nothing to tie that report to the run: the report names no run, the run has no start, and nothing was written after the report, by a person or the agent. A report SHALL hold only the run it was first held for, and any other run that fails SHALL get its own card and one alert. A read whose rows the sync cannot use SHALL make the sync report the reader as broken, and SHALL NOT stop the sync. A reader run that passes its bound SHALL be killed together with every process it started, and treated as unreadable for that cycle. Each ask SHALL be alerted once. A card of this device's store SHALL NOT show as this device's when its thread link names another machine paired here, so one ask never shows twice under two machines. A card whose link names a T3 no machine here has SHALL show as this device's. Live run state and the reply route SHALL still come from the stream. Without the reader, the stream SHALL remain the only source of this device's asks. A rejected or expiring session of this device SHALL be renewed through the local `t3` command. The automatic check SHALL mint a code through the command no more than once every five minutes, whether or not the pairing worked; a try that could not run the command, because it is missing, cannot start, or cannot name T3's folder, SHALL NOT start the five minutes. A restart or a completed setup SHALL check at once. A pairing for local history SHALL NOT delay the move to T3's interface.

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

#### Scenario: Ask filed under another profile
- **WHEN** an ask was filed while the server read one T3 profile, and the server restarts onto another profile while the first is still paired and running
- **THEN** the ask shows once, under the profile it was filed from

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
For each paired machine that advertises peer links, the server SHALL read the environments that machine links to in T3. Only this device's own pairing SHALL ask for the `access:read` scope that addresses need, and SHALL pair with the usual scopes and a new code when T3 refuses it; remote pairings SHALL keep their scopes. A machine that does not advertise peer links SHALL NOT be asked. `GET /api/environments` SHALL list, under the machine that reported them, the linked environments that are not paired here and are not this device, with their label, status and route hints reduced to origins. Settings SHALL show them on the Map and in the List with a Pair action that opens direct pairing for that environment, show an environment several machines report once, with one Pair, from the report that has an address or a known status, and find it on the Map and in the List by its name or the reporting machine's name alike. A linked-machine answer that arrives after T3 stopped offering peer links SHALL be dropped, and a refused address list SHALL NOT be followed by a request for names once T3 stopped offering them. A linked environment with no label SHALL be named by its ID, cut to the name limit. Direct pairing SHALL fill in a reported address with its route, and a pairing link SHALL start on the Automatic route, which reads the route from the link. A machine with no links SHALL look as it does today.

#### Scenario: Paired machine links to another
- **WHEN** a paired machine reports a linked environment that is not paired here
- **THEN** Connections shows it under that machine with a Pair action, and the summary counts it once

#### Scenario: Pairing a linked environment
- **WHEN** the operator presses Pair on a linked environment that reported an address
- **THEN** direct pairing opens with that address and the expected environment ID filled in, and a machine that answers with another ID is refused

#### Scenario: T3 refuses the wider scope
- **WHEN** T3 refuses `access:read` while this device pairs
- **THEN** this device pairs with the usual scopes, and its linked environments are listed by name

#### Scenario: Searching the list
- **WHEN** the operator searches the List for a linked environment's name
- **THEN** the list shows that environment under the machine that reported it

#### Scenario: Two machines report one environment
- **WHEN** two paired machines report the same linked environment
- **THEN** the Map and the List each show one Pair for it, and a search finds the same environments in both

#### Scenario: Pairing link for a reported address
- **WHEN** the operator opens Pair on a linked environment reported on Tailscale and switches to a pairing link
- **THEN** the route is Automatic, and a link on another route pairs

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
A reply, change of model or lane, settlement or new thread SHALL go to the machine whose environment ID is stored on the card, over that machine's own route, or SHALL be refused with the real reason. A configured environment ID that disagrees with the ID written in the data folder the server reads at startup SHALL NOT route an action.

#### Scenario: Configured ID of an earlier profile
- **WHEN** profile A was paired, the server restarts reading profile B, whose ID is written in its data folder, with A's ID still configured, both profiles hold a thread with the same ID and different asks, and the operator replies to B's card
- **THEN** the reply reaches B and A receives nothing

#### Scenario: Data folder with another name, paired by link
- **WHEN** the data folder is not named `userdata`, this device is paired with a link, and the operator settles a thread, changes its model or reads a pending request through T3's MCP
- **THEN** the refusal says the `t3` command cannot reach that folder and to do it in T3 itself, and no command runs

### Requirement: One T3 Profile per Inbox
A Dusk data folder SHALL serve one T3 profile, and the requirements of this capability SHALL hold for an inbox bound to that profile. The README SHALL say that switching T3 profiles on the same computer means starting Dusk with a fresh data folder. The design's Known limits SHALL list the cases where one data folder used against a second profile breaks them: a profile whose ID is missing at startup and comes back, two profiles that hold the same thread and message IDs, a removed profile restored through a stored placeholder, and a deleted profile whose hidden card shows under the next one.

#### Scenario: Switching T3 profiles
- **WHEN** the operator wants this computer's Dusk to serve another T3 profile
- **THEN** the README says to start Dusk with a fresh data folder
