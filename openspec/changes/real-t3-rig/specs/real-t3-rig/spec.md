## ADDED Requirements

### Requirement: Two Real Linked T3 Servers
The rig SHALL start two real T3 servers in containers, each with its own data folder, name and addresses, linked through T3's own commands, with a Dusk built from a named commit or folder next to the first. It SHALL mount nothing of the host's T3 but the program file, read-only, and SHALL never copy that file into the repository or an image.

#### Scenario: Start
- **WHEN** a person runs the start command with a T3 program on the host
- **THEN** both servers answer, the first lists the second as a linked machine, and Dusk answers on a free local port

#### Scenario: T3 updates itself
- **WHEN** the host's T3 updates itself and deletes the version a rig runs on
- **THEN** the rig's machines can still start and restart T3, from the rig's own copy on that host

#### Scenario: Two rigs at once
- **WHEN** two rigs with different names run on one host
- **THEN** neither changes the other's ports, addresses, data or containers

#### Scenario: No outside service
- **WHEN** the rig runs
- **THEN** no machine of it can reach the internet, the host's own T3 or a real account

### Requirement: Content From T3's Own Runs
The rig SHALL fill its machines through T3's interfaces with a scripted agent, so every thread, run, approval, question and failure is one T3 made.

#### Scenario: States
- **WHEN** the rig is filled
- **THEN** it holds threads a person started, threads an agent started, a subagent, settled, archived and snoozed threads, closing blocks for each state, a pending approval, a pending question and a failed run, in projects that are git repositories

#### Scenario: Thousands of threads
- **WHEN** a machine is filled with 5,000 threads
- **THEN** T3 lists them, opens them and goes on with them, and each is a copy of a thread T3 made on that machine

#### Scenario: Paid plans
- **WHEN** a plan is added to a machine with a share of its limits used
- **THEN** T3 itself reads that share and reports it, and a turn on a plan that is out of room fails as T3 reports a reached limit

### Requirement: Faults On Demand
The rig SHALL cut and restore one address of a machine, slow a machine's connection, take a machine offline and bring it back, and restart T3 or Dusk, each with one command.

#### Scenario: One address cut
- **WHEN** one address of a machine is cut
- **THEN** connections over it fail and the machine still answers on its other addresses

### Requirement: Easy On The Host
Rigs SHALL start one after another, and no more SHALL run on one host at once than its limit, which is three unless the person sets another. A rig that nobody uses SHALL go down by itself and keep its data.

#### Scenario: One rig too many
- **WHEN** a person starts a rig while as many run as the limit allows
- **THEN** the command names the rigs that run, and starts its own when one of them is down

#### Scenario: Forgotten
- **WHEN** no command uses a rig, and nothing is sent to it from the host, for 20 minutes
- **THEN** all its containers end, and the next start brings the same threads, pairing and setup back

#### Scenario: Used while it ends
- **WHEN** a request or a command comes after the first container of a forgotten rig has ended
- **THEN** the others end too, and a command says that the rig is down and how to start it again

### Requirement: Real T3 Test Suite
`pnpm test:real-t3` SHALL run Dusk's main flows against the rig on each T3 version it is given, and SHALL say in one line that it was skipped when no T3 program is given.

#### Scenario: No T3 program
- **WHEN** no T3 program is named
- **THEN** the command prints one line that says what to set, and exits without failure

### Requirement: Stand-In As Strict As T3
The stand-in T3 server in the tests SHALL refuse a method the session's permissions do not cover, and SHALL send its messages in the real server's order.

#### Scenario: Missing permission
- **WHEN** a test calls a method without the permission the real server asks for
- **THEN** the stand-in answers with the real server's refusal
