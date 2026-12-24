## ADDED Requirements

### Requirement: What An Answer Takes Out Counts Where It Goes
What an entry of an answer takes out of a workstream by its own ID SHALL NOT count for whose that workstream is, as long as the entry gets it. When it does not get it, that SHALL count where it stays. The rest of a workstream SHALL stay with the entry that names the workstream, or stand where it was when none does. Where nothing is open in the rest, it SHALL go along with what was taken out, but not when it is another owner's, and not when it is a repository of the person's own and only a project or a repository of a known owner was taken out.

#### Scenario: A client's project beside a repository of the person's own
- **WHEN** a workstream holds `danareyes/door-agents`, in which nothing is open, and the project "Door agents" of a client, and the plan puts the project into the client's "Security" and the workstream into the person's own "Launch security"
- **THEN** the project is in the client's workstream and the repository in the person's own, also at the next look
- **AND** it is the same when the plan names the repository by its ID and the workstream with the client's

#### Scenario: More of one client once the other one's part is out
- **WHEN** "Door locks" holds the `api` of one client and `boiler-shop/agents`, and the plan puts "Door locks" and "Security" of the first client into one entry and `boiler-shop/agents` into "Boiler Shop"
- **THEN** both entries stand as the plan wrote them

#### Scenario: An entry without a name
- **WHEN** the plan puts `boiler-shop/agents` into an entry of its own without a name, so that it makes no workstream
- **THEN** `boiler-shop/agents` stays in "Door locks", and "Security" stays apart from it
