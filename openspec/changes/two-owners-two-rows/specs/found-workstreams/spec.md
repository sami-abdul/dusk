## ADDED Requirements

### Requirement: The Owner Before The Name
Dusk SHALL know whose a repository, a tracker project and a thread is, as far as the lists of the machines and tools say it. A repository SHALL be its account's. A project SHALL be the account's whose repositories name its tasks, or else the one that the project, its team or its workspace is called after, or else the one that most of its team and its tracker is of. A thread SHALL be of what the person puts before its name or of the group in T3 that they filed it in, and of the account whose repository it works in. The person's own account SHALL say nothing, since anybody's work can lie in it. A project whose tracker nobody can be named for SHALL count as somebody else's than any repository, unless the person works for one account only. One task that a branch names by the way SHALL NOT decide whose a whole tracker is, and two teams of one tracker SHALL NOT be two owners as long as nobody is known there. A group in T3 that only says when, such as "Urgent", SHALL be no owner.

A name alone SHALL NOT bring the things of two owners into one workstream. What ties them SHALL: a branch or a pull request that names the task, one thread that works in both, a link in the tracker or in T3, or the person's own word. Where things of two owners have the name of a piece of work that nobody can be named for, it SHALL take neither of them. Which things a name brings together, and which of two workstreams of one name says its owner, SHALL NOT hang on what the machines and tools send first. A repository SHALL go to the workstream of the project that is called like its account, unless one of the same owner has the name of the repository or something ties it to another one. A single task of another owner's that a thread names SHALL bring that task, and SHALL NOT bring the rest of its project. Where two workstreams of one group have one name, or one of them stands in the group for the rest, one of them SHALL say whose it is.

#### Scenario: A project of one client and a repository of another
- **WHEN** the project "Agents" is in the tracker of one client, another client has the repository `boiler-shop/agents` and the project "Boiler Shop", and nothing names a task of the one in the other
- **THEN** "Agents" is a workstream with the tasks of its project and without that repository, and the repository is in "Boiler Shop"

#### Scenario: Two products have a "Security"
- **WHEN** the person's threads are called "Launch: Security" and "Fabrikam: Security HQ", and the tracker of Fabrikam has a project "Security"
- **THEN** they are two workstreams, the one of Fabrikam has the project, and the other one is called "Launch security"

#### Scenario: Two trackers have a "Website"
- **WHEN** a project in Linear and one in Plane are both called "Website" and no repository names tasks of both
- **THEN** they are two workstreams with two names

#### Scenario: A pull request ties them
- **WHEN** a pull request of `boiler-shop/agents` names a task of the project "Agents"
- **THEN** the repository and the project can be one workstream

#### Scenario: A task named by the way
- **WHEN** a thread of one client names one of the three open tasks of another client's project
- **THEN** its workstream has that task, and the project stays a workstream of its own

#### Scenario: One client only
- **WHEN** all repositories are in one account beside the person's own, and no branch names a task yet
- **THEN** the project "Patient app" and the repository `patient-app` are one workstream

### Requirement: A Task Stays In Its Project
A task of a tracker project that has a workstream of its own SHALL be in that workstream, whatever its title begins with and whichever other workstream the title names. The person put it into the project, and a title such as "Core: …" only says where in the software the work happens. It SHALL be in another workstream only when a thread there names the task, or when the person moved it. A project without a workstream of its own SHALL be shared out by the titles of its tasks, among the workstreams of its owner only.

#### Scenario: A title that begins with the name of another workstream
- **WHEN** the project "Front desk" is a workstream, and one of its tasks is called "Booking: a form for it" while "Booking" is a workstream too
- **THEN** the task is in "Front desk", and "Booking" does not have it

#### Scenario: A project for everything
- **WHEN** most tasks of the project "Platform" begin with the names of other workstreams, and nothing else is called "Platform"
- **THEN** each of them is in the workstream that it names, unless that is somebody else's
