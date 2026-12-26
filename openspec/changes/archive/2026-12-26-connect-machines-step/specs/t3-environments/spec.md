## MODIFIED Requirements

### Requirement: Machines Linked in T3
For each paired machine that advertises peer links, the server SHALL read the environments that machine links to in T3. Only this device's own pairing SHALL ask for the `access:read` scope that addresses need, and SHALL pair with the usual scopes and a new code when T3 refuses it; other machines SHALL be asked for reading, replies and `relay:read` alone. A machine that does not advertise peer links SHALL NOT be asked. `GET /api/environments` SHALL list, under the machine that reported them, the linked environments that are not paired here and are not this device, with their label, status and route hints reduced to origins. Settings SHALL show them on the Map and in the List with their state and one action: Connect, for a machine this device's T3 links to, which connects it with one press as `machine-connections` says, or Pair, which opens pairing with a link from that machine's own T3. Settings SHALL show an environment several machines report once, with one action, from this device's report before another machine's, and find it on the Map and in the List by its name or the reporting machine's name alike. A linked-machine answer that arrives after T3 stopped offering peer links SHALL be dropped, and a refused address list SHALL NOT be followed by a request for names once T3 stopped offering them. A linked environment with no label SHALL be named by its ID, cut to the name limit. Pairing with a link SHALL expect the machine it was opened for, and SHALL read the route from the link. A machine with no links SHALL look as it does today.

#### Scenario: This device links to another machine
- **WHEN** this device's T3 links to a machine that is not paired here and the operator presses Connect
- **THEN** it is connected with no code, and Connections lists it as a machine of its own

#### Scenario: Paired machine links to another
- **WHEN** only another paired machine reports a linked environment that is not paired here
- **THEN** Connections shows it under that machine with a Pair action, and the summary counts it once

#### Scenario: Pairing a linked environment
- **WHEN** the operator presses Pair on a linked environment and pastes a pairing link from its T3
- **THEN** it is paired over the link's address, and a machine that answers with another ID is refused

#### Scenario: T3 refuses the wider scope
- **WHEN** T3 refuses `access:read` while this device pairs
- **THEN** this device pairs with the usual scopes, and its linked environments are listed by name

#### Scenario: Searching the list
- **WHEN** the operator searches the List for a linked environment's name
- **THEN** the list shows that environment under the machine that reported it

#### Scenario: Two machines report one environment
- **WHEN** two paired machines report the same linked environment
- **THEN** the Map and the List each show one action for it, and a search finds the same environments in both

#### Scenario: Pairing link for a reported address
- **WHEN** the operator opens Pair on a linked environment reported on Tailscale and pastes a pairing link on another route
- **THEN** the route is read from the link, and it pairs

#### Scenario: Peer links withdrawn while a request is out
- **WHEN** T3 stops offering peer links while a request for them is still out
- **THEN** its late answer is dropped and the machine shows no linked environments

#### Scenario: Peer links and access withdrawn while a request is out
- **WHEN** T3 stops offering peer links and withdraws access while a request for addresses is out, and then refuses that request
- **THEN** no request for names follows, the machine stays online, and its connection stays open

#### Scenario: Server without peer links
- **WHEN** a paired T3 server does not advertise peer links, or refuses the request
- **THEN** the machine shows no linked environments, its connection stays open, and it keeps syncing

### Requirement: One T3 Profile per Inbox
A Dusk data folder SHALL be bound to the T3 profile of this device's first local pairing: the environment ID of the stored machine flagged as this device, and only an ID T3's own data folder names. A fresh install SHALL have no binding until that pairing. An install upgraded with this device already stored SHALL take the binding from it at startup. When the local T3's environment ID is readable and differs from the binding, the server SHALL NOT register, pair or renew that profile as this device, SHALL NOT read its local history, and SHALL NOT route any local action, a reply, configure, settle, start, `t3` command or MCP call, to the local `t3` command or the local route. The bound machine's stored cards SHALL stay its own, and other paired machines SHALL keep working. When a binding exists and the local T3's ID cannot be read, the bound machine SHALL be treated as offline, no `local` placeholder or second copy SHALL be added, and no local action SHALL run until the ID reads again and matches. The `local` placeholder and adopting T3's runtime ID SHALL apply only to an install with no binding yet. The server SHALL NOT clear the operator's removal of the bound machine; only the operator's own pairing SHALL. On a mismatch, `GET /api/environments` SHALL carry the state, the ID the inbox is bound to, and a plain message, without that ID, saying that the T3 on this computer is not the one Dusk was set up with, that its threads are not shown, and that the README says how to use it. Connections and setup SHALL show that message as the server wrote it, and Health SHALL carry the state. The README SHALL say how to start with a fresh data folder under the heading the message names.

#### Scenario: Switching T3 profiles
- **WHEN** the operator wants this computer's Dusk to serve another T3 profile
- **THEN** the README says to start Dusk with a fresh data folder

#### Scenario: Fresh install binds at its first pairing
- **WHEN** a fresh install with a stock T3 and no history reader completes setup and pairs this device
- **THEN** the inbox is bound to that profile and shows its threads

#### Scenario: Upgrade binds once
- **WHEN** an install `main` ran, with this device stored, starts on this build and restarts
- **THEN** it is bound to that profile, this device is paired once with no duplicate card or alert, and a new ask gives one card and one alert

#### Scenario: Another profile with the earlier ID configured
- **WHEN** profile A was paired, the server restarts on B's folder with A's ID configured, both hold a thread with the same ID and different asks, and the operator replies to B's card
- **THEN** B is not paired or read, A shows offline, Connections and setup show the message, and the reply reaches no T3

#### Scenario: Another profile whose ID appears later
- **WHEN** profile A was paired and the server restarts on B's folder before B's ID is written, and B's ID is written later
- **THEN** no placeholder is added and nothing local runs while the ID cannot be read, and once it reads the inbox refuses B and names A

#### Scenario: Same IDs on a readerless profile
- **WHEN** an open ask was synced from A, and the server restarts onto readerless B, which holds the same thread and message IDs with other text, while A runs
- **THEN** A's ask shows once, as A's, with A's text, and B is never contacted

#### Scenario: Removed profile restored
- **WHEN** paired A stops, its ID and runtime files are removed, a compatibility pairing is tried, A is deleted, then A is restored and the server restarts
- **THEN** the compatibility pairing is refused, no placeholder or copy is added, and A stays disconnected until the operator pairs it

#### Scenario: Bound machine deleted after a switch
- **WHEN** the server switched from A to an empty profile B and the operator deletes A
- **THEN** nothing registers B, A's card keeps A's link and takes no action, and the inbox still names A

#### Scenario: T3 stopped and started on the same profile
- **WHEN** T3 stops and starts again on the bound profile, on another port
- **THEN** this device goes offline, comes back, and no machine, ask or card is added twice
