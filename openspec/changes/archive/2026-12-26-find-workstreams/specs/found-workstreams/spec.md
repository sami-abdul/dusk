## ADDED Requirements

### Requirement: One List Of Workstreams
`GET /api/workstreams` SHALL answer with the groups, the workstreams in them, and how far the finding is. A workstream SHALL be one thing the person works on, and a group the area it belongs to. No workstream SHALL stand for a machine or for threads without a project. The answer SHALL count a workstream's threads and open asks and SHALL NOT list its threads. It SHALL carry hidden groups too, marked as hidden, and beside the list the workstreams that the person dismissed. Before a machine or a tool is connected, the list SHALL be empty and SHALL say that nothing was looked for yet, and while the first of them still answer, it SHALL say that Dusk reads. A machine whose threads have not arrived since the start SHALL be named as missing. The answer SHALL say which of GitHub, Linear and Plane are connected, which could not be read, which wait for a new sign-in, and how many tasks came incomplete.

#### Scenario: Before the first look
- **WHEN** no machine and no tool is connected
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
The person SHALL be able to rename, pin and dismiss a workstream, to move it to another group, to merge one into another, to move a repository or tracker project to another workstream or to one of its own, and to add, rename and hide groups. Each call SHALL answer with the whole list as it is afterwards, and the live stream SHALL say that the list changed. A call for something that is no longer in the list SHALL answer with status 404 and say so, except that dismissing one that is gone SHALL answer with the list. A name SHALL NOT be empty, longer than 60 characters, or hold characters that nobody can see. No two workstreams of a group SHALL get the same name from the person, and no two groups. Capital letters SHALL make no difference there, and a number SHALL make one. When the person gave the name of a found group that left the list to another one, work that is found there again SHALL stand in that other one. What their titles put under the name that they gave a group SHALL stand in that group, beside what is found there under its old name. Hiding a group SHALL hide it in Settings and on every other screen too, and the other way round, and nothing SHALL move into a hidden one. A change that cannot be stored SHALL be answered with an error and SHALL NOT show.

#### Scenario: Another window merged it away
- **WHEN** the person renames a workstream that another window merged into another one
- **THEN** the call answers that the workstream is no longer in the list, and nothing changes

#### Scenario: An empty name
- **WHEN** the person saves a name of spaces only
- **THEN** the call is refused with a reason in words, and the old name stays

#### Scenario: The disk is full
- **WHEN** the person renames a workstream and Dusk cannot store it
- **THEN** the call answers with an error, and the list has the old name now and later

### Requirement: What The Person Changed Holds
What the person changed SHALL hold at every later look, after a restart, while a machine or a tool is away, and when a plan sorts the work. A workstream that they changed SHALL stay one of its own as long as something in it is open, also when a look makes one row of it and another. One that they pinned, described, made or brought back SHALL stay in the list also when nothing in it is open. A repository or project that they moved SHALL belong to the one it went to and to nobody else. The threads there that name no work of their own SHALL go with it and stay with it, and the others SHALL stay where they are. A plan SHALL get the list with the changes in it, and SHALL be told what of it the person settled and what they dismissed. What the person put over the border of a group that the settings file keeps apart SHALL have for a plan all that it has on the page.

#### Scenario: A later look sees one thing in two
- **WHEN** the person renamed "Staff portal" to "Shifts", and a later look makes one row of its thread and the one of "Billing"
- **THEN** "Shifts" and "Billing" both stand, each with its own thread

#### Scenario: New titles under the name that the person gave
- **WHEN** the person calls the group "Contoso" "Fabrikam", and then begins two threads with "Fabrikam:"
- **THEN** both stand in that group beside the threads that begin with "Contoso:", and no second group comes up

#### Scenario: A repository with unrelated threads
- **WHEN** the person moves the repository of "Shop" to "Lisbon trip", and the threads "Contoso / Shop" and "Why is the cart empty?" are in it
- **THEN** the second thread goes along, and the first one stays in "Shop"

### Requirement: Taking A Change Back
The answer to a change SHALL carry a key that takes it back, in whichever window that is pressed, until the next change. The list SHALL be the one from before then, also when Dusk has looked again meanwhile, and what that look found new SHALL stay. A change that is sent once more, because its answer got lost, SHALL be made only once and answered with the same key. One that changes nothing SHALL carry no key, and the key before it SHALL stay good.

#### Scenario: Dusk looked in between
- **WHEN** the person merges two workstreams, Dusk looks again, and the person takes the merge back
- **THEN** both stand again with their IDs, names, threads and places

#### Scenario: The page sent it twice
- **WHEN** a window gives a workstream a context, gets no answer, and sends the same again
- **THEN** the second answer has the key that brings the text from before back

### Requirement: The Person's Own Words
The person SHALL be able to write a context for every workstream and every group, of up to 2,000 characters with its lines kept. When Dusk sorts, it SHALL count more than titles, repositories and projects, but not more than what the person moved by hand or the settings file names. Without a plan only what a text names word for word SHALL count: a repository, a project of a tracker, or the key of a task. A name of one plain word SHALL count only where its line speaks of repositories or projects or holds nothing else, and what a text says does not belong there SHALL NOT count, whether it says so before the name, after it or over a list. What the contexts of two workstreams both name SHALL stay as it is without them. What a context brought in SHALL go along when the person puts its workstream into another one. Some seconds after the last changed context Dusk SHALL look again by itself. A call that sends a context SHALL say which text was there before. When another window saved a different one since, the call SHALL be refused with status 409, and nothing of it SHALL be kept.

#### Scenario: Two windows write at once
- **WHEN** a window sends a context and names the text it saw before, and another window has saved a different one since
- **THEN** the call is refused in words, and the other window's text stays

#### Scenario: The answer got lost
- **WHEN** a window sends the same context a second time because the first answer never arrived
- **THEN** the call is accepted

#### Scenario: A context names a project
- **WHEN** the context of "Website relaunch" says "The project Shop - Returns is part of it", and that project is in "Shop"
- **THEN** its tasks are in "Website relaunch", and they are in "Shop" again once the person takes the text away, also when "Website relaunch" was dismissed and brought back in between

### Requirement: Dismissed Workstreams
The person SHALL be able to take a workstream out of the list as out of date, as a duplicate of another one, or as wrong, and to bring it back later with the ID it had. The answer SHALL name the dismissed ones with their group, reason and day, and they SHALL count nowhere else. No later look, no plan and no restart SHALL bring one back or build it again under another name. One that is out of date SHALL come back by itself only when the person writes in one of its threads again or starts one there, and SHALL say so. All of a duplicate SHALL go into the other one. The parts of a wrong one SHALL be free again, and no later look SHALL put the same ones together. The others in the list SHALL keep all that they have, also what they shared with the dismissed one, and also when both work in one repository or on tasks of one project. A thread that the person starts in a repository where others work too SHALL NOT bring a dismissed one back. A new thread whose title has the name of a wrong one SHALL be a workstream of its own, without the parts of the wrong one. One that comes back SHALL go by the name that Dusk found when the person has given its own to another one since. The asks of its threads SHALL stay open in the Inbox under the same group.

#### Scenario: Two windows dismiss the same one
- **WHEN** the person dismisses a workstream that another window dismissed a moment ago
- **THEN** the call answers with the list and with no error

#### Scenario: Agents go on in one that is out of date
- **WHEN** an agent works in a thread of a dismissed workstream, opens a pull request there, and a tracker gets a new task of it
- **THEN** it stays away

#### Scenario: Another one has tasks of the same project
- **WHEN** "Order desk" and "Staff rota" are at work in one repository, their threads name different tasks of one project, and the person calls "Order desk" wrong
- **THEN** "Staff rota" stays with its thread and its tasks, at every later look and after a restart

#### Scenario: The person writes there on another machine
- **WHEN** "Patient app" is dismissed as out of date and the person writes in its thread on the linked machine "Laptop"
- **THEN** it is in the list again with its ID and all that the person said of it, and says since when

### Requirement: Found Without A Model
Dusk SHALL sort the threads of every connected T3, their projects and repositories, and the projects of Linear and Plane into workstreams and groups by rules alone, so that a list exists without any plan. The person's own open threads SHALL say first what a piece of work is called and where it belongs. A thread of an agent SHALL belong to the workstream of the thread, the task or the repository it works for. A thread that the clock starts again and again SHALL be no workstream, and neither SHALL a row that has nothing open in it. A tracker project with open tasks SHALL be a workstream of its own unless a thread of the person's has it. What nothing places for sure SHALL stand under its group, and no open thread of the person's SHALL be lost. A thread that only its repository speaks for SHALL stand in the group that all work there is in, whoever owns the repository. As long as GitHub was never asked who the person is, the owner of a repository alone SHALL make no group, since it can be the person.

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

### Requirement: The Same List At Every Look
Dusk SHALL keep the list, and SHALL show it right after a start, before any machine or tool answered. A workstream that shares its threads and places with one of the last look SHALL be that one and SHALL keep its ID, and so SHALL a group. Two that picked different tasks of one project SHALL share nothing by that. A workstream SHALL keep the name that the person knows as long as anything still calls it so, until the person looks again themself. No two workstreams of one group SHALL have the same name. Dusk SHALL keep what each machine and each tool last said, and SHALL sort by that as long as one of them has sent nothing since the start, so the list is the same whichever of them is away. It SHALL NOT say of a machine that is away that an agent is at work there. Nothing SHALL be kept of a machine or a tool that is taken out of Dusk, nor the title of a thread that the settings file keeps out of it. What a tool said with another account SHALL end as soon as the new one was asked, whether it answered or not. A workstream that comes back within 90 days SHALL have its ID again. A group SHALL leave the list when nothing stands in it, unless the settings file names it or the person made, named, described or hid it, and so SHALL "Work" and "Personal" of a fresh copy once other groups were found. Work that nothing places SHALL NOT stand in a group that the person hid.

#### Scenario: A restart while a machine is off
- **WHEN** Dusk starts again and the machine "Studio" cannot be reached
- **THEN** its workstreams stand where they stood, with their IDs, names and counts, and with the asks that are open now

#### Scenario: What one of them alone cannot tell
- **WHEN** three titles that begin with "Northwind:" make a group, two of them on "Studio", and Dusk starts again without "Studio"
- **THEN** the group and all three workstreams stand as they stood

#### Scenario: Another account
- **WHEN** the person connects another account of a tracker, and the first read with it fails
- **THEN** nothing that the account before it brought is in the list

#### Scenario: The person hid "Personal"
- **WHEN** "Personal" of a fresh copy is hidden and a thread has no group that anything tells
- **THEN** its work stands in "Work"

#### Scenario: A thread gets another title
- **WHEN** the person renames the only thread of "Lisbon trip" to "Porto trip"
- **THEN** the workstream is called "Porto trip" and has the ID it had

### Requirement: How A Workstream Stands
Each workstream SHALL say in one sentence how it stands, name one next step, and while it is waiting name by first name the people who hold it up, from its tasks, its pull requests and the open asks of its threads, without a model. It SHALL need the person when an ask of its threads is open, a review waits for them, or a task of theirs is due or late, unless that task is in progress and waits for nothing but somebody else's review. The next step SHALL be an ask first, then what waits for the person, then a pull request of theirs, then a task of theirs, one that they have begun before any other, and none of the backlog. It SHALL be in plain words, a link by its label, and SHALL be cut only after that. Two people with the same first name SHALL be named in full. The order within a group SHALL be the ones that need the person first, then the ones that moved last.

#### Scenario: Something waits for the person
- **WHEN** one thread of a workstream asks a question and one of its pull requests waits for the person's review
- **THEN** it says "One question and one review wait for you." and its next step is the question

#### Scenario: It waits on others
- **WHEN** the only pull request waits for a review by the login `tlindqvist`, and a tracker names Theo Lindqvist
- **THEN** the workstream waits on "Theo"

### Requirement: When Dusk Looks
Dusk SHALL look by itself once a machine or a tool is connected and everything that can answer did, or a minute after the first of them is connected at the latest. When it has a list from before, it SHALL look right after the start. After that it SHALL look when something that it sorts by changed, once an hour anyway, and never again within 15 seconds. A look SHALL NOT hold up other answers of the server. When the person asks for a look, the tools SHALL be read first, and the answer SHALL come at once and say how far it is. When a look fails, the list of the look before SHALL stay, and Dusk SHALL say so in words.

#### Scenario: Nothing is new
- **WHEN** T3 sends a thread again and nothing in it changed that the list is made from
- **THEN** Dusk does not look

### Requirement: One Answer For Every Screen
Whatever shows a thread, a repository, a project or a task SHALL be able to ask which group of the list it is in. An agent's thread that is in no workstream SHALL be in the group of the thread that it works for. For a group that left the list, Dusk SHALL say which one all of its workstreams went to. A repository or project that the settings file names itself SHALL be in the group of that entry, whatever the work in it says. The owner of a repository SHALL only be a guess, and SHALL count less than the work there. For what the list does not know, the answer SHALL be that nobody can say, as long as a machine or a tool that could know it has sent nothing.

#### Scenario: A thread that started after the last look
- **WHEN** a card comes from a thread that the last look did not know, in a repository whose workstreams are all in one group
- **THEN** the card is in that group
