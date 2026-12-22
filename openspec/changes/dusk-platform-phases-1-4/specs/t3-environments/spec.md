## Purpose
Connects Dusk to one or more T3 servers over whichever route works at that moment, so that the operator sees one inbox across every machine their agents run on.

## ADDED Requirements

### Requirement: Environments with Several Routes
The server SHALL support any number of T3 environments, each with one or more routes. A route SHALL be one of Local, LAN, Tailscale or T3 Connect, tried in that order unless the operator has chosen a preferred route, which is tried first. T3's own environment ID SHALL be the identity, so two routes that report the same T3 environment SHALL be treated as one environment. A check of a route SHALL give up after a few seconds, so a route that hangs cannot stall the others.

#### Scenario: Active route stops answering
- **WHEN** the active route of an environment fails and another of its routes is healthy
- **THEN** the server moves to the healthy route at once, without operator action, and the interface shows which route is in use

#### Scenario: Preferred route recovers
- **WHEN** a more preferred route becomes healthy again
- **THEN** the server returns to it only after three checks in a row succeed and at least 15 seconds after the last switch, so an unstable route does not cause constant switching

#### Scenario: No route works
- **WHEN** every route of an environment is down
- **THEN** the environment is shown as unreachable, its open cards stay in the queue marked as out of date, and no ask is closed

#### Scenario: Same server added twice
- **WHEN** the operator adds a Tailscale address for a server already connected over LAN
- **THEN** the address becomes a second route of the existing environment and no card is duplicated

### Requirement: Sign-In or Direct Pairing
The operator SHALL be able to connect an environment by signing in through T3 Connect or by pairing with it directly. T3 Connect sign-in SHALL use a device code: the browser receives only a short-lived sign-in handle, the code to enter and an HTTPS address on T3's own domain, and one sign-in pairs one machine. Direct pairing SHALL accept a pairing link, or a pairing code together with the machine's address. Credentials SHALL stay on the server, sealed per environment, route and address with a key file that only the service user can read, and SHALL NOT appear in API responses, live events, logs or the browser.

#### Scenario: Direct pairing
- **WHEN** the operator pairs with a T3 server directly
- **THEN** the environment connects without a T3 Connect account

#### Scenario: Pairing code without an address
- **WHEN** the operator enters a pairing code and no machine address
- **THEN** pairing is refused with a message that asks for the address, and nothing is stored

#### Scenario: Build without T3 Connect
- **WHEN** the installation has no T3 Connect client ID
- **THEN** the interface shows no sign-in button and no note that sign-in is off, and offers direct pairing

#### Scenario: Credential expires
- **WHEN** an environment rejects its stored credential
- **THEN** one sign-in card appears for that environment and the other environments keep syncing

### Requirement: Reading Through T3's Own Interface
The server SHALL read threads, messages, runs, queued work, open requests and model changes from each paired environment through T3's authenticated stream. A host without the kit's `t3-history` command SHALL still fill the inbox from its paired environments.

#### Scenario: Host without the history reader
- **WHEN** a paired environment streams threads to a host that lacks `t3-history`
- **THEN** its asks appear as cards, and no health check or card mentions the missing reader

#### Scenario: T3 omits message bodies
- **WHEN** T3 sends a thread with an open request and no message bodies
- **THEN** the server loads the ask before showing the card, and refuses an answer to a request that has since changed

### Requirement: Replies Reach the Owning Environment
Every thread, card and reply SHALL carry the identity of its environment, and a reply SHALL be sent only to the environment that owns the thread. A confirmed reply SHALL be sent once, and SHALL NOT be sent again after a reconnect.

#### Scenario: Two environments hold the same thread identifier
- **WHEN** the operator answers a card and another environment has a thread with the same identifier
- **THEN** the reply goes only to the environment the card came from

#### Scenario: Connection drops during a reply
- **WHEN** the socket to an environment drops after a reply was handed to it
- **THEN** the server does not send the reply again when it reconnects

#### Scenario: Single-host install upgrades
- **WHEN** an install with one local T3 server upgrades
- **THEN** its existing cards belong to that local environment, with none lost or duplicated

### Requirement: Connections in Settings
Settings SHALL list each environment with its routes, the route in use and its status. The operator SHALL be able to add a route, choose a preferred route, turn a machine off and on, check every route now, test reply access without writing anything, pair again, and disconnect a machine. Disconnecting SHALL delete the machine's stored credentials.

#### Scenario: Machine turned off
- **WHEN** the operator turns a machine off
- **THEN** its routes stop being checked, its cards leave the queue, and they return when it is turned on again

#### Scenario: Machine disconnected
- **WHEN** the operator confirms disconnecting a machine
- **THEN** its environment and every credential stored for it are deleted

### Requirement: T3 Stays Unmodified
Dusk SHALL work with unmodified T3 Code servers. It SHALL read T3 data without writing to T3's storage, and SHALL change threads only through T3's own interfaces.

#### Scenario: Reply to a remote thread
- **WHEN** the operator replies to a thread in a remote environment
- **THEN** the reply is delivered through T3's own interface and T3's stored data is not written directly

#### Scenario: Older T3 projection
- **WHEN** the local T3 server uses an older storage layout
- **THEN** the server reads it in compatibility mode and does not search the disk for other T3 installations
