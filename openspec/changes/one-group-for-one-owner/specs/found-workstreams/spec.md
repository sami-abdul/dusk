## ADDED Requirements

### Requirement: One Group For One Owner
A workstream SHALL stand in the group of its owner when everything in it is surely of that one owner: its open threads of the person's, its repositories and its projects. The group SHALL be the one that is called like the owner, then the one that the person's own word for that account names, and else the one that more than half of the owner's workstreams are in. A word that two accounts share, a kind of work, and a group in T3 that is not called like the owner SHALL be no name of the owner. What can be anybody's, such as a repository in the person's own account, SHALL say nothing against it. A project that nobody can be named for SHALL keep the workstream where it is.

A workstream SHALL stay in a group that the person made or chose, that the settings file has, or that the tracker has over its projects and that is not called like the owner. Where the person works for one owner only, a group that a folder makes SHALL stay too, and a word before a single title SHALL not count as another owner. Nothing SHALL cross the border of a group that is kept apart. A group SHALL be called as the person writes it before their titles, when they do and it says no more than the account, and else as the account is called.

While an owner has a group in the list, nothing of theirs SHALL stand in the group for the rest, also when the group that it was filed in is too small for the list. This SHALL count for workstreams, for threads that no workstream has, and for what a place has beside its workstreams.

#### Scenario: A folder called after a product
- **WHEN** three workstreams lie in the folder "Doorman", all of them work on tasks of Fabrikam, and the person has another client
- **THEN** they stand under "Fabrikam", and there is no group "Doorman"

#### Scenario: A project without a group
- **WHEN** nothing says a group for the project "Agents", and nearly all branches that name tasks of its tracker are Fabrikam's
- **THEN** "Agents" stands under "Fabrikam" and not under "Personal"

#### Scenario: A project that is only called like the client
- **WHEN** the project "Fab Command Centre" stands under the initiative "Fab OS", and the person's titles begin with "Fab:"
- **THEN** it is the workstream "Command Centre" under "Fab"

#### Scenario: A group that is too small for the list
- **WHEN** the tracker has the initiative "Outside" over only two projects, and both are surely Fabrikam's
- **THEN** they stand under "Fabrikam" and not under "Personal"

#### Scenario: An account with another name
- **WHEN** the account is called `fl-care`, and the titles of the threads there begin with "Fabrikam:"
- **THEN** all that `fl-care` has stands under "Fabrikam"

#### Scenario: Before GitHub says who the person is
- **WHEN** nobody knows the person's own account yet, and three of their threads are filed in the group "Hobby" in T3
- **THEN** nothing else moves to "Hobby"

#### Scenario: The person's own group
- **WHEN** the person filed the threads of these workstreams in a group "Autumn" in T3
- **THEN** they stand under "Autumn"

#### Scenario: A product that most titles begin with
- **WHEN** six titles begin with "Doorman:" and two with "Fabrikam:", all of them work for Fabrikam, and nobody filed the repository `fabrikam-labs/site`
- **THEN** the repository's workstream stands under "Fabrikam", and those of the six titles under "Doorman"

#### Scenario: The name of a group
- **WHEN** the account is called `fabrikam-labs`, and the person's titles begin with "Fabrikam:"
- **THEN** the group is called "Fabrikam"

### Requirement: What Can Be Anybody's
Where two owners have something of one name, a thread, a folder or a repository of the person's own account that nothing says the owner of SHALL be in nothing of either, whichever comes first. The same SHALL count for a name that goes on after that one, and for the name that several projects of an owner begin with.

#### Scenario: A thread in a folder
- **WHEN** a thread in a folder is called "Patient booking", one client has a project of that name and another one has the repository `contoso/patient-booking`
- **THEN** the thread is a workstream of its own, without the project and without the repository
