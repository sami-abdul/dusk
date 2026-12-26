## ADDED Requirements

### Requirement: What A Build Is
The detail of a workstream SHALL list its builds. A build SHALL be a pull request with the threads that work on it, or a thread at work that has no pull request yet. A pull request that was closed without landing SHALL NOT be one. A run of tests SHALL be a mark on a build and never a build. The detail SHALL have every open build and those that landed in the last 30 days, 40 of these at most, and SHALL say how many more have landed and how to ask for them. The list of all workstreams SHALL carry the progress of each one and how many builds are in which stage, and no build. What landed SHALL NOT decide how the work is found and sorted: it SHALL follow its repository, thread, branch or key into a workstream that is there.

#### Scenario: A thread opens its pull request
- **WHEN** a thread that was at work without a pull request opens one
- **THEN** the build goes by that pull request, with the thread as its own, and no second build stands beside it

### Requirement: Whose Build It Is
The threads of a build SHALL be those that work on it, its own first: the one that created the pull request, else the one whose branch it is, else one that an agent or the person linked to it. That T3 counts two pull requests to one stack SHALL be no sign of who built either. A thread that only reviews a pull request, or that only hands out work to others, SHALL NOT be among its threads.

#### Scenario: The thread that leads
- **WHEN** a thread that names twenty pull requests of others runs, and none of their own threads does
- **THEN** none of the twenty is running

#### Scenario: A stack of two
- **WHEN** a thread created the upper pull request of a stack, and T3 lists the lower one on it only as part of that stack
- **THEN** the thread stands on the upper one and not on the lower one

### Requirement: Where A Build Stands
A build SHALL have one stage, the first of these that fits. `landed`: it is merged. `held`: its agent waits for an answer, its tests fail, it has a conflict or changes are asked for, and no thread of its own runs. `running`: a thread of its own runs. `review`: somebody is asked for a review, or the repository wants one. `ready`: it is approved or needs no review, its tests pass or it is known to have none, and it is no draft. `idle`: everything else. Whatever its stage, a build SHALL name all that holds it back, each with whom it waits on, since when, and where that opens. The one to deal with first SHALL stand first. That a pull request has no tests SHALL be known only from a look at least five minutes after its last commit, because GitHub starts them a moment after it, only from an account that may see them, and only when no other look at that commit saw tests. A conflict of an earlier commit SHALL NOT count for a later one. Changes SHALL count as asked for until everybody who wanted them was asked to look again.

#### Scenario: An agent repairs the tests
- **WHEN** the tests of a pull request fail and its own thread runs
- **THEN** the build is running, and the failed tests stand among what holds it back

#### Scenario: Two things at once
- **WHEN** a pull request has a conflict and waits for a review by Dana, and nothing runs
- **THEN** the build is held, and names the conflict and the review by Dana, each with its day

#### Scenario: A commit a moment ago
- **WHEN** an approved pull request got a new commit a minute ago, and GitHub has no tests for it yet
- **THEN** the build is not ready, until its tests pass or a look five minutes after the commit finds none

### Requirement: Who Reviewed It
A build SHALL name who is asked for a review and since when, and who said what about it and when, an agent apart from a person. Somebody whom the account may not see SHALL count as a team without a name. Where an agent wrote its rounds of review into the text of the pull request, the build SHALL say how many there were, and how much of what they found was repaired. Where nothing of that kind stands, it SHALL say nothing of rounds.

#### Scenario: An agent that reviews in rounds
- **WHEN** the text of a pull request says "Round 1: 8 found, 7 fixed" and "Round 2: clean"
- **THEN** the build has two rounds, with 8 found and 7 repaired

#### Scenario: Asked again
- **WHEN** Dana asked for changes, and was asked to look again after a new commit
- **THEN** the build waits for a review by Dana, since the day of the second question, also after somebody comments

### Requirement: Progress That Adds Up
Progress SHALL count the tasks of a tracker and nothing else, and never a cancelled one. A task that has steps SHALL count through its steps. The numbers of a workstream SHALL be the sum of those of its modules and of its tasks without one. When there is no tracker, when one was read only in part, or when it came without its done tasks, there SHALL be no progress, and never a wrong number.

#### Scenario: A tracker that did not answer in full
- **WHEN** a workstream has tasks in two projects, and one of them came without its done tasks
- **THEN** the workstream has no progress, and its builds stand as they are

### Requirement: Modules
The module of a task SHALL be its topmost parent in the same workstream, else its milestone in Linear or its module in Plane, unless that is the workstream itself. In a workstream without a tracker, the modules SHALL be the person's own threads that lead at least two others. In one with a tracker, a build whose task nobody knows SHALL stand under "No task named" unless the person places it or the sorting plan suggests a module or task.

#### Scenario: A step of a step
- **WHEN** the task NW-131 is a step of NW-120, which is a step of NW-100, and all three are in one workstream
- **THEN** the module of NW-131 is NW-100, and its number counts NW-131 and not NW-120 or NW-100

### Requirement: The Task Of A Build
A choice by the person SHALL take precedence, followed by a unique tracker link, a key on the pull request, thread evidence and finally a labelled suggestion from the sorting plan. A link to a thread with several builds applies only when it identifies the build. Only a key that the tracker knows SHALL count. Two accounts can use the same key, so a key SHALL count for the account that the build belongs to, and for none when nobody can tell which that is. What the person says SHALL win over all of these, SHALL hold at every later look, also when the task gets another key, and SHALL be taken back with Undo. A build SHALL say how its task is known: by the tool when T3 links it too, by its name, by the person or as a suggestion.

#### Scenario: Two keys
- **WHEN** a pull request is called "NW-131: Return policy" and its thread is called "NW-90 clean-up"
- **THEN** its task is NW-131, known by its name

#### Scenario: One thread with several pull requests
- **WHEN** T3 links NW-131 and NW-140 to a thread with five pull requests, and one of these names NW-140
- **THEN** that one has the task NW-140, known by the tool, and T3's links give the other four none

#### Scenario: Two clients with the same key
- **WHEN** two connected Linear accounts each have a task ENG-12, and a message in the channel of one client names ENG-12
- **THEN** it stands under the task of that client and never under the other one

### Requirement: Live With Few Requests
A run that begins or ends, a merge and a new ask SHALL be on an open panel within five seconds, without a look at all the work. No answer SHALL wait for GitHub. GitHub SHALL be asked only while a page is open, about up to 50 pull requests in one request: once about one that is over, and again about an open one when T3 or GitHub gives a later time for it. An open one that nobody else looks at SHALL be asked about again after 15 minutes, and after two while its tests run. One that T3 or the list of open pull requests looks at SHALL be asked about again after an hour, and after 15 minutes while its tests run, because T3 does not say when its own sign-in to GitHub has ended. What GitHub said SHALL carry its age.

#### Scenario: Nothing moved
- **WHEN** the panel is opened twice within a few minutes, and no pull request moved in between
- **THEN** the second time GitHub gets no question about any of them

#### Scenario: GitHub does not answer
- **WHEN** GitHub does not answer, or has few requests left for the account
- **THEN** the builds stand as they were last known, and GitHub is asked again later, each time after a longer wait

### Requirement: What Is Away Changes No Number
While a machine or a tool is away, its builds, tasks and messages SHALL stay as they were last known, with their dates, and no number SHALL change because of it. No thread of a machine that is away SHALL be shown as running. T3 leaves out threads that were put away, so what Dusk knew of a build that landed SHALL stay when its thread leaves T3's list. What a GitHub account said SHALL go when the person disconnects that account, and what a machine said SHALL go when the person takes that machine out of Connections.

#### Scenario: A laptop that sleeps
- **WHEN** the machine "Laptop" goes to sleep with three open builds
- **THEN** the three stay, and none of them is running

### Requirement: What Was Said About A Matter
A task and a build SHALL show the messages about them, each with its channel, its date, a link where there is one, and the reason it stands there. A message SHALL be certain only when a thread of the workstream wrote or sent it, or when it names the key of the task, or the address or the number and repository of the pull request. Any other one SHALL be marked as proposed until the person says yes, and what they said SHALL NOT be asked again. The messages SHALL stay after the matter is settled, and follow the task or the build when a workstream is renamed, merged or dismissed. A reminder SHALL be a draft that only the person sends. No message SHALL stand in an alert, or go to a plan unless the person agreed to that in Settings.

#### Scenario: Not about this
- **WHEN** the person says of a proposed message that it is not about the task
- **THEN** it leaves the task, and no later look proposes it there again

### Requirement: Words From A Tool
A title, a name or a message out of a tool SHALL be shown on one line, without marks, cut at a length and never as HTML. Only a link of http or https SHALL open.

#### Scenario: A link that runs something
- **WHEN** a tool gives `javascript:alert(1)` as the address of a review
- **THEN** the review has no link

### Requirement: Modules without builds
The panel SHALL show open tasks under their modules even without builds, with completed work folded and no heading that merely repeats the entire project. The row SHALL give its name priority over wait labels.

#### Scenario: No pull requests
- **WHEN** a project has tasks in two modules and no builds
- **THEN** both modules and their progress are available in the panel

### Requirement: Suggested links
For build suggestions the sorting plan SHALL see only eligible names from one visible group and workstream at a time. A group kept apart SHALL get its own questions. Hidden groups SHALL contribute no names. It SHALL receive at most twelve questions per rolling hour and sixty per day. The server SHALL remember answers including no match across restarts. Only a title change or new tasks for an open pull after a day can prompt another look after a valid answer. Failed, unreadable and interrupted questions SHALL count towards both limits and retry after an hour, doubling the delay up to one day. Suggestions SHALL affect neither counts, holds, messages nor outbound actions.

#### Scenario: A group kept apart
- **WHEN** two groups have unlinked pull requests and the person keeps one group apart
- **THEN** each group gets a separate question and neither includes titles from the other, even when they share a place or the person has moved one

#### Scenario: A correction
- **WHEN** a person removes a suggested link
- **THEN** the build stays unlinked until they change their choice

### Requirement: Review requests
Review waits SHALL use the time of the request wherever shown. A team SHALL be identified as a team and cannot receive a reminder.

#### Scenario: A later commit
- **WHEN** a commit follows a review request
- **THEN** the date of the wait and of any draft stays the date of the request
