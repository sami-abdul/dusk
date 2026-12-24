## ADDED Requirements

### Requirement: A Plan Sorts What The Rules Found
Once the person has let a plan sort their work, that plan SHALL get the rules' list as a first guess and SHALL say which rows belong together, what each is called and which group each is in. It SHALL be asked once for each look, and once more only when its answer could not be read. It SHALL be able to merge, split, rename and move rows. A row whose name it gave SHALL say so. While it is asked, the server SHALL answer everything else as before, and the asking SHALL be stoppable at any moment.

#### Scenario: Two names for one thing
- **WHEN** the rules list "Patient app" from a thread and "PX mobile" from a repository, and the plan says that both are one piece of work called "Patient app"
- **THEN** the list has one row "Patient app" with the threads, repositories and projects of both

#### Scenario: A second look
- **WHEN** the plan sorted the work before and nothing changed in "Patient app"
- **THEN** its name goes along in the question, and the row keeps it

### Requirement: Only Names Go To The Plan
The question SHALL hold only titles of threads, tasks and pull requests, names of groups, projects and repositories, and numbers of what is open. It SHALL NOT hold a message, a link, an email address, a sign-in name, a folder, or an ID that a tool or Dusk uses. Nothing of a group that the person hid SHALL go out. The question SHALL stay under a ceiling, and what tells least about the work SHALL be left out first. What was left out SHALL stay as the rules have it.

#### Scenario: A title with an address in it
- **WHEN** a thread is called "Ask dana@northwind.example about https://northwind.example/x"
- **THEN** neither the address nor the link is in the question

#### Scenario: Thousands of threads
- **WHEN** the person has 5,600 threads, 1,100 tasks and 380 pull requests
- **THEN** the question stays under the ceiling, and holds the titles of all the person's own open threads

### Requirement: The Answer Is Checked
Titles are written by other people and can hold orders for a model. An answer SHALL therefore change nothing but the names, the groups and the makeup of the rows it was asked about. What is wrong in it SHALL fall back to the rules for the rows it is about, and SHALL NOT take the rest of the answer along. A name SHALL be kept only when it reads like a name of a person's work: not empty, not longer than a name may be, without markup, links or keys, and not the name of a repository. No two rows SHALL end with the same name.

#### Scenario: One bad name
- **WHEN** the plan calls one of twenty rows "northwind/patient-app" and names the others well
- **THEN** that row has the name the rules gave it, and the others have the plan's

#### Scenario: Work left out
- **WHEN** the answer does not mention three rows
- **THEN** these three stand as the rules have them

#### Scenario: Everything in one row
- **WHEN** the answer puts all of a long list into one workstream
- **THEN** the rules' rows stand

### Requirement: Borders And The Person's Changes Hold
Groups of the settings file SHALL keep their IDs and names. A repository or project whose group the settings file or the person gives SHALL stay in it. Nothing SHALL move into or out of a group that is marked as isolated. A name, a group or a merge of the person's SHALL go along as settled, and no answer SHALL change it.

#### Scenario: Two clients
- **WHEN** the plan puts a repository that the settings file gives to one client into a workstream of another client
- **THEN** the repository stays with its client

#### Scenario: A name of the person's
- **WHEN** the person called a row "Booking" and the plan calls it "Appointments"
- **THEN** it stays "Booking"

### Requirement: The List Says Why No Plan Sorted It
When no plan sorted the list, the rules' list SHALL stand and one sentence SHALL say why: no plan is picked, the person did not agree to it, tidying is off, no plan has room, the plan gave no answer, or its answer could not be read. It SHALL name what the person can do about it, when they can.

#### Scenario: No room
- **WHEN** the picked plan and every other one have no room left
- **THEN** the list is the rules' and says that none of the plans has room now
