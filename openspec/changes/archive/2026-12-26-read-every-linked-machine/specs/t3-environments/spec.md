## ADDED Requirements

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
An ask that an agent wrote on another machine before the person last connected that machine SHALL get its card and SHALL NOT alert. An ask written later SHALL alert once, also when it repeats an earlier one word for word.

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
- **WHEN** an agent repeats a question that waited before the machine was connected
- **THEN** the card stays the one it was, and it alerts once
