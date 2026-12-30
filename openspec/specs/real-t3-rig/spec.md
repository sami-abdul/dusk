# real-t3-rig Specification

## Purpose
How Dusk is tried with real T3 servers that are linked to each other, and what the stand-in of the tests has to match.

## Requirements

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

#### Scenario: Alerts
- **WHEN** Dusk sends an alert to the browser the rig stands for
- **THEN** the rig keeps it, and shows its title and words as that browser would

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

### Requirement: Checked Against Real T3 Servers
Dusk SHALL be checked against two real, linked T3 servers, once with the newest T3 next to it and the released one on the linked machine, and once the other way round. The check SHALL say for each point whether it holds: Dusk finds and pairs T3 by itself, the linked machine connects over each route and when the first or the used one is cut, threads and cards of both machines stay over time and through restarts of Dusk and both T3 servers in every order, an answer arrives, a failed run alerts once, a snoozed card stays away, a machine that comes back brings its cards, and no old ask alerts after an update.

#### Scenario: On demand
- **WHEN** a person asks for a commit
- **THEN** GitHub's machines answer in under ten minutes with one line for each point, and the commit gets a status that no merge waits for
- **AND** the newest commit of a branch is checked as that branch does it, and any other commit as `main` does, unless the person names a branch

#### Scenario: Every night
- **WHEN** it is night and the newest commit of `main` has no answer yet
- **THEN** it is checked without anybody asking, and threads and cards are watched for ten minutes

#### Scenario: Something is gone for a moment
- **WHEN** a thread or a card that Dusk showed is missing or doubled in one look, and neither T3 nor a person changed it
- **THEN** the point fails and names the thread, its machine, when it was and for how long

#### Scenario: The same answer twice
- **WHEN** the request of an answer is sent again, right away and after the agent is done
- **THEN** T3 holds the answer once, in the right thread, and in no other thread of either machine

#### Scenario: One known fault
- **WHEN** one kind of card is missing from the start
- **THEN** one point fails for it, and the others still say whether they hold

#### Scenario: T3's program
- **WHEN** the check runs at GitHub
- **THEN** T3's program comes from its maker's own release, and is in no artifact, cache or image

### Requirement: The Same Check On A Person's Computer
`node scripts/t3-check/check.mjs` SHALL run the check on the computer it is called on, with the T3 versions it finds there.

#### Scenario: No T3 program
- **WHEN** the computer has no T3 program
- **THEN** the command prints one line that says how to get one, and exits without failure

### Requirement: One List Of What Dusk Relies On In T3
The repository SHALL hold one list of checks for what Dusk relies on in T3's own interface: who may do what, what is refused and in which words, which values there are, and what comes in which order. The check SHALL ask both T3 servers for all of it, without Dusk, and the list and the rig SHALL come from the same commit.

#### Scenario: T3 changed
- **WHEN** a version of T3 answers one of them differently
- **THEN** the point of that machine fails, and names each check that failed and what T3 said instead

#### Scenario: A commit with another list
- **WHEN** a commit is checked as another branch does it
- **THEN** T3 is asked for the list of that branch, which asks only for what its rig can do

### Requirement: Stand-In As Strict As T3
The stand-in T3 server in the tests SHALL pass the list of checks that real T3 servers are asked: it refuses what they refuse, in their words, and sends its messages in their order. It SHALL refuse to send what T3 never sends.

#### Scenario: Missing permission
- **WHEN** a test calls a method without the permission the real server asks for
- **THEN** the stand-in answers with the real server's refusal

#### Scenario: A test of something T3 never does
- **WHEN** a test lets the stand-in send a value, a state or an order of messages that T3 does not have
- **THEN** that test fails there, and says what is wrong with it

### Requirement: Answering makes the thread the person's
The check SHALL answer a question in Dusk on each machine in a thread an agent opened, then watch the thread and its next card.

#### Scenario: Two ways the agent can ask again
- **WHEN** the agent asks at the end of that turn or in a later turn an agent starts
- **THEN** the check requires a card with that request and one thread for it in each case
