# t3-setup-map Specification

## Purpose
How the server builds the list of T3 machines setup can pair with, from paired machines, machines T3 links to and, on request, the tailnet.

## Requirements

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

### Requirement: Snapshot Across Machines
Setup's T3 snapshot SHALL add the threads of every other enabled paired machine to the threads the history reader reads on this device, one workspace per machine, and SHALL NOT count this device's threads twice.

#### Scenario: Reader works and a server is paired
- **WHEN** the history reader works and another machine is paired and online with threads
- **THEN** the snapshot shows this device's workspaces and one workspace for the other machine

### Requirement: The Map Says How Far T3 Is Set Up Here
The setup map SHALL say whether T3 on the computer Dusk runs on is ready, installed but never opened, or not installed, as `t3-setup` judges it. It SHALL be read anew for every answer, so that a T3 that is installed or opened while Dusk runs shows with the next one, without a restart. While that computer never had a T3, its entry SHALL be `absent`: a fact and no fault, without a button. Such a computer SHALL NOT count among the machines, neither as connected nor as missing. A T3 that was there before and is gone is another matter, and its entry SHALL say why it does not answer.

#### Scenario: T3 is installed and opened while Dusk runs
- **WHEN** no T3 is on the computer as Dusk starts, and the person installs it and then opens it
- **THEN** the map says first that T3 is not installed, then that it was never opened, then that it is ready
- **AND** one press connects it

#### Scenario: Only another computer has a T3
- **WHEN** no T3 is on this computer and "Studio" is connected
- **THEN** the list says that 1 of 1 is connected

#### Scenario: T3 was deleted
- **WHEN** Dusk was connected to T3 on this computer and T3 was deleted since
- **THEN** its entry says that T3 Code is not installed, and it counts as missing

### Requirement: Setup Map Flags For Disconnect And Opening
While this device is not paired, its entry in `GET /api/environments/setup-map` SHALL include `disconnected: true` when the person has disconnected this device, and SHALL omit `disconnected` otherwise. It SHALL include `opening: true` only when this device has not been disconnected, no pairing failure stands, T3's files are ready, and either T3 is not answering yet or its unconfigured `t3` command is missing; it SHALL omit `opening` in all other cases, including after a failed pairing attempt or when `T3_CLI_BIN` is configured to a missing file.

#### Scenario: Disconnected this device
- **WHEN** the person disconnects this device in Connections
- **THEN** `GET /api/environments/setup-map` reports `disconnected: true` and omits `opening` on this device's entry until the person connects it again

#### Scenario: Opening states
- **WHEN** T3's data folder is ready without a prior pairing failure and T3 is not yet answering, or its unconfigured `t3` command is missing
- **THEN** `GET /api/environments/setup-map` reports `opening: true` on this device's entry

#### Scenario: Refusal or missing configured T3_CLI_BIN
- **WHEN** a pairing attempt on this device has failed, or `T3_CLI_BIN` is configured to a missing file
- **THEN** `GET /api/environments/setup-map` omits `opening` on this device's entry

### Requirement: The List Says How A Missing Computer Comes In
Once T3 on this computer is open and has named the machines it links to, step 2 SHALL have one line under the list: "A computer is missing? Link it in T3: Settings, Environments, Linked environments. It shows up here by itself." The line SHALL NOT show while T3 is still asked for them, while it is closed, or while this computer never had one, because something else comes first then.

#### Scenario: One account and no link
- **WHEN** two computers are signed in to the same T3 Connect account, T3 here does not link to the other one, and the person opens step 2
- **THEN** the list has this computer alone, and the line under it says where to link the other one

#### Scenario: Linked while step 2 is open
- **WHEN** the person links the other computer in T3 while step 2 is open
- **THEN** it comes to the list without a press or a reload, and nothing connects it before the press

#### Scenario: T3 is closed
- **WHEN** T3 on this computer is closed as step 2 opens
- **THEN** its row says to open it, and the line does not show

### Requirement: T3 Connect Named Beside Tailscale
Where setup or Connections says how to reach a machine that has no address this app can use, or that a pairing link does not reach, it SHALL name T3 Connect beside Tailscale. T3 on this device puts the address of T3 Connect into its own link to a machine, so the text SHALL say to link the machine in T3 here for that. Without T3 on this device it SHALL name Tailscale alone. The answer to a link that only works on its own machine SHALL stay at two sentences, the reason and the link in T3, and `docs/t3.md` holds the way over Tailscale HTTPS.

#### Scenario: No address
- **WHEN** T3 here links to Attic and has no address for it that this app can use
- **THEN** its row says to turn on T3 Connect there and link it again in T3, or to turn on Tailscale on both and pair it with a link

#### Scenario: A link over Tailscale while that is off here
- **WHEN** the person pastes a link to a Tailscale address, Tailscale does not run on this device, and T3 is on it
- **THEN** the answer says to turn on Tailscale, or to link that machine in T3 here, which works over T3 Connect too

#### Scenario: The same without T3 here
- **WHEN** no T3 is on this device
- **THEN** the answer names Tailscale alone
