# next-needed Specification

## Purpose
When the person is needed next in a workstream and for what, and how that decides where it stands.

## Requirements

### Requirement: When The Person Is Needed Next
Every workstream SHALL say when the person is needed there next and for what, or that nothing there waits for them. That SHALL be the first of all these: the open questions of its threads, the questions that the person put off, their own open tasks that have a day, and the pull requests that wait for their review. Which day something belongs to SHALL follow the rules of the list of Needs you, on the person's clock. What is overdue SHALL come first, then what waits now, and then the rest by its time, because a row can name only the first: an hour that is still to come SHALL NOT hide an agent that stands still. A workstream SHALL also say the next few after that one that are not overdue, so that what is long late does not hide what is ahead. Of what is for the same time it SHALL say only the first. Among them SHALL be what is for the day that ended last, since that day can still go on where the page is open. A page SHALL say by its own clock which of them is next, so an hour that passes before the next look hides nothing. Each question of a card SHALL count at its own time. A question without a day SHALL wait now while its agent stands still. A review without a day, an offer, and a failed run that goes on by itself SHALL have no date, because they hold nobody up. What the person put off SHALL count from the time that they gave it. A task of theirs that waits for the review of others SHALL NOT count. When only the day is known, no time SHALL be given with it.

#### Scenario: The first of several
- **WHEN** an agent asks for something by Tuesday 08:00, and a task of the person's in the same workstream is due on Friday
- **THEN** the workstream needs the person next on Tuesday at 08:00, for that question, and leads to its card

#### Scenario: An agent stands still
- **WHEN** an agent has stopped and waits for an answer without a day, and a task there is due tomorrow
- **THEN** the workstream needs the person now, for that answer

#### Scenario: One waits, and one has until tonight
- **WHEN** an agent stands still for an answer, and another one there asks for something by 23:00 today
- **THEN** the workstream needs the person now, for that answer, and then today at 23:00

#### Scenario: Late, and something ahead
- **WHEN** a task there was due last week, and an agent asks for something by Friday
- **THEN** the workstream needs the person for the late task first, and then on Friday for the question

#### Scenario: Several questions in one message
- **WHEN** a card has three questions, and only the second one has a day, which is today
- **THEN** the workstream says today and names the second question

#### Scenario: Put off until Monday
- **WHEN** the person puts a question off until Monday at 09:00
- **THEN** its workstream needs them on Monday at 09:00, and not before

#### Scenario: Only a review
- **WHEN** nothing but a colleague's pull request waits for the person
- **THEN** the workstream says that it is needed for that review, without a date

### Requirement: Needed Today Or Later
A workstream SHALL need the person when what needs them first is overdue, is for today, or waits now. In every other case it SHALL stand as it does apart from what needs them: done, moving, waiting or quiet. It SHALL say how it stands apart from that in any case, so that a page can go by a clock of its own. The line that says where it stands SHALL name what waits for the person only while it needs them, and the next step SHALL be what needs them first then. A question for a later day SHALL be in neither. The green dot beside Workstreams in the sidebar SHALL stand also for one that is done and needs the person only on a later day.

#### Scenario: A question for next week
- **WHEN** the only question in a workstream is for next Tuesday, and an agent works there
- **THEN** the workstream is moving, says that an agent is at work, and says that it needs the person on Tuesday

#### Scenario: Finished work and a question for later
- **WHEN** one agent has finished something, and another one asks for something by Friday
- **THEN** the workstream is done, and says that it needs the person on Friday

#### Scenario: Finished work and a question for today
- **WHEN** the same question is for today
- **THEN** the workstream needs the person, and its finished work is there as well

### Requirement: The Order Within A Group
Pinned workstreams SHALL stand above all groups, as `workstreams-page` says. Within a group, those that need the person SHALL come first, then done, moving, waiting and quiet ones. Among those that stand alike, the one that needs the person first SHALL come first, and those that need them on no day come last.

#### Scenario: Two that move
- **WHEN** two workstreams are moving, one needs the person on Friday, and the other one moved last
- **THEN** the one for Friday stands above the other

### Requirement: What Is In No Workstream
A group SHALL say in the same way when the person is needed next for what is in it and in none of its workstreams: its tasks, its pull requests, and the questions of its threads. Every question that the Inbox shows SHALL count in a workstream or in a group. One whose thread the list has in no group SHALL count in the group that its card has in the Inbox, and without one in the first group that is not hidden. A group SHALL name the cards of its open questions, so that a page shows them where they count.

#### Scenario: A late task that belongs to nothing
- **WHEN** a late task of the person's is in a group and in none of its workstreams
- **THEN** the group says that they are needed for that task

#### Scenario: A question from a thread that nobody can place
- **WHEN** a thread that a schedule began asks something, and neither the list nor its card has a group for it
- **THEN** the first group that is not hidden says that it needs the person now, for that question

### Requirement: Before The First Look
Until the first look for work since the start is through, the list SHALL say that nobody has read the tasks and the pull requests yet, also after a look that failed. A page SHALL NOT claim then that nothing needs the person. It SHALL say instead that Dusk is still looking, or that the last look did not work, on the rows that need them for nothing and in the line over the list. What is known by then, such as a question that waits now, SHALL stand there as ever. Beside a server that does not say yet when the person is needed, the page SHALL show the work and claim nothing of it.

#### Scenario: Right after an update
- **WHEN** the person opens Workstreams a moment after a restart, and a late task of theirs is in none of the workstreams
- **THEN** the list says that it is not read yet, and the page says that Dusk is still looking
- **AND** after the look the group of that task says that it needs them

### Requirement: A New Day
At midnight of the person's clock, and when a question moves to another day, every open page SHALL hear that the list is another one, without waiting for other news.

#### Scenario: Friday comes
- **WHEN** a workstream needs the person on Friday, and it becomes Friday while nothing else happens
- **THEN** the workstream needs the person, and the page shows so

#### Scenario: The person moves a question
- **WHEN** the person answers a question with "on Tuesday", and its card is for Tuesday from then on
- **THEN** the workstream no longer needs them today

### Requirement: The Day On Every Row
Every row of Workstreams SHALL say at one fixed place when the person is needed there next and for what, in plain words, and "Nothing for you" where nothing needs them. Only what is overdue SHALL be red, and only what is for today or waits now SHALL have the colour of "Needs you". A later day, and a need without a day, SHALL stand there calmly. What it needs them for SHALL have room for two lines when that is overdue, for today or waits now, and one line when it is for a later day. A row with finished work that needs the person on no day SHALL say there that it is ready for them and how to look at it. When it needs them on a later day too, how to look at it SHALL stand under what is finished. A row SHALL NOT name the same question a second time as its next step. A press on that place SHALL open in the panel what it means: the card of the question, or the review or the task, marked among the others. Each such press SHALL bring that into sight, however long the list is. Under the questions, which come first because they can be answered there, the panel SHALL list what else needs the person there in the order of the rows: what is overdue, then what waits now, then the rest by its time. The panel of a workstream that is done SHALL begin with what is finished, also when it needs them on a later day. Each question that the person put off SHALL open there too, SHALL stand in the panel as one line with its day until then, also beside another one for the same hour, and SHALL be such a line again once they put it off anew. The words SHALL go by the clock of the device that shows the page.

#### Scenario: Finished, and a question that has time
- **WHEN** something is finished in a workstream, and a question there has time until Friday
- **THEN** a press on its row shows what is finished first, and a press on "Needs you Fri 1 Jan" shows the question

#### Scenario: Today at two
- **WHEN** a question of a workstream has time until 14:00 today
- **THEN** its row says "Needs you today, 14:00" and what is asked, and a press on that opens the card of the question

#### Scenario: Next week
- **WHEN** all that a workstream needs the person for is a task that is due on Tuesday, 29 December
- **THEN** its row says "Needs you Tue 29 Dec" in grey, and how the work stands beside that

#### Scenario: Put off until Monday
- **WHEN** the person put its only question off until Monday at 09:00, and presses "Needs you Mon 28 Dec, 09:00"
- **THEN** the panel shows the card of that question

### Requirement: The Tab By Day
The tab "Needs you" SHALL list all work that needs the person under the headings of the list of Needs you, each with its count, and none that is empty. Its number SHALL count what is overdue or for today. What a group needs them for in none of its workstreams SHALL stand under its day with the name of the group, among the rows by its time. In the other tabs the groups of the person SHALL stay as they are, and in each group the row that needs them first SHALL stand first. A row that needs them on any day SHALL NOT be folded away with the quiet ones. Where all work is listed, a group SHALL also have a line for what it needs them for in none of its workstreams, even when no task, no pull request and no workstream is there. Only until the first look for work is over, the page SHALL show that look, or the way to it, in place of such a line alone. While the panel is open, a row or such a line SHALL keep its place once the person has answered or has more time for it. When it needs them before the day under which it stands, it SHALL go under that earlier day at once. At midnight every row SHALL go under its new day, but not while a pointer, a finger or the keyboard is at work in the list.

#### Scenario: Days of every kind
- **WHEN** one workstream has a late task, one a question for today, one a task for Friday, and one a review without a day
- **THEN** the tab has them under Overdue, Today, Friday and No date in this order, and its number is 2

#### Scenario: A quiet one with a day
- **WHEN** nothing has moved in a workstream for a month, and a task of the person's there is due next week
- **THEN** its row stands in its group with that day, and not among the quiet ones

#### Scenario: A thread in no workstream
- **WHEN** a thread of "Harbor Studio" that is in none of its workstreams asks something for today
- **THEN** the list of all work has a line "Not in a workstream" in that group, with "Needs you today" and what is asked, and a press on it opens the card of the question

#### Scenario: Between two rows
- **WHEN** that question is for 16:00 today, one workstream needs the person at 13:00 and another one at 20:00
- **THEN** its line stands between the rows of those two under Today, and names the group
- **AND** the arrow keys go from the first of them to that line, and on to the second one

#### Scenario: Sooner than Tuesday
- **WHEN** a row stands under Tuesday while the person reads another one, and its agent asks something now
- **THEN** the row goes under Today at once, and stays there after they have answered

#### Scenario: Midnight
- **WHEN** the page is open at midnight, nobody is at work in the list, and a task is due on the new day
- **THEN** its row goes from Tomorrow to Today, and the number of the tab counts it

### Requirement: One Line Over The List
One line over the list SHALL say two things of all that the page shows, in every tab: how much of it is overdue, and when the person is needed next from now on, where and for what. The number SHALL be that of the rows and lines which are overdue still, as the heading Overdue counts them, and a press on it SHALL go to the tab "Needs you", which begins with that heading. What comes next SHALL be the first that is not overdue, also in a workstream where something else is overdue: what waits now, then what is for today by its time, then the next day that has something. A press on it SHALL open just that, and SHALL go to the tab "Needs you" when the list leaves its row out. When nothing is overdue, the line SHALL have the second part alone, and when nothing is left for today it SHALL say so first. When nothing is ahead, it SHALL say that nothing else has a date. When every group is hidden, there SHALL be no line, because the page then shows nothing to speak of. On a phone the second part SHALL stand on a line of its own.

#### Scenario: A lot is late
- **WHEN** eleven rows are overdue, the oldest for a month, and an agent in "Online shop" stands still for an answer
- **THEN** the line says "11 overdue" and "Next: now, Online shop" with the question
- **AND** a press on the first goes to Overdue in the tab "Needs you", and a press on the second opens the card of that question

#### Scenario: Late and ahead in one workstream
- **WHEN** a task in "Price list" was due last week, another one there is due on Tuesday, and nothing else needs the person
- **THEN** the line says "1 overdue" and "Next: Tue 29 Dec, Price list" with the second task, and a press on that marks the second task in the panel

#### Scenario: Two hours pass
- **WHEN** a question by 14:20 and one by 16:30 wait in "Price list", where a task is overdue, and the page stays open until 14:21
- **THEN** the line says "Next: today, 16:30, Price list" with the second question, without news from the server

#### Scenario: Only what is late
- **WHEN** two tasks are overdue, and nothing else needs the person on any day
- **THEN** the line says "2 overdue" and "Nothing else has a date."

#### Scenario: Nothing for today
- **WHEN** the first thing that needs the person is on Tuesday at 08:00
- **THEN** the line says "Nothing needs you today. Next: Tue 29 Dec, 08:00", where and for what
