## ADDED Requirements

### Requirement: A Task Says What It Is Part Of And When
Each task of Linear and Plane SHALL carry the key of the task it is a step of, its milestone in Linear or its module in Plane, and when it was made, begun and done, as far as the tracker says so. This SHALL hold with a key and with a browser sign-in. A cancelled task SHALL carry no day on which it was done. A task SHALL never be left out because one of these is missing or odd.

#### Scenario: A step of a larger task
- **WHEN** Linear or Plane says that a task is a step of another one
- **THEN** the task carries the key of that other one

#### Scenario: A done task and a cancelled one
- **WHEN** one task of a project is done and another one was cancelled
- **THEN** the first carries the moment it was done, and the second carries none

#### Scenario: A sign-in whose tools do not know these fields
- **WHEN** Linear refuses to say the new fields to a browser sign-in
- **THEN** every task shows as before, without them, and the Inbox is read as before

#### Scenario: A parent that nobody knows
- **WHEN** Plane names a parent only by an ID that no task in the project has
- **THEN** the task shows without a parent

### Requirement: All Tasks Of A Project Or None
For each project of a workstream the server SHALL know either every task of it, with those that are done, cancelled or archived, however old they are, or that it does not know them. It SHALL never give out a part as if it were the whole. A project SHALL count as not known until the first whole read of it, when it has more than 5,000 tasks, and when one of its tasks came without its ID, its key, its title or its state. When a later read fails, what was known SHALL stay. A project that cannot be read whole SHALL cost no other project its count. An archived task SHALL show nowhere as open work. A task that was deleted SHALL be gone from the count within six hours, and at the next read wherever the tracker says so.

#### Scenario: Tasks that Linear archived
- **WHEN** a project in Linear has tasks that were done a year ago and that Linear archived since
- **THEN** they are among its tasks, as done, and they are in no list of open work

#### Scenario: A browser sign-in
- **WHEN** Linear or Plane is connected with a browser sign-in
- **THEN** the done tasks of a project are known as with a key

#### Scenario: The list breaks off
- **WHEN** the second page of a project's tasks does not come
- **THEN** that project is not known yet, the other projects are, and it is asked for again later

#### Scenario: A very long project
- **WHEN** a project has more than 5,000 tasks
- **THEN** it counts as not known, and it is not asked for again at every read

#### Scenario: One odd task
- **WHEN** a task of a project comes without its state
- **THEN** that project counts as not known until the task comes whole

#### Scenario: A task moves to another project
- **WHEN** a task goes from one project of a workstream to another one
- **THEN** it leaves the first and is in the second at the next read

#### Scenario: Another account
- **WHEN** the person disconnects the tracker or connects another account
- **THEN** nothing that was read with the account before is known any more, and nothing more is asked with it

### Requirement: Read Once And Then Only What Moved
The server SHALL read the whole of a project once, and after that only the tasks that moved since. It SHALL do so only for projects that are in a workstream, one after the other, after the read that the page itself waits for, and only while a page is open. A tracker that asks to be left alone SHALL be left alone for that long.

#### Scenario: The next read
- **WHEN** a project was read whole and one of its tasks is done since
- **THEN** the server asks once for what moved, and not for the project again

#### Scenario: A project outside every workstream
- **WHEN** a tracker has a project that is in no workstream
- **THEN** its done and archived tasks are not asked for

#### Scenario: Nobody looks
- **WHEN** no page is open
- **THEN** nothing of this is asked for

#### Scenario: The tracker asks for a pause
- **WHEN** a tracker answers that it is asked too often, and says for how long
- **THEN** nothing of this is asked for until then, and what was known stays
