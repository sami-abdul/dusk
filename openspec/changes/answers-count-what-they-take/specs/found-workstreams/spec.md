## ADDED Requirements

### Requirement: What An Answer Takes Out Counts Where It Goes
What an entry of an answer takes out of a workstream by its own ID SHALL NOT count for the rest of that workstream, neither for whose it is nor for the group that it belongs to, as long as the entry gets it. When it does not get it, that SHALL count where it stays.

While something in the rest is open, all of the rest SHALL stay with the entry that names the workstream, or stand where it was when none does. Where nothing in it is open, each place of the rest SHALL go along for itself with a part that left, unless anything in that entry is known to be another owner's: with one of its own owner before all others, or with one whose threads work in it. A place SHALL NOT go along with an entry that holds things of another owner, even when a thread of the part that left works in it, and a repository of the person's own SHALL NOT go along with a client's project or repository only because both stood in one workstream. When no entry names the workstream, what is known to be nobody else's SHALL go along with a thread of the person's that leaves.

An entry that names the open work of one workstream and nothing else only calls it otherwise, and SHALL have all of it.

#### Scenario: A client's project beside a repository of the person's own
- **WHEN** a workstream holds `danareyes/door-agents`, in which nothing is open, and the project "Door agents" of a client, and the plan puts the project into the client's "Security" and the workstream into the person's own "Launch security"
- **THEN** the project is in the client's workstream and the repository in the person's own, also at the next look
- **AND** it is the same when the plan names the repository by its ID and the workstream with the client's

#### Scenario: The settings file names the project
- **WHEN** the settings file says that the project "Door agents" is the client's, and the plan takes it out like that
- **THEN** "Launch security" stays in the group where it was, with the repository

#### Scenario: A client's repository beside the person's own
- **WHEN** nothing is open in `fabrikam-labs/door-agents` and in `danareyes/door-agents`, and the plan takes the project of Fabrikam out of their workstream
- **THEN** `fabrikam-labs/door-agents` goes along with the project, and `danareyes/door-agents` does not

#### Scenario: Another name for a workstream
- **WHEN** an entry "Doors" names the one open project of "Door agents" and nothing else
- **THEN** there is one workstream "Doors" with the project and the repository

#### Scenario: A client's project joined with other work under the old name
- **WHEN** an entry "Door agents" names both "Security" and the open project of "Door agents", or names the project and a loose thread, without naming `danareyes/door-agents`
- **THEN** `danareyes/door-agents` stays apart in its own workstream

#### Scenario: A pull request into a client's repository when the plan takes them apart
- **WHEN** "Door locks" holds two quiet repositories of one client and `boiler-shop/agents` whose agent has an open pull request into one of them, and the plan puts `boiler-shop/agents` into "Boiler Shop" and leaves "Door locks" with the first client
- **THEN** both repositories of the first client stay in "Door locks", and none goes into "Boiler Shop"

#### Scenario: More of one client once the other one's part is out
- **WHEN** "Door locks" holds the `api` of one client and `boiler-shop/agents`, and the plan puts "Door locks" and "Security" of the first client into one entry and `boiler-shop/agents` into "Boiler Shop"
- **THEN** both entries stand as the plan wrote them

#### Scenario: An entry without a name
- **WHEN** the plan puts `boiler-shop/agents` into an entry of its own without a name, so that it makes no workstream
- **THEN** `boiler-shop/agents` stays in "Door locks", and "Security" stays apart from it
