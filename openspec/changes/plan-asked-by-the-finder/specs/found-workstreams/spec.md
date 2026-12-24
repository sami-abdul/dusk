## ADDED Requirements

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
