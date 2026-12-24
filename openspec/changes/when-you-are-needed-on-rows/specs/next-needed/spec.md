## ADDED Requirements

### Requirement: When The Person Is Needed Next
Every workstream SHALL say when the person is needed there next and for what, or that nothing there waits for them. That SHALL be the first of all these: the open questions of its threads, the questions that the person put off, their own open tasks that have a day, and the pull requests that wait for their review. Which day something belongs to, and what comes first, SHALL follow the rules of the list of Needs you, on the person's clock. A question without a day SHALL wait now while its agent stands still. A review without a day, an offer, and a failed run that goes on by itself SHALL have no date, because they hold nobody up. What the person put off SHALL count from the time that they gave it. A task of theirs that waits for the review of others SHALL NOT count. When only the day is known, no time SHALL be given with it.

#### Scenario: The first of several
- **WHEN** an agent asks for something by Tuesday 08:00, and a task of the person's in the same workstream is due on Friday
- **THEN** the workstream needs the person next on Tuesday at 08:00, for that question, and leads to its card

#### Scenario: An agent stands still
- **WHEN** an agent has stopped and waits for an answer without a day, and a task there is due tomorrow
- **THEN** the workstream needs the person now, for that answer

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
A workstream SHALL need the person when what needs them first is overdue, is for today, or waits now. In every other case it SHALL stand as it does apart from what needs them: done, moving, waiting or quiet. It SHALL say how it stands apart from that in any case, so that a page can go by a clock of its own. The line that says where it stands SHALL name what waits for the person only while it needs them, and the next step SHALL be what needs them first then. A question for a later day SHALL be in neither. The number beside Workstreams in the sidebar SHALL count one that is done and needs the person only on a later day.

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
Within a group, pinned workstreams SHALL come first, then those that need the person, then done, moving, waiting and quiet ones. Among those that stand alike, the one that needs the person first SHALL come first, and those that need them on no day come last.

#### Scenario: Two that move
- **WHEN** two workstreams are moving, one needs the person on Friday, and the other one moved last
- **THEN** the one for Friday stands above the other

### Requirement: What Is In No Workstream
A group SHALL say in the same way when the person is needed next for what is in it and in none of its workstreams: its tasks, its pull requests, and the questions of its threads.

#### Scenario: A late task that belongs to nothing
- **WHEN** a late task of the person's is in a group and in none of its workstreams
- **THEN** the group says that they are needed for that task

### Requirement: A New Day
At midnight of the person's clock, and when a question moves to another day, every open page SHALL hear that the list is another one, without waiting for other news.

#### Scenario: Friday comes
- **WHEN** a workstream needs the person on Friday, and it becomes Friday while nothing else happens
- **THEN** the workstream needs the person, and the page shows so

#### Scenario: The person moves a question
- **WHEN** the person answers a question with "on Tuesday", and its card is for Tuesday from then on
- **THEN** the workstream no longer needs them today
