# found-workstreams Specification

## Purpose
How workstreams are found, named, kept and changed, and the calls that setup and the Workstreams page read them with.

## Requirements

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
Each workstream SHALL say in one sentence how it stands, name one next step, and while it is waiting name by first name the people who hold it up, from its tasks, its pull requests and the open asks of its threads, without a model. It SHALL need the person when an ask of its threads waits now or is for today, or a task of theirs is due or late, unless that task is in progress and waits for nothing but somebody else's review. "Needed Today Or Later" in `next-needed` says what counts for today. A review alone has no day, so it is said there and does not change how the workstream stands. The next step SHALL be what needs the person first, as `next-needed` says, while that waits now, is overdue or is for today. Otherwise it SHALL be a pull request of theirs, then a task of theirs, one that they have begun before any other, and none of the backlog. It SHALL be in plain words, a link by its label, and SHALL be cut only after that. Two people with the same first name SHALL be named in full. The order within a group SHALL be the one that `next-needed` gives, and among equals the ones that moved last come first.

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

### Requirement: A Plan Is Asked By Itself, And Only When Something Is New
As soon as the person has let a plan sort their work and that work is found, the plan SHALL get its first question without a press. After an answer it SHALL be asked again by itself only when there is a thread or a project that no plan has placed and that the rules did not put into a row of the last answer. At least an hour SHALL lie between two questions that nobody asked for, or a minute when at least five things and a fifth of the list are new. A press SHALL ask at once, and SHALL stop a question that is out. When the person tidies only by hand, only a press SHALL ask. To let a plan sort, or another one, SHALL count as a press. To pick another model of the plan SHALL count as one while the person waits for an answer, and SHALL leave a question alone that is out. A plan that has sorted the list SHALL get no question only because tidying was off and is on again, and what became of the questions to another plan SHALL not hold it back. When the person takes back that a plan may sort, the question that is out SHALL stop and its answer SHALL change nothing. No look and no page SHALL wait for an answer.

Nothing SHALL be asked about an empty list or about a hidden group, also when the person hides that group while the question is made or before it goes out a second time. Once they show it, what is in it SHALL count as new, also when a thread there was closed since or another one came. What a question has no room for SHALL count as new too, and SHALL come first in the next one.

An answer SHALL put nothing into a hidden group, also when nothing is in that group now, and SHALL give its name to no other one. What a title puts into a hidden group SHALL stay there, also when a plan called another group so before.

#### Scenario: The person agrees
- **WHEN** the person lets their plan sort their work
- **THEN** the list of the rules is there at once, the page says that the plan sorts it, and the list changes when the plan has answered

#### Scenario: Nothing is new
- **WHEN** a day goes by in which the person only writes in threads that are in the list
- **THEN** no plan is asked

#### Scenario: A tool is connected after the first answer
- **WHEN** the plan has just sorted the threads and the person connects Linear with twelve projects
- **THEN** the plan is asked again a minute after the first question

#### Scenario: Tidying is turned off and on again
- **WHEN** the plan has sorted the list, nothing is new, and the person turns tidying off and on again
- **THEN** no plan is asked

#### Scenario: Another plan is picked
- **WHEN** Claude has sorted the list and the person lets their ChatGPT plan sort it from now on
- **THEN** that plan is asked at once, also when they tidy only by hand

#### Scenario: The model is gone
- **WHEN** the page says that the plan no longer offers the picked model, and the person picks another one
- **THEN** the plan is asked at once

#### Scenario: A plan uses the name of a hidden group
- **WHEN** the person hid "Fabrikam", all of its threads are closed since, and the plan answers with a new group "Fabrikam" for the shop
- **THEN** the shop stays in the group that it was in, and the person still sees it

#### Scenario: More than one question holds
- **WHEN** the list has 200 rows and a question has room for 150
- **THEN** the other 50 are in the next question, and after its answer nothing counts as not sorted

#### Scenario: A hidden group is shown again
- **WHEN** the person hid the group "Personal" before the plan was asked and shows it now
- **THEN** the page counts what is in it as not sorted yet, and the next question has it

### Requirement: The Last Answer Stays
What a plan said SHALL be stored and laid over every later look, also after a restart, and the server SHALL NOT ask again for that. A question that is cut off because the server stops SHALL go out again at the next start, and so SHALL one that the person pressed for and that had not gone out yet, also when T3 is away for a moment then. Who waits for a plan that gave no answer SHALL still wait for it after a restart. A question that went out SHALL count as one without an answer until the answer is there, so that a server that fails on it does not send it again and again. When a stored answer cannot be laid any more, the list of the rules SHALL stand and say that something went wrong. Only a press SHALL ask the plan then, since nobody knows any more what stood in the groups that the person hid.

#### Scenario: A restart
- **WHEN** the plan has sorted the list and the server starts again
- **THEN** the list has the same rows, names, groups and IDs, and no plan is asked

#### Scenario: An update right after a press
- **WHEN** the person presses "Sort now" and the server is updated before the plan has answered
- **THEN** the plan is asked again after the start

### Requirement: The List Says How Far It Is
While a plan has the question, the list SHALL name that plan. After an answer it SHALL name the plan that sorted it. As long as no plan has sorted it, it SHALL say in one sentence why, and SHALL stand as the rules have it. When a plan has sorted it before, that list SHALL stand, and only somebody who asked for a new one SHALL read why there is none. A question without an answer SHALL go out again after a quarter of an hour, and after twice as long each further time, up to a day. The list SHALL say how many threads and projects no plan has placed since they came, and SHALL say none when no plan may sort.

#### Scenario: No room at the first time
- **WHEN** the person has agreed and the plan has no room
- **THEN** the list of the rules says that the plan is out of room, and it is sorted without a press once there is room

#### Scenario: A later question gets no answer
- **WHEN** the plan has sorted the list before, something is new, and the plan does not answer
- **THEN** the page shows the list with what is new in it, and says nothing of the plan

### Requirement: Names That The Person Reads
A group of the last answer SHALL keep its name, whatever a plan says later. A new thread whose title has the name of a row of its group SHALL go into that row, also when the name came from a plan. A title that names a group as a plan called it SHALL mean that group.

#### Scenario: A title with the plan's words
- **WHEN** the plan called the group "Contoso" "Retail" and its row "Shop" "Online shop", and the person makes a thread "Retail / Online shop"
- **THEN** the thread is in "Online shop", and there is no second group "Retail"

### Requirement: The Person's Changes Lie Over The Plan's Answer
What a plan said last SHALL lie over what the rules found, and what the person changed SHALL lie over that. What is kept of an answer SHALL have nothing in it that only the person said, so that taking a change back gives the list that the plan and the rules make without it, also after another answer. A change of one workstream SHALL leave every other one as it was, also when a plan had made the two of one. A workstream that the person changed SHALL be the one that has most of it, whatever a later look or a plan makes of the rest. One that they moved SHALL take no larger workstream along out of another group: then both SHALL stand. A plan SHALL be able to make one workstream of one that they moved and another there, and that SHALL stay so when they take the move back. It SHALL NOT do so where only their word has the moved one with another client than a title or a border says.

#### Scenario: The plan made two of one
- **WHEN** a plan made "Billing" and "Reports" of one workstream, and the person pins "Billing"
- **THEN** "Billing" is pinned, and "Reports" has the name, the group, the threads and the repository that it had

#### Scenario: Taken back after another answer
- **WHEN** the person puts "Taxes" into "Northwind", a plan then sorts the list again, and the person takes the change back
- **THEN** "Taxes" is in the group where it was found, with all that was in it

#### Scenario: A plan puts something to it
- **WHEN** the person put two workstreams together, and a plan puts a third one to them
- **THEN** all three are one, and when the person takes them apart again, the third one is where the plan put it

#### Scenario: A plan makes one of a moved one and another
- **WHEN** the person puts "Taxes" into "Northwind", and a plan makes one workstream of it and "Billing" there
- **THEN** the two are one at every later look, and "Billing" is still in "Northwind" when the person takes the change back

#### Scenario: Its thread gets the title of a larger one
- **WHEN** the person moves "Audit" from "Northwind" to "Contoso", and its only thread is then called "Northwind: Reports"
- **THEN** "Audit" stands in "Contoso" with that thread, and "Reports" is in "Northwind" with all that it had

#### Scenario: A plan puts a thread of the other group into a moved one
- **WHEN** the person puts "Taxes" into "Northwind", a plan puts the thread "Northwind: Exports" into it, and the person takes the change back
- **THEN** that thread is still in "Northwind"

#### Scenario: Another client's work
- **WHEN** the person puts "Shop" into "Northwind", its thread is called "Contoso / Shop", and a plan makes one workstream of it and "Billing" there
- **THEN** both stand in "Northwind" as they were, and a thread of "Northwind" does not go into "Shop" either

### Requirement: One Group For A Name That The Person Gave
A group that the person made SHALL stay one group at every later look, also when they gave it another name and began threads whose titles name it, and also when the plan's last answer knows it by its first name.

#### Scenario: A group with a new name
- **WHEN** the person makes the group "Money", a plan puts "Pension" into it, the person calls it "Finances" and then begins two threads with "Finances /"
- **THEN** "Pension" and the two new ones are in "Finances", and there is no group "Money"

### Requirement: Waiting Means Stopped
A workstream SHALL be waiting only when it stands still until somebody else does something, that is, when all of this holds: nothing in it waits for the person, no agent is at work, the person has no next step there, something waits for somebody else, and nothing that was begun goes on. Begun is an open pull request or a task in progress. A pull request goes on unless somebody else's review is all that it waits for. One with failed checks, a merge conflict or requested changes is for whoever made it as well. A task goes on while its last change is no older than two days, unless its state says that it is held up, or somebody else's review is all that its pull requests wait for and they are in the same workstream. A task in progress of the person's that waits for a review like that SHALL NOT need them, however late it is, and SHALL NOT be their next step. A workstream SHALL name the people who hold it up only while it is waiting, and its sentence SHALL then say what it waits for. For a task whose pull request waits for a review that is the reviewer, and not whoever has the task. What waits for others in any other workstream SHALL stand in its detail only.

#### Scenario: Everything is with one reviewer
- **WHEN** the only pull request of a workstream waits for a review by Theo, no agent runs, and the person's own task is the one that the pull request is for
- **THEN** the workstream is waiting, names Theo, says that everything waits for Theo's review with the title of the pull request, and has no next step

#### Scenario: One of four
- **WHEN** one of four open pull requests waits for a review by Theo and the others wait for nobody
- **THEN** the workstream is not waiting and names nobody, and its detail says that Theo has a review to do

#### Scenario: A late task of the person's that Theo reviews
- **WHEN** a task of the person's was due two days ago, and its only pull request waits for a review by Theo
- **THEN** the workstream is waiting and names Theo, and does not say that it needs the person

#### Scenario: The build is red too
- **WHEN** the only pull request waits for a review by Theo and its checks have failed
- **THEN** the workstream is not waiting and names nobody

#### Scenario: Somebody is on another task
- **WHEN** a task of Omar's is late, and somebody moved another task in progress since yesterday
- **THEN** the workstream is moving and names nobody

#### Scenario: Beside a task that somebody has put down
- **WHEN** a task of Omar's is late, and the last change of another task in progress is three days old
- **THEN** the workstream is waiting, names Omar, and does not say that everything waits for that task

#### Scenario: The person is needed too
- **WHEN** a workstream has a review for the person and another one for Mira
- **THEN** it needs the person and names nobody, and its detail has both reviews with whom each waits for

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

### Requirement: What An Answer Takes Out Counts Where It Goes
What an entry of an answer takes out of a workstream by its own ID SHALL NOT count for the rest of that workstream, neither for whose it is nor for the group that it belongs to, as long as the entry gets it. When it does not get it, that SHALL count where it stays.

While something in the rest is open, all of the rest SHALL stay with the entry that names the workstream, or stand where it was when none does. Where nothing in it is open, each place of the rest SHALL go along for itself with a part that left, unless anything in that entry is known to be another owner's: with one of its own owner before all others, or with one whose threads work in it. A place SHALL NOT go along with an entry that holds things of another owner, even when a thread of the part that left works in it, and a repository of the person's own SHALL NOT go along with a client's project or repository only because both stood in one workstream. When no entry names the workstream, what is known to be nobody else's SHALL go along with a thread of the person's that leaves.

An entry that names the open work of one workstream and nothing else only calls it otherwise, and SHALL have all of it.

#### Scenario: A client's project beside a repository of the person's own
- **WHEN** a workstream holds `danareyes/door-agents`, in which nothing is open, and the project "Door agents" of a client, and the plan puts the project into the client's "Security" and the workstream into the person's own "Launch security"
- **THEN** the project is in the client's workstream and the repository in the person's own, also at the next look
- **AND** it is the same when the plan names the repository by its ID and the workstream with the client's

#### Scenario: The settings file names the project
- **WHEN** the settings file says that the project "Door agents" is the client's, and the plan takes it out like that
- **THEN** "Launch security" stays in the group where it was, with the repository

#### Scenario: A client's repository beside the person's own
- **WHEN** nothing is open in `fabrikam-labs/door-agents` and in `danareyes/door-agents`, and the plan takes the project of Fabrikam out of their workstream
- **THEN** `fabrikam-labs/door-agents` goes along with the project, and `danareyes/door-agents` does not

#### Scenario: Another name for a workstream
- **WHEN** an entry "Doors" names the one open project of "Door agents" and nothing else
- **THEN** there is one workstream "Doors" with the project and the repository

#### Scenario: A client's project joined with other work under the old name
- **WHEN** an entry "Door agents" names both "Security" and the open project of "Door agents", or names the project and a loose thread, without naming `danareyes/door-agents`
- **THEN** `danareyes/door-agents` stays apart in its own workstream

#### Scenario: A pull request into a client's repository when the plan takes them apart
- **WHEN** "Door locks" holds two quiet repositories of one client and `boiler-shop/agents` whose agent has an open pull request into one of them, and the plan puts `boiler-shop/agents` into "Boiler Shop" and leaves "Door locks" with the first client
- **THEN** both repositories of the first client stay in "Door locks", and none goes into "Boiler Shop"

#### Scenario: More of one client once the other one's part is out
- **WHEN** "Door locks" holds the `api` of one client and `boiler-shop/agents`, and the plan puts "Door locks" and "Security" of the first client into one entry and `boiler-shop/agents` into "Boiler Shop"
- **THEN** both entries stand as the plan wrote them

#### Scenario: An entry without a name
- **WHEN** the plan puts `boiler-shop/agents` into an entry of its own without a name, so that it makes no workstream
- **THEN** `boiler-shop/agents` stays in "Door locks", and "Security" stays apart from it

### Requirement: Tied Entries Match What An Answer Takes
The question SHALL build the owner sides of each row and of each single thing with the same `sidesOf` rule that `answer.ts` uses, reading a row changed by the person through `was`. It SHALL name another entry or a single thing under `tied` only when at least one pair of their sides is of two owners and every such pair passes `areShared`, with the other row's threads as `by` for a single thing. It SHALL cut each entry's `tied` list to five only after dropping IDs that were not sent in the question.

#### Scenario: Several weak ties do not add up for a single thing
- **WHEN** a Contoso row has three repositories, a Boiler Shop row has six, one agent in the first Contoso repository has a pull request in the first Boiler Shop repository, and another agent in the second Contoso repository has a pull request in the second Boiler Shop repository
- **THEN** neither Boiler Shop repository appears under `tied` for the Contoso row, since each alone ties only one of three repositories

#### Scenario: A row over two owners does not offer a third client
- **WHEN** a row marked `both` holds `fabrikam-labs/api` and `boiler-shop/agents`, and an agent of `boiler-shop/agents` has a pull request in `contoso/shop`
- **THEN** the Contoso row does not appear under `tied` for the two-owner row, since its Fabrikam side has no tie to Contoso
- **AND** `boiler-shop/agents` alone can appear under `tied` for the Contoso row

#### Scenario: A row the person put together is read before their change
- **WHEN** the person merged a second owner's place into a row, and that added place has a pull request in a third client's repository
- **THEN** the third client does not appear under `tied` for that row

#### Scenario: Unsent ties do not crowd out sent ones
- **WHEN** an entry is tied to five places in a row that does not fit in the question and to one entry that does fit
- **THEN** the sent entry still appears under `tied`

### Requirement: Unknown Host Accounts Stay Out Of Group Names
When a repository belongs to a host whose sign-in name is unknown and its account goes out as a number, the question SHALL NOT send that account's name as the name of a found group. When the plan returns a name for a group whose name was kept out of the question, the answer SHALL keep the group's existing name, and SHALL NOT accept a numbered account stand-in as a name.

#### Scenario: Three repositories on another host
- **WHEN** the GitHub login is known and the person has three repositories under `gitlab.com/dana-r/*`, so the rules create a group named after that account
- **THEN** the question sends the repositories with a numbered account and omits the account's name from `groups`
- **AND** if the plan returns a name such as `Account 1` or another replacement name for that group ID, the group keeps its existing name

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
