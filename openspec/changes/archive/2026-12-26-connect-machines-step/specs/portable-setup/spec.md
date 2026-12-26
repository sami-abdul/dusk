## ADDED Requirements

### Requirement: Setup Connects This Device And Reads Its Plans
In a first run, the connect screen's main button SHALL connect this device when T3 is found on it and it is not paired yet, together with the machines its T3 links to. If connecting fails, the screen SHALL stay, SHALL say why and SHALL offer to try again; only its separate button goes on without this device, and a later visit SHALL offer to connect it again. A connection that ends after the operator left the screen SHALL NOT move the flow. In a first run with nothing paired, the connect screen SHALL NOT read T3, connecting this device on it SHALL read its plans, and the marker of any later step SHALL connect as the main button does.

While this device still connects or is offline, the tidying step SHALL say so and SHALL read again by itself as long as it is open, for one minute of waiting; then what was read stands, and the operator can press Check again. Leaving the step SHALL stop those reads. The later screens SHALL go on asking how the machines stand. When this device connects by then, or again after it was away, its plans SHALL be read again, on whatever screen the operator is. Such a read SHALL keep what is on the screen while it runs and when it fails.

A scan SHALL wait briefly for a paired machine that is still connecting. It SHALL answer with the sample only while no machine is paired, however long a paired one takes to answer, and no read SHALL return a cached sample after a pairing. A read that starts after a pairing or a change in Connections SHALL NOT join or reuse a scan that started before it. A machine turned off in Connections SHALL count as paired, and the scan SHALL list none of its threads. When the history reader fails its check, the scan SHALL read the paired machines' lists instead. Setup SHALL read the machine list again while a machine is connecting, and SHALL NOT count a machine that is found but not paired, or not online, as live.

#### Scenario: Continue on a machine with T3
- **WHEN** the operator presses the main button of the connect screen and T3 answers on this device
- **THEN** this device is paired before the next step opens, and that step lists the plans of its T3

#### Scenario: Connected T3 with no threads
- **WHEN** a first run pairs a T3 with no threads on the connect screen
- **THEN** the tidying step lists its plans, and the step with the operator's workstreams says that there is nothing yet and shows no sample

#### Scenario: Pairing fails, then T3 starts
- **WHEN** pairing this device fails because T3 is stopped, and the operator starts T3 and presses Try again
- **THEN** this device is paired and the tidying step lists its plans

#### Scenario: Back while pairing
- **WHEN** the operator presses the main button, then Back while this device is pairing, and the pairing then ends
- **THEN** the flow stays on the screen the operator went to

#### Scenario: This device is still connecting
- **WHEN** the tidying step opens while this device is still connecting
- **THEN** the step says so and lists the plans once they arrive, without a press

#### Scenario: This device never finishes connecting
- **WHEN** this device is still connecting a minute after the tidying step opened
- **THEN** the step stops reading and leaves Check again to the operator

#### Scenario: This device wakes up later
- **WHEN** this device's T3 was away as the plans were read, and it connects while the operator is on a later screen
- **THEN** its plans are read again, and the screen the operator is on stays as it is

#### Scenario: Leaving the tidying step
- **WHEN** the operator goes to another screen while this device is still connecting
- **THEN** setup reads the plans no more until the operator comes back to the step or this device is connected

#### Scenario: Another machine is slow
- **WHEN** this device's plans are listed and another machine is still sending its threads
- **THEN** the tidying step reads nothing again for it

#### Scenario: Slow first answer
- **WHEN** a paired machine's first thread list takes longer than the scan's own wait
- **THEN** every read, ordinary or forced, says that the machine is still sending or gives the live result, never the sample

#### Scenario: Ordinary read after a pairing
- **WHEN** a scan that started before a pairing is still waiting on the model list, and setup reads again without forcing a new scan once the machine is online
- **THEN** a new scan starts, and its answer holds the machine and not the sample

#### Scenario: Machine turned off in Connections
- **WHEN** the only paired machine is turned off in Connections and setup reads, ordinary or forced
- **THEN** the answer lists the machine as turned off with no threads and holds no sample, and the pairing stays stored

#### Scenario: Reader that fails its check in setup
- **WHEN** the history reader fails its check and a paired machine has threads
- **THEN** the scan reads that machine's list, and its answer is not an empty T3

#### Scenario: T3 stopped on the connect screen
- **WHEN** T3 is found on this device but is not paired or not online
- **THEN** the setup map does not count it as live

## MODIFIED Requirements

### Requirement: Address Examples The Server Accepts
Address examples in setup and the add-machine dialog SHALL be ones the server accepts, such as https addresses.

#### Scenario: Example address
- **WHEN** the operator opens the add-machine dialog to pair with an address
- **THEN** the example address is an https address the server would accept

## REMOVED Requirements

### Requirement: Setup Connects This Device
**Reason**: It spoke of a preview of the threads, and setup has none any more: it reads this device's T3 for its plans.
**Migration**: "Setup Connects This Device And Reads Its Plans" holds the rest.
