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
