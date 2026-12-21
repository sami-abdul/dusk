## ADDED Requirements

### Requirement: This Device Joins on Its Own
On an existing install, or once setup is completed, the server SHALL add this device to Connections at startup when no stored environment has a local route. It SHALL pair over T3's own interface when the local T3 server answers, and SHALL fall back to compatibility mode only when local history can be read. A fresh install SHALL NOT pair this device before the operator finishes setup. Disconnecting this device SHALL be remembered across restarts until the operator pairs it again. Compatibility mode SHALL require both the local history reader and T3's database files.

#### Scenario: Existing install starts
- **WHEN** an existing install starts with no environments stored and the local T3 server answers
- **THEN** this device appears in Connections, marked as this device and named with T3's label or the host name, online over its local route, with no click

#### Scenario: Local server not answering
- **WHEN** an existing install starts, the local T3 server does not answer, and local history can be read
- **THEN** this device appears in compatibility mode, and the server tries T3's interface again later

#### Scenario: Fresh install before setup
- **WHEN** a fresh install starts and setup has not been completed
- **THEN** no environment is stored until the operator completes setup

#### Scenario: Operator disconnected this device
- **WHEN** the operator disconnects this device and the server restarts
- **THEN** this device stays disconnected until the operator pairs it again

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
While the local history reader can read this device's history, the paired stream of this device SHALL add no ask, push alert or reply target of its own, so the local store is the only source of this device's cards. Live run state and the reply route SHALL still come from the stream. Without the reader, the stream SHALL remain the only source of this device's asks. A rejected or expiring session of this device SHALL be renewed through the local `t3` command. The automatic check SHALL pair through the command no more than once every five minutes; a restart or a completed setup SHALL check at once.

#### Scenario: Ask seen by both sources
- **WHEN** this device is paired and the local reader and the stream both see the same open ask
- **THEN** the queue shows one card and sends at most one push alert

#### Scenario: Failed run on a self-paired host
- **WHEN** a run fails on this device and the reader files no card for it
- **THEN** the stream does not add a card of its own for the failed run

#### Scenario: Session of this device expires
- **WHEN** this device's stored session is rejected and the local `t3` command is installed
- **THEN** the server pairs again through the command without operator action

#### Scenario: Renewal does not repeat
- **WHEN** the server paired this device through the `t3` command less than five minutes ago and the new session also ends soon
- **THEN** the automatic check does not run the command again until five minutes have passed

### Requirement: Machines Linked in T3
For each paired machine that advertises peer links, the server SHALL read the environments that machine links to in T3. Only this device's own pairing SHALL ask for the `access:read` scope that addresses need; remote pairings SHALL keep their scopes. A machine that does not advertise peer links SHALL NOT be asked. `GET /api/environments` SHALL list, under the machine that reported them, the linked environments that are not paired here and are not this device, with their label, status and route hints reduced to origins. Settings SHALL show them on the Map and in the List with a Pair action that opens direct pairing for that environment. A machine with no links SHALL look as it does today.

#### Scenario: Paired machine links to another
- **WHEN** a paired machine reports a linked environment that is not paired here
- **THEN** Connections shows it under that machine with a Pair action, and the summary counts it once

#### Scenario: Pairing a linked environment
- **WHEN** the operator presses Pair on a linked environment that reported an address
- **THEN** direct pairing opens with that address and the expected environment ID filled in, and a machine that answers with another ID is refused

#### Scenario: Server without peer links
- **WHEN** a paired T3 server does not advertise peer links, or refuses the request
- **THEN** the machine shows no linked environments, its connection stays open, and it keeps syncing
