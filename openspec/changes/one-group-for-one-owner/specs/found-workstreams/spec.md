## ADDED Requirements

### Requirement: One Group For One Owner
A workstream SHALL stand in the group of its owner when everything in it is surely of that one owner: its open threads of the person's, its repositories and its projects. The group SHALL be the one that is called like the owner, then the one that the person's own word for that account names, and else the one that more than half of the owner's workstreams are in. A word before titles SHALL count as the owner's name only when it stands before work in several of the owner's repositories or projects; before one place alone it SHALL come after the account, since it can be a product. A word that two accounts share, a kind of work, and a group in T3 that is not called like the owner SHALL be no name of the owner. What can be anybody's, such as a repository in the person's own account, SHALL say nothing against it, and a word before a single title in a client's repository SHALL NOT keep that work out of the client's group. A project that nobody can be named for SHALL keep the workstream where it is.

A workstream SHALL stay in a group that the person made or chose, that the settings file has, or that the tracker has over its projects and that is not called like the owner. When a tracker's group is called like the client, what nobody can be named for in it SHALL go along with the client's rows unless a border stops it. Taking a row out of a group SHALL NOT leave other rows behind in a group too small for the list. Two rows of one name moved from different groups of one owner SHALL stay two rows and say their own group in their name. Where the person works for one owner only, a group that a folder makes SHALL stay too, also while the person's login is unknown or the client has a second account, and a word before a single title SHALL not count as another owner. Nothing SHALL cross the border of a group that is kept apart. A group SHALL be called as the person writes it before their titles, when they do and it says no more than the account, and else as the account is called. What surely belongs to a hidden client by account or known owner, never by a title guess alone, SHALL go along into that client's hidden group.

While an owner has a group in the list, nothing of theirs SHALL stand in the group for the rest, also when the group that it was filed in is too small for the list, and also when no single row of the list is surely of that account alone. This SHALL count for workstreams, for threads that no workstream has (also in a shared folder whose only row is private), and for what a place has beside its workstreams.

With a stored answer of a plan, new work of a group whose earlier rows stand in another group SHALL go into that other group, never into the group for the rest and never against what the person filed since, and SHALL still count as new for the next question.

#### Scenario: A folder called after a product
- **WHEN** three workstreams lie in the folder "Doorman", all of them work on tasks of Fabrikam, and the person has another client
- **THEN** they stand under "Fabrikam", and there is no group "Doorman"

#### Scenario: A folder with rows of nobody left behind
- **WHEN** the folder "Doorman" holds three workstreams, only one of which is Fabrikam's and two are private
- **THEN** all three stay in "Doorman" so the two private rows do not fall into "Personal"

#### Scenario: Two moved rows with the same name
- **WHEN** Fabrikam has "Doorman - Website", "Doorman - Bells", "Till - Website" and "Till - Receipts" and both product groups are too small for the list
- **THEN** both websites stand in "Fabrikam" as two workstreams, "Doorman website" and "Till website"

#### Scenario: A product in one repository
- **WHEN** two titles in `fl-care/app` begin with "Doorman:" while three other repositories belong to `fl-care`
- **THEN** the other repositories stand under "Fl care" and not under "Doorman"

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
- **WHEN** the account is called `fl-care`, and the titles of the threads there begin with "Fabrikam:" across several repositories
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

#### Scenario: New work with a stored answer of a plan
- **WHEN** the last answer of a plan kept Fabrikam's earlier workstreams in "Clinics", and a new workstream of Fabrikam arrives
- **THEN** the new workstream stands in "Clinics" and still counts as new for the next question

### Requirement: Names Within A Group And Never Twice
A workstream's name SHALL NOT repeat the name of its group at the start, whatever separates the two, unless the person gave that name themself. This SHALL hold for the rules, for a plan's answer, and at every look for names stored from before, using the group's current name. A group that is only a general folder such as "Personal" or "Work" SHALL cut nothing off a name.

Names SHALL be unique within each group rather than over the whole list, so two groups SHALL be allowed to each have a workstream of the same name. In the group for the rest, or in a group that only says when, a name SHALL still differ from those of other groups where something tells it apart. A numbered name such as "Website 2" SHALL stay as it is beside "Website" in the same group.

#### Scenario: A multi-part group name in front of a title
- **WHEN** the group is called "Acme: Launch" and a thread in it is called "Launch: Security" or "Acme: Launch website"
- **THEN** the workstreams are called "Security" and "Website"

#### Scenario: A stored long name at the next look
- **WHEN** an earlier version stored "Acme: Launch security" inside "Acme: Launch" and the person did not give that name themself
- **THEN** the next look shows it as "Security", while a name that the person gave stays as they wrote it

#### Scenario: Two groups with a Website
- **WHEN** "Acme: Launch" and "Fabrikam" each have a workstream for their website, and a third website stands in the group for the rest
- **THEN** the first two are both called "Website" inside their own groups, and the third says whose it is

#### Scenario: A numbered workstream in the same group
- **WHEN** a second "Website" arrives in a group that already has a "Website"
- **THEN** it is called "Website 2" and stays "Website 2" on later looks

### Requirement: What Can Be Anybody's
Where two owners have something of one name, a thread, a folder or a repository of the person's own account that nothing says the owner of SHALL be in nothing of either, whichever comes first. The same SHALL count for a name that goes on after that one, and for the name that several projects of an owner begin with. A folder or a repository of the person's own SHALL NOT tie two owners together.

#### Scenario: A thread in a folder
- **WHEN** a thread in a folder is called "Patient booking", one client has a project of that name and another one has the repository `contoso/patient-booking`
- **THEN** the thread is a workstream of its own, without the project and without the repository

#### Scenario: Two clients in the person's own repository
- **WHEN** threads "Northwind: Offer" and "Contoso: Offer" both lie in the person's own repository
- **THEN** they are not tied and stay two workstreams
