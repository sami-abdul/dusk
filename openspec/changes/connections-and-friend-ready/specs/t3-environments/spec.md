## ADDED Requirements

### Requirement: This Device Joins on Its Own
On an existing install, or once setup is completed, the server SHALL add this device to Connections at startup when no stored environment has a local route. It SHALL pair over T3's own interface when the local T3 server answers, and SHALL fall back to compatibility mode only when local history can be read. A fresh install SHALL NOT pair this device, and SHALL NOT open a T3 session for the provider catalog, before the operator finishes setup. Disconnecting this device SHALL be remembered across restarts until the operator pairs it again; the server's own check SHALL NOT clear that mark, and a disconnect SHALL cancel a check that is pairing this device. Compatibility mode SHALL require the local history reader, T3's database in the folder the server found, and a check through the reader that read T3's own tables and returned the row it asked for. Pairing this device SHALL run that check first, so the pairing starts with local history on whenever the reader works. This device SHALL be the stored environment whose ID is the T3 environment ID the server reads. A stored environment with a local route and another ID SHALL be listed like any other machine, and this device SHALL be paired again.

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

#### Scenario: Restart onto another T3 profile
- **WHEN** the server restarts reading another T3 profile, with another environment ID, while the earlier profile's pairing is stored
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
While the local history reader works, or has not answered its first check yet, the paired stream of this device SHALL add no ask, push alert or reply target of its own, so the local store is the only source of this device's cards. When the first check finds the reader unusable, the asks held until then SHALL be filed and alerted once. Live run state and the reply route SHALL still come from the stream. Without the reader, the stream SHALL remain the only source of this device's asks. A rejected or expiring session of this device SHALL be renewed through the local `t3` command. The automatic check SHALL mint a code through the command no more than once every five minutes, whether or not the pairing worked; a try that could not run the command, because it is missing or cannot name T3's folder, SHALL NOT start the five minutes. A restart or a completed setup SHALL check at once. A pairing for local history SHALL NOT delay the move to T3's interface.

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
- **THEN** no card and no alert come from the stream, and once the check answers the reader's card is the only card

#### Scenario: Reader found unusable
- **WHEN** the reader's first check finds it unusable while the stream holds an open ask
- **THEN** the stream's card is filed and alerted once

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
For each paired machine that advertises peer links, the server SHALL read the environments that machine links to in T3. Only this device's own pairing SHALL ask for the `access:read` scope that addresses need, and SHALL pair with the usual scopes and a new code when T3 refuses it; remote pairings SHALL keep their scopes. A machine that does not advertise peer links SHALL NOT be asked. `GET /api/environments` SHALL list, under the machine that reported them, the linked environments that are not paired here and are not this device, with their label, status and route hints reduced to origins. Settings SHALL show them on the Map and in the List with a Pair action that opens direct pairing for that environment, show an environment several machines report once, with one Pair, from the report that has an address or a known status, and find it on the Map and in the List by its name or the reporting machine's name alike. A linked-machine answer that arrives after T3 stopped offering peer links SHALL be dropped. Direct pairing SHALL fill in a reported address with its route, and a pairing link SHALL start on the Automatic route, which reads the route from the link. A machine with no links SHALL look as it does today.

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

#### Scenario: Server without peer links
- **WHEN** a paired T3 server does not advertise peer links, or refuses the request
- **THEN** the machine shows no linked environments, its connection stays open, and it keeps syncing
