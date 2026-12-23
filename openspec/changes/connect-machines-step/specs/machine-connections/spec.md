## Purpose
How each of the person's T3 machines is connected with one press, what its state says, and how its routes are found, checked and switched.

## ADDED Requirements

### Requirement: Every Machine Says Where It Stands
The server SHALL give this device, each paired machine and each machine this device's T3 links to one state: ready to connect, connecting, connected, readable only, asleep, refused or turned off. A connected machine SHALL name the route in use. Any other SHALL say why in plain words, and what puts it right: one press, a pairing link from its own T3, or nothing here. A machine that only another machine's T3 links to SHALL name that machine, and one a scan found SHALL say so. Step 2 of setup and Connections SHALL show those states and reasons. The server SHALL keep a running press and the reason of a failed one, so a reload or a second window shows the same.

#### Scenario: Fresh install with two linked machines
- **WHEN** step 2 opens before anything is connected and this device's T3 links to two machines
- **THEN** it lists this device and both machines, each as not connected yet

#### Scenario: Machine asleep
- **WHEN** a linked machine answers at none of its addresses
- **THEN** its row says it is asleep or offline and to wake it and try again

#### Scenario: Reload during a press
- **WHEN** the page is reloaded while a machine is connecting, or after it failed
- **THEN** the row shows that it is connecting, or the same reason, and the press is not made twice

#### Scenario: T3 closed on this device
- **WHEN** T3 on this device is closed and a linked machine is not connected
- **THEN** its row says that it needs T3 open on this device, and it can be connected once T3 is open

#### Scenario: Tailscale off on this device
- **WHEN** T3 gives only Tailscale addresses for a machine and Tailscale is off on this device
- **THEN** its row says to turn on Tailscale on this device, or T3 Connect on that machine

### Requirement: One Press Connects Every Machine It Can
Step 2's main button SHALL connect this device and every listed machine that this device's T3 can connect and does not report asleep, and SHALL say so, such as `Connect 2 machines`. Enter and the marker of step 3 SHALL do the same. After a press of the main button setup SHALL move on by itself once this device and every machine this device's T3 links to are connected, and only while step 2 is open. A machine that fails SHALL keep its reason on screen with `Try again`. Going on without a machine SHALL be a button of its own that names what is left out, and SHALL NOT follow from any other press. Each machine SHALL also connect from its own row, in any order, from setup and from Connections, without moving setup on, and the import step SHALL read T3 again after it.

#### Scenario: Two machines, one refuses
- **WHEN** the person presses the main button, one linked machine connects and another refuses
- **THEN** setup stays on step 2, the refused machine shows its reason and `Try again`, and a separate button offers to go on without it by name

#### Scenario: All connected
- **WHEN** the main button was pressed and the last machine connects while step 2 is open
- **THEN** setup moves to the import step, which shows the threads of every connected machine

#### Scenario: One machine from its row
- **WHEN** the person connects the last machine from its own row
- **THEN** setup stays on step 2 and the main button says `Continue`

#### Scenario: Connected later
- **WHEN** the person goes on without a machine, and later connects it from setup or from Connections
- **THEN** it connects the same way, and the import step then shows its threads

### Requirement: A Machine Connected With One Press Can Be Answered
The server SHALL ask this device's T3 for a machine's pairing code on a session that may read threads, send replies, pair clients and read T3 Connect's state, and SHALL end that session in T3 when the code came or failed to. It SHALL then ask the machine for reading, replies and `relay:read` only. A second press while one runs SHALL join it, and a press on a connected machine SHALL make nothing new in T3.

#### Scenario: Reply to a linked machine
- **WHEN** a linked machine was connected with one press and the person confirms a reply to one of its threads
- **THEN** the reply arrives in that machine's T3

#### Scenario: Nothing left in T3
- **WHEN** a press ends, connected or not
- **THEN** this device's T3 lists no session that Dusk made for it

### Requirement: A Read-Only Machine Is Put Right With One Button
A machine whose session may read and not reply SHALL say that it can be read and not answered, in setup, in Connections and on its cards, with one button, `Allow replies`, that connects it again with replies. Its cards SHALL NOT offer a reply box until then. A session that ended SHALL say so and offer `Connect again`. A new pairing SHALL replace the machine's session on every route, and SHALL NOT replace a working one that may do more.

#### Scenario: Paired by an earlier build
- **WHEN** an earlier build paired a linked machine for reading only and the person presses `Allow replies`
- **THEN** the machine is connected with replies, keeps its name, settings and cards, and is listed once

### Requirement: Routes Are Found And Switched Without The Person
The server SHALL keep as routes of a machine the addresses T3 gives for it: those in this device's link, the direct ones the machine's own T3 reports, and the T3 Connect address the machine's T3 reports to a session with `relay:read`. It SHALL send the machine's session to an address only after that address answered with the machine's ID. It SHALL use the best address that answers, in the order Tailscale, LAN, T3 Connect, unless the person prefers another. It SHALL move to another within ten seconds when the one in use stops answering, and back to a better one after three good checks in a row. The screen SHALL name the route in use.

#### Scenario: Tailscale is turned off
- **WHEN** a machine is connected over Tailscale, T3 also holds its T3 Connect address, and Tailscale stops
- **THEN** the machine is connected over T3 Connect within ten seconds, and back over Tailscale after it answers again

#### Scenario: Link without the T3 Connect address
- **WHEN** a machine connects over Tailscale and this device's link lacks its T3 Connect address
- **THEN** the server learns it from the machine's own T3 and uses it when Tailscale stops

#### Scenario: Reserve route through T3 Connect
- **WHEN** a machine is connected over another route and T3 Connect is in reserve
- **THEN** T3 Connect is checked at most once a minute

### Requirement: Codes And Sessions Go Only Where T3 Said
A T3 Connect address SHALL count as one only over https, without a port, when the whole host name is `prod-`, hexadecimal digits and `.t3coderelay.com`, and it resolves to a public address. A code or a session SHALL be sent only to an address T3 gave, in a link or from the machine's own T3, or one the person entered, in a pairing link or beside a code. What was entered and cannot be used SHALL be refused with where to get a good one. Plain http SHALL be used on this device, and on a Tailscale address only while the connection leaves over this device's own Tailscale, checked before anything is sent. Elsewhere it SHALL be refused unless insecure LAN is allowed. An address that cannot be used SHALL be said, not dropped in silence, when the machine has no other.

#### Scenario: Look-alike host
- **WHEN** a link or a pasted pairing link names `prod-0a1b.t3coderelay.com.example.net`, `t3coderelay.com` alone, or a host with a port or a user name
- **THEN** nothing is sent to it

#### Scenario: Tailscale address with Tailscale off
- **WHEN** Tailscale is off on this device and another computer on its network answers for a machine's Tailscale address over plain http
- **THEN** the connection is closed before a byte is sent

#### Scenario: Pairing link with a T3 Connect address
- **WHEN** the person pastes a pairing link whose address is a machine's T3 Connect address
- **THEN** the machine is paired over T3 Connect
