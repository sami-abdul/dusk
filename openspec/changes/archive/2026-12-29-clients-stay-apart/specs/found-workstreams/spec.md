## ADDED Requirements

### Requirement: A Plan Joins Nothing Of Two Owners
An answer SHALL NOT make one workstream of things that Dusk knows to be two owners', unless a thread, a branch or a pull request works for both, or the person put them together. Of an entry that does so, what there is most of SHALL be one workstream, with all that is not known to be another owner's, and the rest SHALL stay where it was. Two things of two owners SHALL be one only when the thread, the branch or the pull request works for at least half of each, so that it brings no other work of the same owner, also when a later answer adds that. A folder or a repository of the person's own SHALL tie nothing, since anybody's work can lie there. What came together over a tie SHALL stay together when the pull request is merged or the thread is closed. What comes to a part of it later SHALL be a workstream of its own when it is not the other owner's too, also when the rules have it together with that part. That workstream SHALL have the name and the group of the entry only when it is at least two thirds of it. One that the person changed SHALL be the part that counts, and nothing SHALL go to it that would not go with it if they took their change back.

What an earlier answer joined like that SHALL come apart at the next look, before any plan is asked. Where that answer is from before Dusk looked at owners, each workstream that such an entry left SHALL count as new until a plan has got it, so that one places it once more. After that it SHALL NOT cause another question.

#### Scenario: One name at two clients
- **WHEN** the tracker of one client has a project "Agents", another client has the repository `boiler-shop/agents`, and the plan makes one entry of both
- **THEN** the project is a workstream without the repository, and the repository is in the workstream where it was

#### Scenario: A pull request for both
- **WHEN** an agent's thread in `boiler-shop/agents` has a pull request in the other client's `api`, and the plan makes one entry of both
- **THEN** they are one workstream, and so they are at every later look, also once the pull request is merged

#### Scenario: Other work of the same two clients
- **WHEN** the plan puts `boiler-shop/website` into that workstream at a later answer, which nothing works for together with the other client's `api`
- **THEN** the website stays where it was, and the workstream is as it was

#### Scenario: New work of one of the two
- **WHEN** the Boiler Shop gets a website later, and the rules have it together with `boiler-shop/agents`
- **THEN** the workstream of both clients keeps `boiler-shop/agents`, and the website is a workstream of the Boiler Shop

#### Scenario: One pull request and all that a client has
- **WHEN** the plan makes one entry of the other client's `api` and of all that the Boiler Shop has, and one pull request works for the `api` and for one of its six repositories
- **THEN** the two stay apart

#### Scenario: An answer from before
- **WHEN** the list that the last plan made has such an entry from before Dusk looked at owners
- **THEN** it comes apart at the first look with the update, a plan is asked once by itself, and not again for that after it answered

#### Scenario: The person put them together
- **WHEN** the person puts the project "Agents" into "Boiler Shop", and the plan adds another project of the first client to it
- **THEN** the two stay together, and the other project stays where it was

## MODIFIED Requirements

### Requirement: Only Names Go To The Plan
The question SHALL hold only titles of threads, tasks and pull requests, names of groups, workstreams, projects and repositories, whose each project and repository is, and numbers of what is open. Each repository SHALL have its account before its name, and each project its tracker behind it, with the account that works on its tasks. When nobody knows that account, the team or the initiative that the project is in SHALL stand there, in words that do not call it the owner. The question SHALL say that the same name at two owners means two things, also inside an entry of the first guess, SHALL name what of another owner a thread, a branch or a pull request works for together with an entry, and SHALL mark the entries that came together like that before. It SHALL NOT hold a message, a link, an email address, a sign-in name, a folder, or an ID that a tool or Dusk uses. The person's own account SHALL stay out, since that is a sign-in name, and at each host where nobody knows which account that is, every account SHALL be a number. In a title the owner before a repository SHALL stay out as well. Titles of agents' threads SHALL go along only for a row that has no other title. Nothing of a group that the person hid SHALL go out, neither under a name that a plan gave it since, nor in a row of another group whose agents worked there, nor in a group of the same name that new titles make, nor as the owner of something else, also when its account is called otherwise. The question SHALL stay under a ceiling, and what tells least about the work SHALL be left out first. What was left out SHALL stay as the rules have it.

#### Scenario: Whose it is
- **WHEN** the repository `boiler-shop/agents`, the person's own `danareyes/rocket` and a Plane project "Agents" that `fabrikam-labs/platform` works on are in the list
- **THEN** the question calls them "boiler-shop/agents", "rocket" and "Agents (Plane, fabrikam-labs)"

#### Scenario: A title with an address in it
- **WHEN** a thread is called "Ask dana@northwind.example about https://northwind.example/x"
- **THEN** neither the address nor the link is in the question

#### Scenario: Thousands of threads
- **WHEN** the person has 5,600 threads, 1,100 tasks and 380 pull requests
- **THEN** the question stays under the ceiling, and every row is in it
