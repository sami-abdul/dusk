## MODIFIED Requirements

### Requirement: Setup Connects This Device
In a first run, the connect screen's main button SHALL connect this device when T3 is found on it and it is not paired yet, together with the machines its T3 links to. If connecting fails, the screen SHALL stay, SHALL say why and SHALL offer to try again; only its separate button goes on without this device, and a later visit SHALL offer to connect it again. A connection that ends after the operator left the screen SHALL NOT move the flow. The import preview SHALL show a connected T3 with no threads as empty, and SHALL show the sample only when no T3 is connected. In a first run with nothing paired, the connect screen SHALL NOT read T3's threads, each pairing on it SHALL read them again, and the marker of any later step SHALL connect as the main button does. The preview SHALL wait briefly for a paired machine that is still connecting. While it still connects, the preview SHALL say so and show no threads, no sample and no counts, and SHALL read again while the preview or the tidying step after it is open, for one minute of waiting; then it SHALL say the threads have not arrived and offer to scan again. Leaving both SHALL stop those reads. The later screens SHALL go on asking how the machines stand. A machine that connects by then, or again after it was away, SHALL be read, on whatever screen the operator is, and while it still sends its threads the open preview SHALL wait for them as it does for any other. Such a read SHALL keep what is on the screen while it runs and when it fails. The preview SHALL NOT show the sample once any machine is paired, however long that machine takes to answer, and no read SHALL return a cached sample after a pairing. A read that starts after a pairing or a change in Connections SHALL NOT join or reuse a scan that started before it. A machine turned off in Connections SHALL count as paired: the preview SHALL say it is turned off, list none of its threads and show no sample. When the history reader fails its check, the preview SHALL read the paired machines' lists instead. Setup SHALL read the machine list again while a machine is connecting, and SHALL NOT count a machine that is found but not paired, or not online, as live.

#### Scenario: Continue on a machine with T3
- **WHEN** the operator presses the main button of the connect screen and T3 answers on this device
- **THEN** this device is paired before the import preview opens, and the preview reads its threads

#### Scenario: Connected T3 with no threads
- **WHEN** this device is paired and T3 has no threads
- **THEN** the import preview says that the operator has no open threads in T3, lists this device, and shows no sample

#### Scenario: Pairing fails, then T3 starts
- **WHEN** pairing this device fails because T3 is stopped, and the operator starts T3 and presses Try again
- **THEN** this device is paired and the import preview reads its threads

#### Scenario: Back while pairing
- **WHEN** the operator presses the main button, then Back while this device is pairing, and the pairing then ends
- **THEN** the flow stays on the screen the operator went to

#### Scenario: Paired machine still connecting
- **WHEN** the import preview opens while a paired machine is still sending its threads
- **THEN** the preview says T3 is still sending its threads, shows no sample, and shows the threads once they arrive

#### Scenario: Machine that never finishes connecting
- **WHEN** a paired machine is still connecting a minute after the import preview opened
- **THEN** the preview stops reading, says the threads have not arrived yet, and offers Scan again

#### Scenario: Machine that wakes up later
- **WHEN** the import preview shows the threads of one machine, and another one that was asleep wakes up, however long that took
- **THEN** its threads appear in the preview without a press

#### Scenario: Leaving the import preview
- **WHEN** the operator goes past the tidying step, or back to the connect screen, while a paired machine is still sending its threads
- **THEN** setup reads nothing more until the operator comes back to the preview or the tidying step

#### Scenario: Slow first answer
- **WHEN** a paired machine's first thread list takes longer than the preview's own wait
- **THEN** every read, ordinary or forced, shows connecting or the live result, never the sample

#### Scenario: Ordinary read after a pairing
- **WHEN** a scan that started before a pairing is still waiting on the model list, and the preview asks again without forcing a new scan once the machine is online
- **THEN** the preview starts a new scan and shows the machine's threads, not the sample

#### Scenario: Machine turned off in Connections
- **WHEN** the only paired machine is turned off in Connections and the preview reads, ordinary or forced
- **THEN** the preview says the machine is turned off in Connections, lists no threads and shows no sample, and the pairing stays stored

#### Scenario: Reader that fails its check in setup
- **WHEN** the history reader fails its check and a paired machine has threads
- **THEN** the preview shows that machine's threads, not an empty T3

#### Scenario: T3 stopped on the connect screen
- **WHEN** T3 is found on this device but is not paired or not online
- **THEN** the setup map does not count it as live

#### Scenario: Fresh T3 paired during setup
- **WHEN** a first run pairs a T3 with no threads on the connect screen and the import preview opens
- **THEN** the preview shows T3 connected with no threads, not the sample

### Requirement: Address Examples The Server Accepts
Address examples in setup and the add-machine dialog SHALL be ones the server accepts, such as https addresses.

#### Scenario: Example address
- **WHEN** the operator opens the add-machine dialog to pair with an address
- **THEN** the example address is an https address the server would accept
