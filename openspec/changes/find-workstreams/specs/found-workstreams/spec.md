## ADDED Requirements

### Requirement: One List Of Workstreams
`GET /api/workstreams` SHALL answer with the groups, the workstreams in them, and how far the finding is. A workstream SHALL be one thing the person works on, and a group the area it belongs to. No workstream SHALL stand for a machine or for threads without a project. The answer SHALL count a workstream's threads and open asks and SHALL NOT list its threads. It SHALL carry hidden groups and workstreams too, marked as hidden. Before Dusk first looked, the list SHALL be empty and SHALL say that nothing was looked for yet. A machine whose threads have not arrived SHALL be named as missing. The answer SHALL say which of GitHub, Linear and Plane are connected, which could not be read, which wait for a new sign-in, and how many tasks came incomplete.

#### Scenario: Before the first look
- **WHEN** Dusk has not looked for workstreams yet
- **THEN** the answer holds the groups of the settings file, no workstream, and the state "never"

#### Scenario: A linked machine is offline
- **WHEN** the machine "Studio" is linked and has not sent its threads
- **THEN** the answer names "Studio" among the machines that are missing

#### Scenario: GitHub waits for a new sign-in
- **WHEN** GitHub no longer takes the sign-in of the connected account
- **THEN** the answer and the tracker board both say so, and what the account brought before stays

### Requirement: Shared Repositories And Projects
A repository SHALL be able to belong to several workstreams, and so SHALL a tracker project, of which each then holds a part with the rule that picks its tasks: the start of the title, a name in the title, or tasks chosen one by one. A repository alone SHALL NOT decide where a pull request belongs when several workstreams share it. A pull request or a task that belongs to a group and to no single workstream for sure SHALL stand under the group.

#### Scenario: A pull request without an issue
- **WHEN** two workstreams share a repository and one of its pull requests names no issue and was opened by no known thread
- **THEN** the group counts it, and neither workstream does

### Requirement: Calls That Change The List
The person SHALL be able to rename, pin, hide and move a workstream to another group, to merge one into another, to move a repository or tracker project to another workstream or to one of its own, and to add, rename and hide groups. Each call SHALL answer with the whole list as it is afterwards, and the live stream SHALL say that the list changed. A call for something that is no longer in the list SHALL answer with status 404 and say so. A name SHALL NOT be empty, longer than 60 characters, or hold characters that nobody can see. Hiding a group SHALL hide it in Settings and on every other screen too, and the other way round.

#### Scenario: Another window merged it away
- **WHEN** the person renames a workstream that another window merged into another one
- **THEN** the call answers that the workstream is no longer in the list, and nothing changes

#### Scenario: An empty name
- **WHEN** the person saves a name of spaces only
- **THEN** the call is refused with a reason in words, and the old name stays

### Requirement: Found Without A Model
Dusk SHALL sort the threads of every connected T3, their projects and repositories, and the projects of Linear and Plane into workstreams and groups by rules alone, so that a list exists without any plan. The person's own open threads SHALL say first what a piece of work is called and where it belongs. A thread of an agent SHALL belong to the workstream of the thread, the task or the repository it works for. A thread that the clock starts again and again SHALL be no workstream, and neither SHALL a row that has nothing open in it. A tracker project with open tasks SHALL be a workstream of its own unless a thread of the person's has it. What nothing places for sure SHALL stand under its group, and no open thread of the person's SHALL be lost.

#### Scenario: One folder with unrelated threads
- **WHEN** one T3 project without a repository holds the threads "Lisbon trip" and "Taxes 2026"
- **THEN** they are two workstreams, and the folder's name is none

#### Scenario: One piece of work on two machines
- **WHEN** "Patient app" is worked on in two repositories on two machines and in one tracker project
- **THEN** the list has one workstream "Patient app" that lives in all three

#### Scenario: Several share a project
- **WHEN** the tasks of one project begin with "Billing:" and "Staff portal:" and a thread of the person's has each name
- **THEN** each workstream has the tasks of its name, and the others stand under the group

### Requirement: Groups Keep Their Borders
A group of the settings file SHALL keep its ID, and what the settings file or the person says of a repository or project SHALL decide its group. A word in a repository's name that fits a pattern for titles SHALL only be a hint. Nothing in a repository or project of a group marked as isolated SHALL stand in a workstream of another group, and the other way round, except a thread that the person started or writes in, whose title says itself where it belongs.

#### Scenario: A client's repository has another client's word in its name
- **WHEN** the settings file gives the repositories of an owner to one group, and the name of one of them fits a title pattern of another group
- **THEN** that repository and all work in it stay with the first group

### Requirement: Names A Person Would Say
A workstream SHALL be called what the person would call it: by their own thread's title first, then by its tracker project, and by its repository only when nothing else names it, spelled out. A name SHALL NOT hold a mark such as "HQ", the name of its group in front, a number of a thread, or an emoji. A date alone, and the name of a group, SHALL NOT be the name of a workstream. The other names it has SHALL be kept beside it.

#### Scenario: Only a repository names the work
- **WHEN** the person works in the repository `acme/patient-app` and all titles there are tasks
- **THEN** the workstream is called "Patient app"

