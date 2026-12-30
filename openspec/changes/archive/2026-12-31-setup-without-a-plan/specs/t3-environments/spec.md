## MODIFIED Requirements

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
