## MODIFIED Requirements

### Requirement: Setup Map Of T3 Machines
The server SHALL list, at `GET /api/environments/setup-map`, this device, every paired machine, every machine a paired T3 links to, and every T3 server the last tailnet scan found, once per T3 environment ID. Before this device is connected, the machines its T3 links to SHALL come from T3's own `t3 environment list`, read in the background without a session. The map SHALL answer at once and SHALL say that it is still looking until T3 has given that list. A list that runs out of time or fails on the way SHALL be read again and SHALL NOT end the looking. Only a T3 that cannot be asked this way SHALL end it: no command here, another profile, or a version that does not know the command. The map SHALL then list the other machines and raise no error. Each time this device connects, its T3 SHALL name the links over its interface, and the map SHALL say that it is still looking until T3 has answered there, whatever was known before. While T3 does not answer there, a list its command was asked for since then SHALL stand in. After a refusal there, the command alone SHALL decide. Each entry SHALL carry its routes with a kind read from its address, whether it is paired, how it was found, and its state from `machine-connections`. The server SHALL NOT read T3's connection catalog, touch the system keychain, or carry a T3 client ID.

#### Scenario: Linked machine with a Tailscale address
- **WHEN** this device's T3 links to a machine whose address is on a `*.ts.net` host
- **THEN** the map lists that machine as linked and not paired, with a Tailscale route

#### Scenario: Paired machine is not listed twice
- **WHEN** a machine is paired and also linked from this device's T3
- **THEN** the map lists it once, as paired

#### Scenario: Slow link list
- **WHEN** a linked machine is asleep and T3 takes ten seconds to list its links
- **THEN** the map answers at once with this device, says it is still looking, and lists the linked machines once T3 answered

#### Scenario: List that runs out of time
- **WHEN** T3's command takes longer than the server waits for it
- **THEN** the map still says that it is looking, setup does not go on by itself, and T3 is asked again

#### Scenario: T3 opened late
- **WHEN** T3 is closed when step 2 opens, whether this device was connected before or not, and the user opens it, links it to another machine and presses the main button at once
- **THEN** the map says that it is looking until T3 has named its links, and setup does not go on before the new machine is on the list

#### Scenario: T3 from before it linked machines
- **WHEN** T3's command does not know `environment list`
- **THEN** the map says that it is no longer looking, and setup goes on with this device

### Requirement: Tailnet Scan On Request
The server SHALL look for T3 servers on the tailnet only when the user asks, by reading `tailscale status --json` and asking each online peer for T3's public descriptor over https, over plain http on its Tailscale name while the connection leaves over this device's own Tailscale, and over plain http on its tailnet address when insecure LAN is allowed. The map SHALL say whether Tailscale is on this device with its command there, and the look SHALL be offered only then, or on a page that has made one. Without the Tailscale command it SHALL find nothing and raise no error. A machine only the scan found SHALL be paired with a pairing link from its own T3.

#### Scenario: Peer runs T3
- **WHEN** the user presses the scan button and an online peer answers T3's descriptor
- **THEN** the map lists it as found, and offers to pair it with a pairing link from its T3

#### Scenario: No Tailscale
- **WHEN** the Tailscale command is missing
- **THEN** the scan finds nothing and the map still shows the other machines

### Requirement: Pairing Through T3's Links
The server SHALL pair a machine this device's T3 links to without a pairing code, by asking this device's T3 for a pairing credential through `peerLinks.pairClient` on a one-time session made and ended with the `t3` command. The credential SHALL be used once, on the best of the link's addresses that answers with the machine's ID, and SHALL give reading and replies. What T3 refuses SHALL be said with what to do about it: a link with narrow access, a T3 that is too old, a machine asleep, a link that ended or was removed, and linking turned off.

#### Scenario: Pair a linked machine
- **WHEN** the user connects a linked machine and T3 returns a credential
- **THEN** Dusk pairs that machine over the best of the link's addresses that answers and lists it as paired, with replies

#### Scenario: T3 cannot pair it
- **WHEN** T3 answers that the link cannot pair a client
- **THEN** the machine's row says why and what to do about it

#### Scenario: Removed in T3
- **WHEN** the machine was removed in T3 after the list was read, and the user connects it
- **THEN** its row says T3 no longer links to it, and it does not hold setup back

#### Scenario: Removed in T3 after it was connected
- **WHEN** the connection to a machine that was connected before has ended, T3 on this device no longer links to it, and the user connects it again
- **THEN** its row says T3 no longer links to it and takes a pairing link from that machine's own T3
