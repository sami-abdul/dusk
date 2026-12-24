## ADDED Requirements

### Requirement: Health Lists What Needs A Look
Health SHALL start with one list of everything that does not work: a tool, an account or a plan that needs a new sign-in or cannot be read, a machine that must be connected again, the plan picked for tidying when T3 says that it cannot run, and T3 when it is missing, stopped on this computer or on another profile than this inbox's. Each entry SHALL say in plain words what is wrong and what it means, SHALL NOT show an error code, a program's error text or an address, and SHALL have one button to where it is fixed when there is such a place. One fault SHALL be listed once. The number of entries SHALL be the number on Health's badge.

#### Scenario: A key that is refused
- **WHEN** Linear answers a read with 401
- **THEN** Health says that Linear does not accept the key, with a button that opens Linear's row among the tools in Settings, ready for a new one
- **AND** it shows neither the status code nor a file name

#### Scenario: A tool that could not be read
- **WHEN** a tool cannot be reached, or does not let the sign-in read
- **THEN** Health says that it could not be read and that Dusk tries again by itself
- **AND** once a tracker could not be read for a quarter of an hour, a button opens its row in Settings

#### Scenario: A tool that was read only in part
- **WHEN** GitLab sends a to-do that cannot be read beside others that can
- **THEN** Health says that not everything in GitLab could be read, and what is missing

#### Scenario: The plan that tidies cannot run
- **WHEN** tidying runs on a schedule and T3 says that the plan picked for it is signed out, turned off, out of room or gone
- **THEN** the list names that plan, says whether tidying waits or uses another plan until then, and has a button that opens the plans for tidying
- **AND** another plan in the same state is named only among the plans

#### Scenario: The badge and the page agree
- **WHEN** one tool is refused and another could not be read
- **THEN** the list has two entries and the badge says 2

### Requirement: Health Is Green Only When It Is True
Health SHALL say that everything works only while T3 is connected on every machine that is turned on, the list is empty and the page is in touch with Dusk. While a machine is away it SHALL name that machine and say that nothing new comes in from it, or the cause when that is on this computer. While a machine can be read and not answered it SHALL say so. While the page does not hear from Dusk, Health SHALL show nothing as good and say from when its facts are. That Dusk does not answer is said by the line on top of every screen, and not a second time by Health. While T3 connects after a start, Health SHALL say that it is connecting.

#### Scenario: Dusk is stopped
- **WHEN** the server stops while Health is open
- **THEN** within seconds nothing on the page is shown as good, and it says from when its facts are
- **AND** after the server is back it shows the state of then, without a reload

#### Scenario: T3 is not connected
- **WHEN** no T3 is paired and Dusk reads none in another way
- **THEN** Health says that T3 is not connected, with a button that opens the connections, and the badge counts it

### Requirement: Health Names Every Machine
Health SHALL list each paired machine by its name and state, which is the state Connections shows: connected and through what, connecting, read only, offline and since when, to be connected again, or turned off. It SHALL give the reason Connections gives when that says more than the state. It SHALL mark this computer. A machine other than this computer that is only offline SHALL NOT count as something that needs a look, and neither SHALL one that can only be read.

#### Scenario: A laptop that sleeps
- **WHEN** another machine goes offline at 14:05
- **THEN** its row says "Offline since 14:05", the badge stays as it is, and the page says that this machine is offline and that everything else works, in neutral colours
- **AND** the row changes back by itself once the machine answers

#### Scenario: Another way to a machine
- **WHEN** a machine is reached through T3 Connect because Tailscale is off
- **THEN** its row says that it is connected through T3 Connect

#### Scenario: A machine that ended the connection
- **WHEN** a machine's T3 ends the connection
- **THEN** Health says that it must be connected again and why, with a button that opens the machines in Settings

#### Scenario: A machine that can only be read
- **WHEN** T3 on a machine lets Dusk read its threads and not answer them
- **THEN** its row says so, and the page does not say that everything works

#### Scenario: Tailscale is off on this computer
- **WHEN** a machine is reached through Tailscale alone and Tailscale is off on this computer
- **THEN** Health names that as the reason, and not only that the machine is offline

#### Scenario: T3 stops on this computer
- **WHEN** T3 on this computer has not answered for a minute
- **THEN** Health says that T3 on this computer does not answer and that Dusk connects by itself once it runs
- **AND** while its threads show from its history, that they cannot be answered

#### Scenario: No machine answers
- **WHEN** every machine is another computer and all of them are asleep
- **THEN** Health says that no machine is connected, in neutral colours, and the badge stays as it is

### Requirement: Health Shows Tools And Plans As They Are
Health SHALL show for each connected tool what came in from it, or that it could not be read. It SHALL list every plan that the T3 on this computer has turned on, and for each how much is left, that it is out of room and until when, that it is signed out, or that its room is not known. Only a state that was read SHALL be shown as good. A plan that is out of room, or that was never signed in to, SHALL NOT count as something that needs a look, unless it is the one picked for tidying. One that was signed in and is not any more has an alert in the Inbox, and SHALL count.

#### Scenario: A plan that ran out
- **WHEN** a plan has nothing left until 18:40
- **THEN** its row says that it is out of room and when it has room again, without a green tick

#### Scenario: A plan nobody has numbers for
- **WHEN** T3 gives no usage for a plan
- **THEN** its row says so, and shows neither a number nor a tick

#### Scenario: WhatsApp chats that cannot be read
- **WHEN** macOS takes back the permission to read the chosen chats
- **THEN** the row of WhatsApp says that they cannot be read, and the badge counts it

### Requirement: The Strip Names The Fault
When something needs the person, the strip at the top of every page except Health SHALL name the first entry in the words Health uses, say how many more there are, and open Health.

#### Scenario: Two faults
- **WHEN** Linear refuses the key and a machine must be connected again
- **THEN** the strip names one of them, says that there is one more, and its button opens Health
- **AND** no strip shows on Health
