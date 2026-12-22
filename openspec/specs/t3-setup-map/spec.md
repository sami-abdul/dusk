# t3-setup-map Specification

## Purpose
How the server builds the list of T3 machines setup can pair with, from paired machines, machines T3 links to and, on request, the tailnet.

## Requirements

### Requirement: Setup Map Of T3 Machines
The server SHALL list, at `GET /api/environments/setup-map`, this device, every paired machine, every machine a paired T3 links to, and every T3 server the last tailnet scan found, once per T3 environment ID. Each entry SHALL carry its routes with a kind read from its address, whether it is online, whether it is paired, and how it was found. The server SHALL NOT read T3's connection catalog, touch the system keychain, or carry a T3 client ID.

#### Scenario: Linked machine with a Tailscale address
- **WHEN** this device's T3 links to a machine whose address is on a `*.ts.net` host
- **THEN** the map lists that machine as linked and not paired, with a Tailscale route

#### Scenario: Paired machine is not listed twice
- **WHEN** a machine is paired and also linked from this device's T3
- **THEN** the map lists it once, as paired

### Requirement: Tailnet Scan On Request
The server SHALL look for T3 servers on the tailnet only when the user asks, by reading `tailscale status --json` and asking each online peer for T3's public descriptor over https, and over http on the peer's tailnet address only when insecure LAN is allowed. Without the Tailscale command it SHALL find nothing and raise no error.

#### Scenario: Peer runs T3
- **WHEN** the user presses the scan button and an online peer answers T3's descriptor
- **THEN** the map lists it as found, with its Tailscale address for pairing

#### Scenario: No Tailscale
- **WHEN** the Tailscale command is missing
- **THEN** the scan finds nothing and the map still shows the other machines

### Requirement: Pairing Through T3's Links
The server SHALL pair a machine this device's T3 links to without a pairing code, by asking this device's T3 for a pairing credential through `peerLinks.pairClient` on a one-time session, and SHALL end that session in T3 once the call is answered.

#### Scenario: Pair a linked machine
- **WHEN** the user presses Pair on a linked machine and T3 returns a credential
- **THEN** Dusk pairs that machine over the link's address and lists it as paired

#### Scenario: T3 cannot pair it
- **WHEN** T3 answers that the link cannot pair a client
- **THEN** the user sees a plain message to pair with a code from that machine

### Requirement: Snapshot Across Machines
Setup's T3 snapshot SHALL add the threads of every other enabled paired machine to the threads the history reader reads on this device, one workspace per machine, and SHALL NOT count this device's threads twice.

#### Scenario: Reader works and a server is paired
- **WHEN** the history reader works and another machine is paired and online with threads
- **THEN** the snapshot shows this device's workspaces and one workspace for the other machine
