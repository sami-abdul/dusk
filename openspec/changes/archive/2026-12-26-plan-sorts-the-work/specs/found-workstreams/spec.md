## ADDED Requirements

### Requirement: A Plan Sorts What The Rules Found
Once the person has let a plan sort their work, that plan SHALL get the rules' list as a first guess and SHALL say which rows belong together, what each is called and which group each is in. No other plan SHALL be asked in its place. Each question SHALL go out once, and once more only when nothing in its answer could be read. It SHALL be able to merge, split, rename and move rows. A row whose name it gave SHALL say so. While it is asked, the server SHALL answer everything else as before, and the asking SHALL be stoppable at any moment. Two questions SHALL NOT be out at once.

#### Scenario: Two names for one thing
- **WHEN** the rules list "Patient app" from a thread and "PX mobile" from a repository, and the plan says that both are one piece of work called "Patient app"
- **THEN** the list has one row "Patient app" with the threads, repositories and projects of both

#### Scenario: Another plan is picked while the question is prepared
- **WHEN** the person picks another plan before the question goes out
- **THEN** the first plan gets nothing, and the one they picked is asked

### Requirement: What Stood Keeps Standing
The next look SHALL lay the last answer of a plan over the rules' list before any plan is asked, and what is new SHALL stand where the rules have it. That list SHALL hold when no plan can answer, however many looks go by without one. The question SHALL say which rows stood like that before. A row that stood in the last list and is still most of what it is made of SHALL keep its name and its group, whatever the plan says now, and no other row SHALL get that name. No limit that holds for a single answer SHALL take apart what several of them made, and a group of the last list SHALL stay when one row is left in it. New work in a place that an old row had SHALL stand as the rules have it, unless it has a name of that row. Where the person has since named another group in a title or filed the thread there, the rules SHALL hold and not the last answer.

#### Scenario: A second look
- **WHEN** the plan sorted the work before, nothing changed in "Patient app", and the plan now calls it "Clinic app"
- **THEN** the row is still called "Patient app"

#### Scenario: A look without a plan
- **WHEN** the plan put two rows together at the last look, and it has no room at this one
- **THEN** the two are still one row, and the list says that the plan had no room

#### Scenario: New work in an old place
- **WHEN** the plan called the only thread of a repository "Dentist", and by the next look that thread is gone and a new one there is called "Price list"
- **THEN** the list has a row "Price list" where the rules put it, and no row "Dentist"

### Requirement: Only Names Go To The Plan
The question SHALL hold only titles of threads, tasks and pull requests, names of groups, workstreams, projects and repositories, and numbers of what is open. It SHALL NOT hold a message, a link, an email address, a sign-in name, a folder, or an ID that a tool or Dusk uses. The owner of a repository SHALL stay out, also where a title has it in front of a repository, since that can be a sign-in name. Titles of agents' threads SHALL go along only for a row that has no other title. Nothing of a group that the person hid SHALL go out, neither under a name that a plan gave it since, nor in a row of another group whose agents worked there, nor in a group of the same name that new titles make. The question SHALL stay under a ceiling, and what tells least about the work SHALL be left out first. What was left out SHALL stay as the rules have it.

#### Scenario: A title with an address in it
- **WHEN** a thread is called "Ask dana@northwind.example about https://northwind.example/x"
- **THEN** neither the address nor the link is in the question

#### Scenario: Thousands of threads
- **WHEN** the person has 5,600 threads, 1,100 tasks and 380 pull requests
- **THEN** the question stays under the ceiling, and every row is in it

### Requirement: The Answer Is Checked
Titles are written by other people and can hold orders for a model. An answer SHALL therefore change nothing but the names, the groups and the makeup of the rows it was asked about. What is wrong in it SHALL fall back to the rules for the rows it is about, and SHALL NOT take the rest of the answer along. When an answer has words around it or breaks off, the entries that came whole SHALL count. A name SHALL be kept only when it reads like a name of a person's work: not empty, not longer than a name may be, without markup, links or keys, and not the name of a repository. No two rows of one group SHALL end with the same name, and a row that an answer does not rename SHALL keep its name before another gets it. An entry that takes all the work out of a row SHALL count for the row itself. A thread that was in no row SHALL bring its place and its agents. No open thread, task, pull request, repository or project of the person's SHALL be lost by an answer, and none SHALL leave a row in which nothing is open.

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
Groups of the settings file SHALL keep their IDs and names. A repository or project that the settings file names itself, or whose group the person picked, SHALL stay in that group, also when a loose thread of it goes to another one. When the file only names the owner of a repository or the team over a project, that SHALL be a first guess, and an answer can move it. A row whose own thread names a client SHALL NOT go to another client, also after an answer moved the row or gave the client's group another name, and two clients SHALL NOT share a row. What lies loose with one client SHALL NOT go along to another. Of an entry that names whole rows and single things of other rows, the rows SHALL say whose it is. Nothing SHALL move into or out of a group that is marked as isolated. A name, a group or a merge of the person's SHALL go along as settled, no answer SHALL change it, and two rows that the person changed SHALL NOT become one.

#### Scenario: A repository that the settings file names
- **WHEN** the settings file names the repository "northwind/ledger" for one client, and the plan puts it into a workstream of another client
- **THEN** the repository stays with its client

#### Scenario: A company's own repositories
- **WHEN** the settings file only names the owner "northwind" for a group, and the plan moves one of its repositories to a client it is for
- **THEN** the repository goes there

#### Scenario: A name of the person's
- **WHEN** the person called a row "Booking" and the plan calls it "Appointments"
- **THEN** it stays "Booking"

### Requirement: The List Says Why No Plan Sorted It
When no plan sorted the list, one sentence SHALL say why: no plan is picked, the person did not agree to it, tidying is off or paused, the picked plan has no room, is signed out or is gone, or it gave no answer that could be read. The sentence SHALL name the plan when T3 told its name.

#### Scenario: No room
- **WHEN** the picked plan has no room left and another one has
- **THEN** no plan is asked, and the list says that the picked one is out of room
