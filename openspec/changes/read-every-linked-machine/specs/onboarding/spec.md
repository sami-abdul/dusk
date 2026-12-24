## ADDED Requirements

### Requirement: The Scan Names Every Machine
The scan's answer SHALL list this device when its T3 was read and every machine in Connections, each with its name, the number of its threads in the scan and its state: read, still sending, offline, signed out or turned off. The numbers SHALL add up to the scan's total. The sample SHALL list no machine. A scan taken while a machine was still sending SHALL NOT be reused, and a kept scan SHALL NOT be reused after a machine changed its state. The answer SHALL NOT say of a machine that is signed out or turned off that its threads are on the way.

#### Scenario: Two machines
- **WHEN** this device has 12 threads and a second machine sent 5
- **THEN** the answer lists both by name with 12 and 5, both as read, and the total is 17

#### Scenario: Machine still sending
- **WHEN** a second machine is connected and its thread list has not arrived
- **THEN** it is listed with no threads as still sending, and the next read brings its threads once they are here

#### Scenario: Machine goes offline after its list
- **WHEN** a machine sent its list and then went offline
- **THEN** it is listed as offline with the threads it sent

#### Scenario: Pairing no longer accepted
- **WHEN** the person ended the pairing in that machine's T3
- **THEN** it is listed as signed out, not as offline, and when it brought no threads the import step says that it needs connecting again

#### Scenario: State that changes during a scan
- **WHEN** a machine goes offline while a scan runs and is back right after it
- **THEN** the next read scans again and lists it as read

#### Scenario: Machine turned off
- **WHEN** a machine is turned off in Connections, also the device the server runs on
- **THEN** it is listed as turned off with no threads, and none of its threads count

#### Scenario: One of two routes no longer accepted
- **WHEN** a machine refuses the pairing on one route while the server still tries another
- **THEN** it is listed as still sending, and as signed out only once no other route is left to try

### Requirement: The Import Step Follows a Machine That Is Still Sending
While a machine is still sending its thread list, the open import step SHALL read again by itself and show that machine's threads once they arrive, also when the threads of other machines are already shown. Renamed and merged workspaces SHALL stay as the person left them. After a minute the step SHALL stop reading, and SHALL keep showing what it has.

#### Scenario: Second machine arrives later
- **WHEN** the import step shows this device's threads while a second machine is still sending its list
- **THEN** the second machine's threads appear without a press once its list is here

#### Scenario: Renamed meanwhile
- **WHEN** the person renames a workspace and the second machine's threads then arrive
- **THEN** the workspace keeps its new name

### Requirement: The Import Step Takes in a Machine That Connects Meanwhile
While the import step is open, a machine that becomes connected SHALL bring its threads without a press, whichever window it was connected from, and also when it only woke up. Renamed and merged workspaces SHALL stay as the person left them.

#### Scenario: Connected in another window
- **WHEN** the import step is open and the person connects a machine in another window
- **THEN** that machine's threads appear within some seconds, without a press

#### Scenario: Machine wakes up
- **WHEN** a machine was asleep as the import step opened and comes back online
- **THEN** its threads appear without a press
