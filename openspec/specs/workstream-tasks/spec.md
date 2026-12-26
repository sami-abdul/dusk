# workstream-tasks Specification

## Purpose
What Dusk knows of the tasks in a project of Linear or Plane, and how it gets that without asking for all of it again and again.

## Requirements

### Requirement: A Task Says What It Is Part Of And When
Each task of Linear and Plane SHALL carry the ID of the task it is a step of, its milestone in Linear or its module in Plane, and when it was made, begun and done, as far as the tracker says so. This SHALL hold with a key and with a browser sign-in, and the ID of a task SHALL be the same with both. A cancelled task SHALL carry no day on which it was done, and one that Linear marks as a duplicate SHALL count as cancelled. A task SHALL never be left out because one of these is missing or odd. With a browser sign-in, Plane does not say the module of a task that changed. So the module of a new task SHALL be known some ten minutes after the task came, and a move from one module to another within six hours.

#### Scenario: A step of a larger task
- **WHEN** Linear or Plane says that a task is a step of another one
- **THEN** the task carries the ID of that other one, which no other account can have too

#### Scenario: A done task and a cancelled one
- **WHEN** one task of a project is done and another one was cancelled
- **THEN** the first carries the moment it was done, and the second carries none

#### Scenario: A sign-in whose tools do not know these fields
- **WHEN** Linear refuses to say the new fields to a browser sign-in
- **THEN** every task shows as before, without them, and the Inbox is read as before

#### Scenario: The modules of Plane
- **WHEN** Plane is connected and some tasks of a project are in a module, archived ones among them
- **THEN** each of them carries that module, with a key and with a browser sign-in

#### Scenario: A new task in a module of Plane
- **WHEN** Plane is connected with a browser sign-in and somebody makes a task in a module
- **THEN** the task counts at the next read, and carries its module some ten minutes later

#### Scenario: The modules do not come
- **WHEN** a project of Plane is read whole again and its modules do not come this time
- **THEN** every task counts, and each keeps the module that was known of it

### Requirement: All Tasks Of A Project Or None
For each project of a workstream the server SHALL know either every task of it, with those that are done, cancelled or archived, however old they are, or that it does not know them. It SHALL never give out a part as if it were the whole. A project SHALL count as not known until the first whole read of it, when it has more than 5,000 tasks, when one of its tasks came without its ID, its key, its title or its state, and when the tracker cannot say whether archived tasks are missing. When a later read fails, what was known SHALL stay. A project that cannot be read whole SHALL cost no other project its count. An archived task SHALL show nowhere as open work, and one that was archived before anybody finished it, or that has no state any more, SHALL not be among the tasks at all. A task that was deleted SHALL be gone from the count within six hours, and at the next read wherever the tracker says so.

#### Scenario: Tasks that Linear archived
- **WHEN** a project in Linear has tasks that were done a year ago and that Linear archived since
- **THEN** they are among its tasks, as done, and they are in no list of open work

#### Scenario: A browser sign-in
- **WHEN** Linear or Plane is connected with a browser sign-in
- **THEN** the done tasks of a project are known as with a key

#### Scenario: A sign-in to Linear with its older tools
- **WHEN** a browser sign-in reaches only the older tools of Linear, which do not say whether archived tasks are missing
- **THEN** its projects count as not known, and its open tasks show as before

#### Scenario: A Plane without a list of archived tasks
- **WHEN** a Plane server has no such list and a project in it archives nothing by itself
- **THEN** the tasks of that project are known, and those of a project that does archive are not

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

#### Scenario: The same account again
- **WHEN** an account was gone for a moment and is there again
- **THEN** its projects are read again, without a restart of the server

### Requirement: Read Once And Then Only What Moved
The server SHALL read the whole of a project once, and after that only the tasks that moved since. It SHALL do so only for projects that are in a workstream, one after the other, after the read that the page itself waits for, and only while a page is open. A tracker that asks to be left alone SHALL be left alone for that long. Where Plane is read with a key, these requests and those of the board SHALL go in one line, with the same pause between any two of them.

#### Scenario: The next read
- **WHEN** a project was read whole and one of its tasks is done since
- **THEN** the server asks once for what moved, and not for the project again

#### Scenario: Several projects do not come
- **WHEN** three projects in a row do not come from a tracker
- **THEN** the server leaves it alone for a minute before it asks for the next one

#### Scenario: A project outside every workstream
- **WHEN** a tracker has a project that is in no workstream
- **THEN** its done and archived tasks are not asked for

#### Scenario: Nobody looks
- **WHEN** no page is open
- **THEN** nothing of this is asked for

#### Scenario: The tracker asks for a pause
- **WHEN** a tracker answers that it is asked too often, or that one of its limits is used up, and says for how long
- **THEN** nothing of this is asked for until then, and what was known stays

#### Scenario: The board is read meanwhile
- **WHEN** Plane is connected with a key, and the board is read while the archived tasks of a project are asked for
- **THEN** one request at a time is on its way, so both together stay within what Plane allows a key
