# machine-connections Specification

## Purpose
How each of the person's T3 machines is connected with one press, what its state says, and how its routes are found, checked and switched.

## Requirements

### Requirement: Every Machine Says Where It Stands
The server SHALL give this device, each paired machine and each machine this device's T3 links to one state: ready to connect, connecting, connected, readable only, history only, asleep, refused or turned off. A machine SHALL count as connected only while its threads are read and a reply can reach its T3, so this device SHALL NOT while T3 is closed on it and only its history can be read. A connected machine SHALL name the route in use. Any other SHALL say why in plain words, and what puts it right: one press, a pairing link from its own T3, or nothing here. A machine that only another machine's T3 links to SHALL name that machine, and one a scan found SHALL say so. Step 2 of setup and Connections SHALL show those states and reasons. The server SHALL keep a running press and the reason of a failed one, so a reload or a second window shows the same. Every machine T3 links to SHALL be listed, up to 1,000.

#### Scenario: Fresh install with two linked machines
- **WHEN** step 2 opens before anything is connected and this device's T3 links to two machines
- **THEN** it lists this device as not connected yet, and both machines with the way each will be reached

#### Scenario: Machine asleep
- **WHEN** a linked machine answers at none of its addresses, because it sleeps, has no network or its T3 is closed
- **THEN** its row names all three and says to check it and try again, and that Tailscale may be off there when only Tailscale leads to it

#### Scenario: Reload during a press
- **WHEN** the page is reloaded while a machine is connecting, or after it failed
- **THEN** the row shows that it is connecting, or the same reason, and the press is not made twice

#### Scenario: T3 closed on this device
- **WHEN** T3 on this device is closed and a linked machine is not connected
- **THEN** its row says that it needs T3 open on this device, and it can be connected once T3 is open

#### Scenario: Only the history of this device can be read
- **WHEN** T3 on this device is closed, a history reader reads its threads, and the person presses `Connect this device` or `Try again`
- **THEN** its row says that its threads show and cannot be answered yet and to open T3, setup stays on step 2, and the device is connected once T3 is open

### Requirement: One Press Connects Every Machine It Can
Step 2's main button SHALL connect this device and every listed machine that this device's T3 can connect and does not report asleep, and SHALL say so, such as `Connect 2 machines`, also while another machine is still connecting. Enter SHALL do the same, and so SHALL the marker of any later step. After such a press setup SHALL move on by itself once this device and every machine this device's T3 links to are connected, to the step whose marker was pressed or else to the next one, and only while step 2 is open. The server SHALL run at most ten presses at a time, and the others SHALL wait for their turn. A machine that fails SHALL keep its reason on screen with `Try again`, and one that refused SHALL keep it also when T3 then finds that it answers. What a press said SHALL count no more once T3 on this device has started again, such as that it is too old or does not link machines. Going on without a machine SHALL be a button of its own that names what is left out, and SHALL NOT follow from any other press. Each machine SHALL also connect from its own row, in any order, from setup and from Connections, without moving setup on.

#### Scenario: Two machines, one refuses
- **WHEN** the person presses the main button, one linked machine connects and another refuses
- **THEN** setup stays on step 2, the refused machine shows its reason and `Try again`, and a separate button offers to go on without it by name

#### Scenario: One is still connecting
- **WHEN** Attic is connecting by itself or from its own row, and Studio is ready to connect
- **THEN** the main button says `Connect Studio` and connects it

#### Scenario: T3 on this device is updated
- **WHEN** Studio's row says that T3 on this device is too old, and the person updates T3 there
- **THEN** the row offers `Connect` again as soon as the new T3 runs, whether or not this device is connected

#### Scenario: All connected
- **WHEN** the main button was pressed and the last machine connects while step 2 is open
- **THEN** setup moves to the next step

#### Scenario: One machine from its row
- **WHEN** the person connects the last machine from its own row
- **THEN** setup stays on step 2 and the main button says `Continue`

#### Scenario: Connected later
- **WHEN** the person goes on without a machine, and later connects it from setup or from Connections
- **THEN** it connects the same way, and its threads then count in the inbox and in the list of workstreams

#### Scenario: Marker of a later step
- **WHEN** the person went back to step 2, a machine is not connected, and they press the marker of step 5
- **THEN** the machines are connected as the main button does, and step 5 opens once they are

#### Scenario: Many linked machines
- **WHEN** this device's T3 links to 60 machines and the person presses the main button
- **THEN** step 2 lists all 60, and all are connected with that press

### Requirement: The Way To A Machine Is Said Before And After The Press
Before a machine that this device's T3 links to is connected, its row SHALL say over which routes the press goes, from the addresses T3 has for it and not from those a look through Tailscale found. When T3 Connect is not among them, it SHALL also say that T3 Connect works too after that, if it is on there, because T3 does not say whether it is. When only Tailscale leads to a machine that does not answer and Tailscale does not run on this device, the row SHALL say to turn it on, or where to get it when it is not on this device, and nothing else. It SHALL say that Tailscale is needed once for a machine that was not connected before. For one that was, it SHALL say the same words for every such machine, so Health can name the cause once. No row SHALL tell the person to turn on T3 Connect. Tailscale SHALL count as on only while this device has an address in it. When it comes on or goes off here, T3 SHALL be asked for its machines again at once, or right after a question that is out, and a press that got no answer before from a machine with an address on Tailscale SHALL say nothing any more. Once Tailscale came on, that such a machine did not answer T3 before SHALL count no more, nor that it does not in the first twenty seconds, in which Tailscale still looks for its machines, unless it goes off again. Until then its row SHALL offer `Connect`, T3 SHALL be asked every few seconds while a screen shows the machines, and a press SHALL go on until the machine answers or that time is over, while presses that wait for their turn go first. By itself it SHALL hand a machine one code and no more. A machine that Tailscale does not lead to SHALL stay as it was. A machine that was connected before SHALL be tried again at once, also with no page open, and SHALL say that it is connecting for as long. An address on Tailscale that the person enters while Tailscale does not run here and nothing answers SHALL be answered with that reason within five seconds.

A connected machine SHALL say which routes take over when the one in use stops, which are those that answer, and which better one it switches to: one that answers before one that does not, and also one that never answered so far. Setup and Connections SHALL say so in the same words, and Connections SHALL mark each address as in use or in reserve. For a machine that can be read and not answered, Connections SHALL say the same beside its settings. The map in Connections SHALL give each machine the room its line needs.

#### Scenario: Only Tailscale is known
- **WHEN** T3 has only a Tailscale address for Studio and Studio is not connected yet
- **THEN** its row says `Connects over Tailscale. After that, T3 Connect works too, if it is on there.`

#### Scenario: T3 Connect is known
- **WHEN** T3 has a Tailscale and a T3 Connect address for Studio
- **THEN** its row says `Connects over Tailscale or T3 Connect.`
- **AND** it connects with Tailscale off, and then says `Connected over T3 Connect. Switches to Tailscale when that answers.`

#### Scenario: Tailscale off on this device
- **WHEN** T3 has only a Tailscale address for Studio and Tailscale is off on this device
- **THEN** its row says `Turn on Tailscale once to connect Studio. After that, T3 Connect works too, if it is on there.`, and offers no pairing link

#### Scenario: Tailscale is turned on
- **WHEN** the person turns Tailscale on while that row is on screen
- **THEN** the row says how Studio is reached and offers `Connect`, and T3 is asked again at once
- **AND** when Studio still does not answer T3 twenty seconds later, the row says that it is asleep, offline, or that T3 or Tailscale is off there

#### Scenario: Pressed right after Tailscale came on
- **WHEN** the person presses `Connect` for Studio while Tailscale still looks for its machines
- **THEN** the row says that it is connecting, and Studio connects with that press as soon as Tailscale has found it

#### Scenario: Tailscale is turned on again
- **WHEN** Studio was connected over Tailscale, Tailscale is off on this device, and the person turns it on
- **THEN** Dusk tries Studio at once and its row says that it is connecting, until it is connected or twenty seconds have passed

#### Scenario: Tailscale is not on this device
- **WHEN** T3 has only a Tailscale address for Studio and this device has no Tailscale
- **THEN** its row says where to get it and to sign in with the same account as on Studio

#### Scenario: A route in reserve
- **WHEN** Studio is connected over Tailscale and answers over T3 Connect too
- **THEN** setup and Connections say `Connected over Tailscale. T3 Connect takes over if that stops.`

#### Scenario: The route in reserve takes over
- **WHEN** Tailscale stops
- **THEN** they say `Connected over T3 Connect. Switches to Tailscale when that answers.`

### Requirement: A Machine Connected With One Press Can Be Answered
The server SHALL ask this device's T3 for a machine's pairing code on a session that may read threads, send replies, pair clients and read T3 Connect's state, and SHALL end that session in T3 when the code came or failed to. It SHALL then ask the machine for reading, replies and `relay:read` only. A second press while one runs SHALL join it, and a press on a connected machine SHALL make nothing new in T3.

#### Scenario: Reply to a linked machine
- **WHEN** a linked machine was connected with one press and the person confirms a reply to one of its threads
- **THEN** the reply arrives in that machine's T3

#### Scenario: Nothing left in T3
- **WHEN** a press ends, connected or not
- **THEN** this device's T3 lists no session that Dusk made for it

### Requirement: A Read-Only Machine Is Put Right With One Button
A machine whose session may read and not reply SHALL say that it can be read and not answered, in setup, in Connections and on its cards, with one button, `Allow replies`, that connects it again with replies. Its cards SHALL NOT offer a reply box until then. Setup SHALL wait for such a machine as for one that is not connected, and going on SHALL be a button that names what is left out, such as `Go on without replies to Studio`. When no press can give replies, because this device's T3 does not link to the machine or a press gave reading alone, its row SHALL say to create a pairing link with Standard permissions in that machine's T3, and SHALL take that link. A pairing link made for reading alone SHALL be taken, and the answer SHALL say that the machine can be read and not answered. A session that ended SHALL say so and offer `Connect again`. A new pairing SHALL replace the machine's session on every route, and SHALL NOT replace a working one that may do more.

#### Scenario: Paired by an earlier build
- **WHEN** an earlier build paired a linked machine for reading only and the person presses `Allow replies`
- **THEN** the machine is connected with replies, keeps its name, settings and cards, and is listed once

#### Scenario: Every other machine is connected
- **WHEN** one machine can be read and not answered and every other one is connected
- **THEN** setup stays on step 2, the main button says `Allow replies on Studio`, and the other button `Go on without replies to Studio`

#### Scenario: Only a link gives replies
- **WHEN** a machine this device's T3 does not link to was paired with a link made for reading alone
- **THEN** its row says where in its T3 a link with Standard permissions is made, and pasting that link connects it with replies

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
A T3 Connect address SHALL count as one only over https, without a port, when the whole host name is `prod-`, hexadecimal digits and `.t3coderelay.com`, and it resolves to a public address. A code or a session SHALL be sent only to an address T3 gave, in a link or from the machine's own T3, or one the person entered, in a pairing link or beside a code. What was entered and cannot be used SHALL be refused with where to get a good one. A link or an address on the loopback works only on its own machine. Its code SHALL go to T3 on this device only when it may be meant for that: it was given for this device, or nothing but a link connects this device, also because T3 refused the last press on it. Any other SHALL be named as that before anything is tried, with what connects the machine: T3's own link between the two, or a new link after Tailscale HTTPS was turned on there. While this device is not connected either, the answer SHALL also say what connects it, because the link may be its own. Plain http SHALL be used on this device, and on a Tailscale address only while the connection leaves over this device's own Tailscale, checked before anything is sent. Elsewhere it SHALL be refused unless insecure LAN is allowed. An address that cannot be used SHALL be said, not dropped in silence, when the machine has no other.

#### Scenario: Look-alike host
- **WHEN** a link or a pasted pairing link names `prod-0a1b.t3coderelay.com.example.net`, `t3coderelay.com` alone, or a host with a port or a user name
- **THEN** nothing is sent to it

#### Scenario: Tailscale address with Tailscale off
- **WHEN** Tailscale is off on this device and another computer on its network answers for a machine's Tailscale address over plain http
- **THEN** the connection is closed before a byte is sent

#### Scenario: Pairing link with a T3 Connect address
- **WHEN** the person pastes a pairing link whose address is a machine's T3 Connect address
- **THEN** the machine is paired over T3 Connect

#### Scenario: Pairing link that works only on its own machine
- **WHEN** this device is connected and the person pastes a link that T3 on another machine made with the address `http://127.0.0.1:3773`
- **THEN** T3 on this device never sees its code
- **AND** the answer says that the link only works on the machine it was made on, and to link that machine in T3 here, which works over T3 Connect too

### Requirement: A Machine That Was Left Out Is Offered Once
Once setup was finished or skipped, the server SHALL file one card for each machine that this device's T3 links to, that is not connected and that one press can connect, as soon as T3 finds that it answers. The card SHALL be an offer and no alert. It SHALL name the machine and what connecting it brings, hold the press that connects it with what that press said, stand among the cards of low priority unless a rule of the person says otherwise, go to no phone, and offer Done and Snooze. A machine SHALL be offered once: after Done, a restart or a year no other card SHALL name it. None SHALL be filed for a machine the person disconnected in Dusk, nor for one that takes a pairing link. The card SHALL close by itself and say why once the machine is connected, wherever that was pressed, once the person disconnects it in Dusk, or once T3 links to it no more. A list T3 gave before this device last connected SHALL NOT close it. A press that gave reading alone, or whose machine went to sleep, SHALL leave it open with what helps.

#### Scenario: Left out in setup
- **WHEN** the person went on in setup without Studio because its T3 was closed, and that T3 is opened later
- **THEN** one card says `Studio can be connected`, and nothing goes to a phone
- **AND** its button `Connect` connects Studio, and the card closes and says that Studio is connected

#### Scenario: The person does not want it
- **WHEN** the person presses Done on that card, and Studio then sleeps and wakes up, or Dusk starts again
- **THEN** no card names Studio again, and Connections still offers it

#### Scenario: Linked after setup
- **WHEN** the person links Attic in T3 a week after setup
- **THEN** one card offers Attic

### Requirement: T3 Lists Dusk By Its Own Name And Its Computer
T3 lists every client that may use it. Each session Dusk has in a T3 SHALL say there that it is Dusk and which computer it runs on, such as `Dusk on Laptop`, whichever way it was made: that of this device, the one it asks for a machine's code with, the one for T3's tools, that of a linked machine and that of a pasted pairing link. T3 puts the name of a link before the one a client brings, so with a pasted link Dusk SHALL also give its name as what it runs on, which T3 shows in the line below. The server SHALL keep that name with the connection, because the computer can get another one.

#### Scenario: Connected with one press
- **WHEN** Dusk on Laptop connects Studio with one press
- **THEN** T3 on Studio lists `Dusk on Laptop · via Laptop`

#### Scenario: Connected with a link that has a name
- **WHEN** the person connects Studio with a link that `t3 pair` made there
- **THEN** T3 on Studio lists `t3 pair`, as it does the person's browsers, and `Dusk on Laptop` in the line below

### Requirement: A Connection To Another Machine Is Renewed Before It Ends
T3 lets the session of a machine live for 30 days. In the last seven of them the server SHALL get the next one by itself, the way a press does: this device's T3 gives a code for that machine, and that machine trades it for a session. It SHALL hand the code to one address alone, which this device's T3 gives for that machine: the one in use when T3 gives that one, else the best that answers as that machine, whatever the machine says of itself. Right before that, and once more before the next session is used, the T3 at that address SHALL say that it still takes the one in use. So one that the person revoked there never leads to another, and none leads from a server that only says it is that machine. The next one SHALL have exactly the permissions of the one in use, whatever the code allows, and SHALL be left unused when T3 gives others, or one that ends no later. The one in use SHALL stay in use until the machine takes the next, and until what the person is sending there, such as a reply, has its answer. The next SHALL then take its place at once, on every address of the machine except one that was paired by itself and may do more. A disconnect SHALL also name the entry that a renewal may have left there unused. The machine keeps its name, settings and cards.

The server SHALL ask for nothing while the machine is asleep, and SHALL renew it once it is back, as long as its session holds. Nor SHALL it ask while this device is disconnected, turned off or closed, or where one press could not connect the machine. After a try that failed it SHALL wait an hour, or a day when that machine was handed the code, because T3 there lists each session it gave. A session that ended, was refused or was revoked SHALL come back with a press alone. A disconnect and a press on the machine SHALL cut a renewal off, which SHALL store nothing afterwards. A renewal SHALL say nothing, whether it works or fails: no row, card or alert. Only while the connection starts over MAY the row say for a moment that it connects. The server's log SHALL say of one that failed how far it came, without the name or the address of the machine.

#### Scenario: A month later
- **WHEN** Studio was connected 23 days ago and is awake
- **THEN** it stays connected without a press, and nothing on the screen says so
- **AND** T3 on Studio has two sessions of Dusk until the older one is over, and the one it shows as connected is the one in use

#### Scenario: Connected for reading alone
- **WHEN** Studio was connected for reading alone, and the link in this device's T3 allows everything
- **THEN** Studio can be read after the renewal, and not answered

#### Scenario: An address that only the machine itself names
- **WHEN** Dusk uses an address that Studio named itself, and this device's T3 links to Studio at another one
- **THEN** the code goes to the one this device's T3 has, and the next session is used on both
- **AND** when what answers there does not take the session in use, or nothing answers there, no address gets a code

#### Scenario: Asleep in the last week
- **WHEN** Studio sleeps as its last week begins and wakes up two days later
- **THEN** it is renewed then
- **AND** had it slept until its session was over, its row would say that its T3 ended the connection and offer `Connect again`

#### Scenario: Revoked in T3
- **WHEN** the person revokes Dusk's entry in T3 on Studio, before a renewal or while one runs
- **THEN** Studio stays refused, also after a restart, until the person presses `Connect again`

#### Scenario: The next one is no good
- **WHEN** T3 on Studio gives no session, one with other permissions, or one it does not take
- **THEN** Studio goes on with the one it has, its connection does not break, and Dusk tries again a day later
- **AND** a disconnect of Studio also names the entry that this left in T3 there

#### Scenario: A reply is on its way
- **WHEN** a reply to a card of Studio is on its way as T3 there gives the next session
- **THEN** the reply arrives and Dusk hears of it, and the connection goes over to the next session after that
- **AND** the same holds for an answer to a question of T3 and for a new thread

### Requirement: A Disconnect Ends Access And Says What Is Left
Disconnecting a machine SHALL stop a press on it that runs, and that press SHALL store nothing afterwards. The server SHALL end this device's own sessions in T3 with T3's command, also one that a pairing cut off by the disconnect had just made, and also the earlier ones when this device is paired again. T3 lets no session end itself and none end one on another machine, so for another machine the answer to a disconnect and Connections SHALL say in one sentence where in its T3 the person revokes Dusk. They SHALL say the same for this device when T3's command did not end the session in time. The sentence SHALL name the entries as T3 lists them: every one with the name the connection was made with, also after this computer got another name, and that of every other session it was given there that is not over, such as one a newer connection took the place of. What an earlier disconnect named it need not name again. A connection of an earlier version has no name, so there it SHALL say that Dusk can stand under Inbox or under the name of its link. The removal of Dusk SHALL name the entries by this computer's name, and say that older ones can have another. The sentence SHALL stay until the next press, and SHALL NOT show when nothing is left. The server SHALL NOT end sessions of other clients.

#### Scenario: This device
- **WHEN** the person disconnects this device
- **THEN** its T3 lists no session of Dusk any more, whether T3 is open or closed, and nothing more is said

#### Scenario: Another machine
- **WHEN** the person disconnects another machine, awake or asleep
- **THEN** it leaves the list, and Connections says to open Settings, Sharing & access in T3 on that machine and to revoke every entry there that says `Dusk on Laptop`

#### Scenario: Put right with a press
- **WHEN** a connection of an earlier version could only be read, one press put it right, and the person disconnects the machine a day later
- **THEN** Connections names both entries, and only the older one when the person had already revoked the newer one in T3

#### Scenario: This computer got another name
- **WHEN** Dusk connected Studio while this computer was called Laptop, it is called Workshop now, and the person disconnects Studio
- **THEN** Connections says to revoke every entry that says `Dusk on Laptop`

#### Scenario: Disconnect during a press
- **WHEN** the person disconnects a machine while a press on it runs
- **THEN** the machine stays disconnected, also when its T3 had accepted the code by then

#### Scenario: T3's command does not end it
- **WHEN** the person disconnects this device and T3's command fails or takes too long
- **THEN** the device is disconnected all the same, and Connections says where to revoke Dusk on it

### Requirement: Plain Http On A Home Network Needs A Yes
A pairing link, or an address with a code, that leads to a plain http address on a private network SHALL be refused before anything is sent there, with a mark that the person may decide. Setup and Connections SHALL then ask in place of the refusal: "This network is not encrypted. Others on it could read along or use this connection. Connect anyway?" The button that sends nothing SHALL have the focus, and Enter in the field SHALL NOT go on. After the yes, that same link SHALL go to that address.

The yes SHALL count for that one address of that one machine and SHALL be kept with it, so the machine is connected again after a restart. Another link SHALL ask again. An address of plain http that T3 names for the machine later SHALL NOT be used by it, neither for the session nor for a renewal.

Everything else that is refused SHALL stay refused, with a yes as well: plain http outside a private network, plain http for T3 Connect, a name that leads to an address outside a private network, and a link without its code. Plain http on Tailscale SHALL still leave over Tailscale alone. The field for several links SHALL keep such a link and say why, because one question cannot stand for several addresses.

#### Scenario: A link of the home network
- **WHEN** the person pastes a link to `http://192.168.1.20:3773` and presses Pair
- **THEN** the question shows with its first button in focus, and nothing has been sent to that address

#### Scenario: Connect anyway
- **WHEN** the person presses `Connect anyway`
- **THEN** that machine is connected over that address, and is again after a restart

#### Scenario: Not after all
- **WHEN** the person presses the other button, or changes the link
- **THEN** the question goes away, the field keeps what it holds, and nothing is sent

#### Scenario: A name that leads elsewhere
- **WHEN** the person says yes to `http://studio.local:3773`, and that name leads to an address outside a private network
- **THEN** the link is refused, and nothing is sent

#### Scenario: Several links at once
- **WHEN** one of several links leads to plain http on a home network
- **THEN** the others are connected, and that one stays in the field with the reason
