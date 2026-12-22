# t3-environments Specification

## Purpose
How the app pairs with T3 machines, keeps each pairing's identity and session, and reads asks and history from each one.

## Requirements

### Requirement: This Device Joins on Its Own
On an existing install, or once setup is completed, the server SHALL add this device to Connections at startup when no stored environment has a local route. It SHALL pair over T3's own interface when the local T3 server answers, and SHALL fall back to compatibility mode only when local history can be read. A fresh install SHALL NOT pair this device, and SHALL NOT open a T3 session for the provider catalog, before the operator finishes setup. Disconnecting a machine SHALL be remembered under its environment ID across restarts until the operator pairs it again, also when T3 is stopped and its ID cannot be read. The server's own check SHALL NOT clear that mark or pair that machine again, and a disconnect SHALL cancel a check that is pairing this device. The server SHALL NOT pair this device on its own while its identity is the `local` placeholder. On an install not bound yet, the operator's removal of the placeholder SHALL count as removing this device, so the server SHALL NOT add this device on its own under the ID T3 writes later; the operator's own pairing of this device SHALL take back both marks. Compatibility mode SHALL require the local history reader, T3's database in the folder the server found, and a check through the reader that read T3's own tables and returned the row it asked for. Pairing this device SHALL run that check first, so the pairing starts with local history on whenever the reader works. That check SHALL end within a bound below the pairing's own deadline. When it fails or times out, a pairing over T3's interface SHALL be stored with local history off: the reader SHALL NOT fail such a pairing. Before the inbox is bound to a T3 profile, this device SHALL be the stored environment whose ID is the T3 environment ID the server reads, which is the ID written in the data folder it reads, and a configured environment ID SHALL stand in only while that folder holds none. Once the inbox is bound, this device SHALL be the bound profile. Connections SHALL call a machine this device only when the server marks it so.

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
A reply, change of model or lane, settlement or new thread SHALL go to the machine whose environment ID is stored on the card, over that machine's own route, or SHALL be refused with the real reason. A configured environment ID that disagrees with the ID written in the data folder the server reads at startup SHALL NOT route an action. No action SHALL run on a T3 that is another profile than the inbox's, or one whose profile cannot be read.

#### Scenario: Configured ID of an earlier profile
- **WHEN** profile A was paired, the server restarts reading profile B, whose ID is written in its data folder, with A's ID still configured, both profiles hold a thread with the same ID and different asks, and the operator replies to B's card
- **THEN** the inbox stays bound to A, B is neither paired nor read, and the reply reaches no T3

#### Scenario: Data folder with another name, paired by link
- **WHEN** the data folder is not named `userdata`, this device is paired with a link, and the operator settles a thread, changes its model or reads a pending request through T3's MCP
- **THEN** the refusal says the `t3` command cannot reach that folder and to do it in T3 itself, and no command runs

### Requirement: One T3 Profile per Inbox
A Dusk data folder SHALL be bound to the T3 profile of this device's first local pairing: the environment ID of the stored machine flagged as this device, and only an ID T3's own data folder names. A fresh install SHALL have no binding until that pairing. An install upgraded with this device already stored SHALL take the binding from it at startup. When the local T3's environment ID is readable and differs from the binding, the server SHALL NOT register, pair or renew that profile as this device, SHALL NOT read its local history, and SHALL NOT route any local action, a reply, configure, settle, start, `t3` command or MCP call, to the local `t3` command or the local route. The bound machine's stored cards SHALL stay its own, and remote machines paired by link or T3 Connect SHALL keep working. When a binding exists and the local T3's ID cannot be read, the bound machine SHALL be treated as offline, no `local` placeholder or second copy SHALL be added, and no local action SHALL run until the ID reads again and matches. The `local` placeholder and adopting T3's runtime ID SHALL apply only to an install with no binding yet. The server SHALL NOT clear the operator's removal of the bound machine; only the operator's own pairing SHALL. On a mismatch, `GET /api/environments` SHALL carry the state and a plain message saying which profile the data folder belongs to, that the T3 on this computer is another, and to start Dusk with a fresh data folder to use it. Connections and setup SHALL show that message as the server wrote it, and Health SHALL carry the state. The README SHALL say the same.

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
