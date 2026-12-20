## Purpose
Connects Dusk to one or more T3 servers over whichever route works at that moment, so that the operator sees one inbox across every machine their agents run on.

## ADDED Requirements

### Requirement: Environments with Several Routes
The server SHALL support any number of T3 environments, each with one or more routes in a preferred order. A route SHALL be one of Local, LAN, Tailscale or T3 Connect. Two routes that report the same T3 environment SHALL be treated as one environment.

#### Scenario: Active route stops answering
- **WHEN** the active route of an environment fails and another of its routes is healthy
- **THEN** the server moves to the healthy route without operator action, and the interface shows which route is in use

#### Scenario: Preferred route recovers
- **WHEN** a more preferred route becomes healthy again
- **THEN** the server returns to it only after several checks in a row succeed, so an unstable route does not cause constant switching

#### Scenario: No route works
- **WHEN** every route of an environment is down
- **THEN** the environment is shown as unreachable, its open cards stay in the queue marked as out of date, and no ask is closed

#### Scenario: Same server added twice
- **WHEN** the operator adds a Tailscale address for a server already connected over LAN
- **THEN** the address becomes a second route of the existing environment and no card is duplicated

### Requirement: Sign-In or Direct Pairing
The operator SHALL be able to connect an environment by signing in through T3 Connect or by pairing with it directly. Credentials SHALL stay on the server and SHALL NOT appear in API responses, live events, logs or the browser.

#### Scenario: Direct pairing
- **WHEN** the operator pairs with a T3 server directly
- **THEN** the environment connects without a T3 Connect account

#### Scenario: Credential expires
- **WHEN** an environment rejects its stored credential
- **THEN** one sign-in card appears for that environment and the other environments keep syncing

### Requirement: Replies Reach the Owning Environment
Every thread, card and reply SHALL carry the identity of its environment, and a reply SHALL be sent only to the environment that owns the thread.

#### Scenario: Two environments hold the same thread identifier
- **WHEN** the operator answers a card and another environment has a thread with the same identifier
- **THEN** the reply goes only to the environment the card came from

#### Scenario: Single-host install upgrades
- **WHEN** an install with one local T3 server upgrades
- **THEN** its existing cards belong to that local environment, with none lost or duplicated

### Requirement: T3 Stays Unmodified
Dusk SHALL work with unmodified T3 Code servers. It SHALL read T3 data without writing to T3's storage, and SHALL change threads only through T3's own interfaces.

#### Scenario: Reply to a remote thread
- **WHEN** the operator replies to a thread in a remote environment
- **THEN** the reply is delivered through T3's own interface and T3's stored data is not written directly
