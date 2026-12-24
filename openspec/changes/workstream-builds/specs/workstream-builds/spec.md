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
A build SHALL have one stage, the first of these that fits. `landed`: it is merged. `held`: its agent waits for an answer, its tests fail, it has a conflict or changes are asked for, and no thread of its own runs. `running`: a thread of its own runs. `review`: somebody is asked for a review, or the repository wants one. `ready`: it is approved or needs no review, its tests pass or it is known to have none, and it is no draft. `idle`: everything else. Whatever its stage, a build SHALL name all that holds it back, each with whom it waits on, since when, and where that opens. The one to deal with first SHALL stand first.

#### Scenario: An agent repairs the tests
- **WHEN** the tests of a pull request fail and its own thread runs
- **THEN** the build is running, and the failed tests stand among what holds it back

#### Scenario: Two things at once
- **WHEN** a pull request has a conflict and waits for a review by Dana, and nothing runs
- **THEN** the build is held, and names the conflict and the review by Dana, each with its day

### Requirement: Progress That Adds Up
Progress SHALL count the tasks of a tracker and nothing else, and never a cancelled one. A task that has steps SHALL count through its steps. The numbers of a workstream SHALL be the sum of those of its modules and of its tasks without one. When there is no tracker, when one was read only in part, or when it came without its done tasks, there SHALL be no progress, and never a wrong number.

#### Scenario: A tracker that did not answer in full
- **WHEN** a workstream has tasks in two projects, and one of them came without its done tasks
- **THEN** the workstream has no progress, and its builds stand as they are

### Requirement: Modules
The module of a task SHALL be its topmost parent in the same workstream, else its milestone in Linear or its module in Plane, unless that is the workstream itself. In a workstream without a tracker, the modules SHALL be the person's own threads that lead at least two others. In one with a tracker, a build whose task nobody knows SHALL stand under "No task named" until the person moves it.

#### Scenario: A step of a step
- **WHEN** the task NW-131 is a step of NW-120, which is a step of NW-100, and all three are in one workstream
- **THEN** the module of NW-131 is NW-100, and its number counts NW-131 and not NW-120 or NW-100

### Requirement: The Task Of A Build
The task of a build SHALL be the first of these: the one whose key stands in the title or the branch of the pull request; the one that T3 links to its thread, when that is the only one; the one whose key stands in the title or the branch of its thread; and the same of the thread above. T3 links a task to a thread and never to a pull request, so a link SHALL NOT win over what the pull request says itself. Only a key that the tracker knows SHALL count. Two accounts can use the same key, so a key SHALL count for the account that the build belongs to, and for none when nobody can tell which that is. What the person says SHALL win over all of these, SHALL hold at every later look, also when the task gets another key, and SHALL be taken back with Undo. A build SHALL say how its task is known: by the tool when T3 links it too, by its name, or by the person.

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
A run that begins or ends, a merge and a new ask SHALL be on an open panel within five seconds, without a look at all the work. No answer SHALL wait for GitHub. GitHub SHALL be asked once about a pull request that is over, and again about an open one only when T3 or GitHub gives a later time for it, about up to 50 in one request. What GitHub said SHALL carry its age.

#### Scenario: Nothing moved
- **WHEN** the panel is opened twice, and no pull request moved in between
- **THEN** the second time GitHub gets no question about any of them

### Requirement: What Is Away Changes No Number
While a machine or a tool is away, its builds, tasks and messages SHALL stay as they were last known, with their dates, and no number SHALL change because of it. No thread of a machine that is away SHALL be shown as running. T3 leaves out threads that were put away, so what Dusk knew of a build that landed SHALL stay when its thread leaves T3's list.

#### Scenario: A laptop that sleeps
- **WHEN** the machine "Laptop" goes to sleep with three open builds
- **THEN** the three stay, and none of them is running

### Requirement: What Was Said About A Matter
A task and a build SHALL show the messages about them, each with its channel, its date, a link where there is one, and the reason it stands there. A message SHALL be certain only when a thread of the workstream wrote or sent it, or when it names the key of the task, or the address or the number and repository of the pull request. Any other one SHALL be marked as proposed until the person says yes, and what they said SHALL NOT be asked again. The messages SHALL stay after the matter is settled, and follow the task or the build when a workstream is renamed, merged or dismissed. A reminder SHALL be a draft that only the person sends. No message SHALL stand in an alert, or go to a plan unless the person agreed to that in Settings.

#### Scenario: Not about this
- **WHEN** the person says of a proposed message that it is not about the task
- **THEN** it leaves the task, and no later look proposes it there again

### Requirement: How Far It Is, In The List
Each row of the list SHALL say how far its workstream is, in a bar that begins at one place in every row and has its number beside it. In the bar, what is done SHALL be solid, what waits for a review striped and what is in progress pale, so that it reads without its colour. In a list under 720px of width the bar SHALL stand without its number, and on a phone both SHALL be the last line of the row. A row without progress SHALL say what is known in the place of the bar: how many tasks are open when a tracker was read only in part, how many pull requests are open and merged when there is no tracker, and nothing when there is neither. "About" in the panel SHALL say why there is no bar. When one workstream goes into another, the row SHALL show both together before the server has answered, and no bar when a tracker of one of them was read only in part.

#### Scenario: Read only in part
- **WHEN** Linear gave the seven open tasks of a workstream and not the done ones
- **THEN** its row says "7 open tasks" where the bar would be, and "About" says that Linear did not give every task

#### Scenario: One goes into another
- **WHEN** a workstream with 7 of 12 tasks done goes into one with 1 of 5 done
- **THEN** the row says "8 of 17 done" at once

### Requirement: What Is Built, In The Panel
"Pull requests" in the panel SHALL list every open pull request and every thread at work that has none yet: first what the person has to do, then what is stuck, what others have to do, what an agent works on, what can land and what rests. Those merged in the last 30 days SHALL stand below. A line SHALL say whose turn it is and since when, all else that holds it back, who looked at it, its task, and the threads that work on it with their model. A press SHALL open the pull request, or the thread in T3. Where the workstream has modules, these SHALL be the headings, each with how far it is, and a press on one SHALL fold or unfold it. Older ones SHALL come on a press, and one that the panel showed SHALL NOT disappear because a newer one was merged.

#### Scenario: A thread without a pull request
- **WHEN** an agent has worked on "Order again" since 18:05 and has opened no pull request
- **THEN** the panel has a line "Order again" that says "At work since 18:05" with its model and machine, and a press opens the thread in T3

#### Scenario: Older ones after a press
- **WHEN** the person has asked for the older ones, and the merge of a newer one takes the oldest of the last 40 off the list
- **THEN** that one stands among the older ones

### Requirement: Words From A Tool
A title, a name or a message out of a tool SHALL be shown on one line, without marks, cut at a length and never as HTML. Only a link of http or https SHALL open.

#### Scenario: A link that runs something
- **WHEN** a tool gives `javascript:alert(1)` as the address of a review
- **THEN** the review has no link
