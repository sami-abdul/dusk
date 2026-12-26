## MODIFIED Requirements

### Requirement: The Panel About A Workstream
Beside the list a panel SHALL show the chosen workstream in parts, with a switch at its top: what needs the person, its pull requests, and what it is about. The first two SHALL have their number beside them. A part SHALL be in the switch only while something is in it, and the panel SHALL open on the first one. While a context that the person typed is not saved, it SHALL open on what the work is about. When the last thing that needed the person is gone, the panel SHALL say so and show the next part.

What needs the person SHALL be the open questions of its threads, which they answer right there, then the reviews that wait on them and their late and due tasks, each in one line that opens it. The pull requests SHALL be all open ones, what needs something first: those that wait on the person, those that cannot go on, those that wait on others, and then the rest. Each SHALL say its title and number, how it stands, who reviews it, when it last moved as far as a tool says that, and the task it is for, and SHALL open its page. Where the list has pull requests of several repositories, each SHALL name its own. What it is about SHALL be its context, where it stands, what waits on others with their names, the next step, and where it lives.

Of a kind that has many entries the panel SHALL show the first few and a way to all of them, but every pull request SHALL be listed. From 1280 pixels the panel SHALL stand beside the list, and the person SHALL be able to pull its edge from 380 to 720 pixels, with the mouse or the arrow keys. The browser SHALL keep that width, and two presses on the edge SHALL bring the usual one back. Below 1280 pixels a press on a row, and a button, SHALL open the panel over the page. On a phone a press on a row SHALL open one page that begins with what needs the person and has the tasks with what the work is about, and the back gesture SHALL close it. A press on the name of a group SHALL show the group in the same panel in two parts. The first holds the open questions of all its workstreams, and whatever waits on the person and belongs to none of them. The second says what the group is about, with what belongs to none of its workstreams. When its last question is answered while one of its workstreams still has a review or a task for the person, the panel SHALL say so.

#### Scenario: Nothing needs the person
- **WHEN** the person presses a workstream that has two open pull requests and nothing that waits on them
- **THEN** the panel opens on its pull requests, and the switch has no part for what needs the person

#### Scenario: The last thing is done
- **WHEN** the only review that waited on the person is done while the panel shows it
- **THEN** the panel says that nothing waits on them here, and shows the next part

#### Scenario: Forty pull requests
- **WHEN** the person presses the button of a workstream with forty open pull requests
- **THEN** the panel lists all forty, those that wait on the person first, and the list beside it stays as it is

#### Scenario: A context that was not saved
- **WHEN** a context could not be saved, the person went on to another workstream, and now they open the first one again
- **THEN** the panel opens on what the work is about, with what they typed in its field

#### Scenario: A part of a shared project
- **WHEN** a workstream holds those tasks of a project that start with "Prices:"
- **THEN** the panel names the project under "Where it lives" and says which of its tasks belong here

#### Scenario: Fifteen projects
- **WHEN** a workstream holds fifteen projects of one tool
- **THEN** the panel shows the first three of them, and "Show all" lists the others

#### Scenario: Two open questions
- **WHEN** two questions of a workstream's threads are open in the Inbox
- **THEN** the panel lists both and has the first one open, ready to be answered

#### Scenario: The page opens
- **WHEN** the person opens Workstreams in a wide window
- **THEN** the first workstream that needs them is chosen, the panel shows what needs them there, and no row is unfolded

#### Scenario: A wider panel
- **WHEN** the person pulls the edge of the panel to the left and loads the page again
- **THEN** the panel has the width they gave it

## ADDED Requirements

### Requirement: Answer Where The Work Stands
Every open question of the threads of a workstream SHALL be answered in its panel, as the same card as in Needs you: with the whole message, its choices, the conversation, the field, what can be sent with it, and the same actions, keys, words and Undo. Whatever that card learns to do SHALL be there too. The panel SHALL give the name of the card and its actions one line.

With several questions a short list SHALL stand above the open one, in the order of Needs you, and say of each what is asked and since when, or how its answer stands while T3 does not have it yet. Where a thread has asked more than once, the older questions SHALL follow the newest. The list SHALL take no more than about a third of the panel and scroll inside. In a low window it SHALL show the open one with those before and after it, and where there is room for the card alone, as on a phone that lies on its side, it SHALL give way. The card SHALL say which of them it is. After an answer, Done, Snooze or Hide the next one SHALL open by itself, or the one above when that was the last.

A question SHALL open with what is asked and its buttons in sight. As much of the message above them SHALL show as there is room for, and the conversation is one scroll up. Where the question itself is higher than the room, its first line SHALL be in sight.

What is dealt with here SHALL be gone from the panel, from Needs you, from the row and from the number at the side at once, and what is dealt with elsewhere from the panel. What the person typed SHALL be kept when they look at other work, and SHALL be the same draft in Needs you.

#### Scenario: The next one
- **WHEN** the person answers the first of five questions
- **THEN** it closes, the second one opens as "2 of 5", and the next key or click is for that one

#### Scenario: A long message
- **WHEN** a question comes at the end of a message with a table and a list, in a window 720 pixels high
- **THEN** the panel opens with the question and its buttons in sight, and the message is above them

#### Scenario: A look at other work
- **WHEN** the person typed half an answer, chose another workstream, and comes back
- **THEN** the same question is open with what they typed, and Needs you has the same words in its field

#### Scenario: The answer waits
- **WHEN** the person answers one of three questions while T3 does not answer, and opens the next one
- **THEN** the line of the first one says that its answer waits, and the question closes once T3 has it

#### Scenario: A group
- **WHEN** the person presses the name of a group with six questions in two of its workstreams
- **THEN** the panel lists all six, each with the name of its workstream

#### Scenario: Taken back
- **WHEN** the person closes a question here by mistake and presses Undo
- **THEN** it is open again, in the panel of its workstream

### Requirement: Whose Keys Count
A key that both the list and a question know SHALL do one thing. While the person is in the question, its keys SHALL be those of Needs you, and otherwise those of the list. A key that is typed into a field SHALL never move the list. `A`, and Enter on the name of the chosen row, SHALL go into its question. Escape SHALL lead out of it in two steps: out of the field, and then back to the row.

#### Scenario: E on the page and in the question
- **WHEN** the person presses E while a row has the focus, and again after A
- **THEN** the first press does nothing to the question, and the second one marks it done

#### Scenario: Back to the row
- **WHEN** the person writes in the field of a question and presses Escape twice
- **THEN** the words stay in the field, and J goes to the next workstream

### Requirement: The List Keeps Its Places
While the panel is open, rows and groups SHALL keep the places they had, whatever is answered in it or comes in. How a row stands and its numbers SHALL change at once. What is new SHALL come after its equals, and a row that wakes up SHALL come out from behind the line of the quiet ones. What the person moves, pins or dismisses SHALL go where they put it. The list SHALL be put in order again when the panel over the page closes, with another tab, group or search, when the person comes back to the page, and once nobody has touched the page for five minutes.

#### Scenario: The last answer
- **WHEN** the person answers the last question of the only work in its group that needed them
- **THEN** the row says how the work stands now, and the row and its group stay where they are

#### Scenario: Another tab
- **WHEN** the person then goes to the tab "Moving" and back to "All"
- **THEN** the row stands among the moving ones, and the groups with work that needs the person stand first
