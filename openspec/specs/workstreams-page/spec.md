# workstreams-page Specification

## Purpose
How a person finds a workstream, sees what needs an answer and replies from its panel.

## Requirements

### Requirement: Workstreams In Their Groups
The Workstreams page SHALL list the found workstreams under the name of their group. Inside a group those that need the person SHALL come first, then done ones, then moving ones, then those that wait on someone, and `next-needed` says which of them comes first by its day. Quiet ones SHALL be folded into one line with their count and names, except those that need the person on any day. Groups SHALL be ordered by the most pressing workstream in them. Pinned workstreams SHALL stand above all groups, with their group named beside them. What belongs to a group and to none of its workstreams SHALL be one short line with its numbers at the end of the group, and a press on it SHALL list it in the panel, newest first. That list SHALL open quickly with hundreds of entries, and SHALL have a search and a part each for tasks and pull requests once it is longer than a few lines. The page SHALL NOT show a T3 thread, a machine as a row, or a row called after a repository's address.

#### Scenario: A group with every kind
- **WHEN** a group has one workstream of each standing
- **THEN** three rows show in the order "Needs you", "Moving", "Waiting", and a line says "1 quiet" with its name

#### Scenario: A press on the quiet line
- **WHEN** the person presses the line of the quiet ones
- **THEN** their rows show below it, and a second press folds them again

#### Scenario: A pull request that belongs to no workstream for sure
- **WHEN** one task and one pull request belong to the group and to none of its workstreams
- **THEN** the last line of the group says "1 task and 1 pull request without a workstream", and a press lists both in the panel

#### Scenario: Hundreds that belong to no workstream
- **WHEN** 120 tasks and 125 pull requests belong to the group and to none of its workstreams
- **THEN** the line says "120 tasks and 125 pull requests without a workstream", the panel shows the newest of them first and more as the person scrolls, and a search in it finds one by its key, title or person

#### Scenario: A pinned one
- **WHEN** a workstream of the group "Lumen" is pinned
- **THEN** it stands on top under "Pinned" with "Lumen" beside its standing, and not under its group

### Requirement: A Row Says How It Stands
Each row SHALL say the workstream's name, its standing in a word and a mark, where it stands in one line, the next step when there is one, whom it waits on while it stands still for them, and when it last moved. A row without a line from the server SHALL say how many tasks and pull requests are open, or that nothing is open. Two names SHALL be written in full, and where it stands SHALL give way to them. Two people beside each other SHALL NOT have the same letters.

#### Scenario: It waits on a person
- **WHEN** a workstream waits on Theo Marchetti
- **THEN** its row says "Waits on Theo" with initials

#### Scenario: It waits on two people
- **WHEN** a workstream waits on Mira and on Marc
- **THEN** its row says "Waits on Mira and Marc" in full, and their two faces have different letters

#### Scenario: The person and somebody else
- **WHEN** a workstream has a pull request that asks the person for a review and another one that waits on Mira
- **THEN** its row says that it needs the person and names nobody, and its panel has Mira under "You wait for"

#### Scenario: Nothing is known but when it moved
- **WHEN** a workstream has no place, no task and no pull request
- **THEN** its row says when it last moved, and its panel has no part about where it lives, only the way to add a repository or project

#### Scenario: Nothing to say
- **WHEN** the server has no line for a workstream with three open tasks
- **THEN** the row says that three tasks are open

### Requirement: Open One
A press on a row SHALL choose it and show in the panel what needs the person there. It SHALL unfold nothing and move no line of the list. A small arrow at the start of a row SHALL unfold its tasks in place, and fold the one before without moving the pressed row. A row without an open task SHALL have no arrow, except while it is unfolded. A task SHALL show its key, title, state, its due day and whose it is, and SHALL open its own tool. A task that is done SHALL stand behind a line that counts these. A button at the end of a row SHALL say how many pull requests are open there and list them in the panel, and a second press on it SHALL go back to what needs the person, or to what the work is about when nothing does. A row without an open pull request SHALL have no button.

#### Scenario: A press on a row
- **WHEN** the person presses a workstream with forty pull requests in the middle of the list
- **THEN** the panel shows what needs them there, and every line of the list stays where it is

#### Scenario: A review that waits on the person
- **WHEN** a pull request asks the person for a review
- **THEN** the panel lists it under Needs you and the person can open the pull request there

#### Scenario: A task that is late
- **WHEN** the due day of an open task has passed
- **THEN** the task says since when it is late, in words and in the colour of urgency

#### Scenario: Another one opens above
- **WHEN** an unfolded row stands above the row whose arrow the person presses
- **THEN** the pressed row stays where it is while the one above folds

#### Scenario: Only finished tasks
- **WHEN** all tasks of a workstream are done
- **THEN** its row has no arrow, and its finished tasks stand in the panel under what it is about

#### Scenario: The last task is done while it is unfolded
- **WHEN** the last open task of an unfolded row is done, and the person then folds that row
- **THEN** the arrow is there until they fold it, goes with the fold, and the next key means that row

#### Scenario: With the keyboard
- **WHEN** the person presses J, K or an arrow key up or down
- **THEN** the next workstream is chosen and the panel is about it, Enter shows what needs the person there, → unfolds its tasks and ← folds them

### Requirement: The Panel About A Workstream
Beside the list a panel SHALL show the chosen workstream in parts, with a switch at its top: what needs the person, what is done, its pull requests, and what it is about. All but the last SHALL have their number beside them. A part SHALL be in the switch only while something is in it, and the panel SHALL open on the first one, or on what is done as `finished-work` and `next-needed` say. While a context that the person typed is not saved, it SHALL open on what the work is about. When the last thing that needed the person is gone, the panel SHALL say so and show the next part.

What needs the person SHALL be the open questions of its threads, which they answer right there, then the reviews that wait on them and their late and due tasks, each in one line that opens it. The pull requests SHALL be all open ones, what needs something first: those that wait on the person, those that cannot go on, those that wait on others, and then the rest. Each SHALL say its title and number, how it stands, who reviews it, when it last moved as far as a tool says that, and the task it is for, and SHALL open its page. Where the list has pull requests of several repositories, each SHALL name its own, with the owner where two of them have the same name. What it is about SHALL be its context, where it stands, what waits on others with their names, the next step, and where it lives.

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

#### Scenario: Undo after a context that was not saved
- **WHEN** a context could not be saved, the person dismissed that workstream, and now they take that back
- **THEN** the workstream is chosen again, and the panel opens on what the work is about, with what they typed in its field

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

### Requirement: The Person Says What It Is About
The person SHALL be able to write in their own words what a workstream or a group is about and what belongs to it, as plain text of up to 2,000 characters with its line breaks. It SHALL stand first in the panel under "Context". While it is empty, the panel SHALL show what a tool says about the work, and a way to add a context, with the hint what to write and that Dusk reads it when it sorts. It SHALL be saved when the person leaves the field, and when the field leaves the page, without a button. A text that could not be saved SHALL stay in the field, with the reason and a way to try again, also after the panel was closed or the page was loaded again. When another window changed the text meanwhile, the page SHALL show both and SHALL save neither over the other until the person picks one.

#### Scenario: The first words
- **WHEN** the person opens a workstream without a context, writes two lines and presses somewhere else
- **THEN** both lines stand in the panel under "Context", the field says that they are saved, and the page says that it sorts again without moving a row

#### Scenario: Dusk does not answer
- **WHEN** the person leaves the field and the text cannot be saved
- **THEN** the text stays in the field, a line says why, and "Save it" tries again

#### Scenario: Two windows
- **WHEN** the person wrote in one window what another window has changed since they began
- **THEN** the page shows the text of the other window beside theirs and offers "Keep mine" and "Take the other one"

#### Scenario: A context is found
- **WHEN** the words of a search stand only in the context of a workstream
- **THEN** its row shows, with the part of the context that holds them

### Requirement: Put The Work In Order
The person SHALL be able to rename, pin and merge a workstream, move it to another or a new group, rename and hide a group, and move a repository or project to another workstream or make it one of its own. Each SHALL be in a menu behind three dots. On a computer a right-click, a key and, for moves, dragging SHALL do the same, and on a phone the menu SHALL also open while a finger rests on the row. A change SHALL show at once, and a refused one SHALL go back and say why. A note SHALL offer Undo, and a key SHALL take back the last change. After a change the next key SHALL mean the workstream that was changed, wherever it stands now, and after an undo the one that is back. Wherever the names of workstreams stand alone, as in the lists to move and to merge, each SHALL have its group beside it.

#### Scenario: Merge
- **WHEN** the person merges "Price list" into "Online shop"
- **THEN** "Price list" leaves the list, its repositories, tasks and pull requests stand under "Online shop", and a note offers Undo

#### Scenario: Two with the same name
- **WHEN** two groups each have a workstream called "Security" and the person looks for one to merge into
- **THEN** both stand in the list with the name of their group beside them

#### Scenario: Undo a merge
- **WHEN** the person presses Undo in that note
- **THEN** both workstreams stand as they did before

#### Scenario: A new group
- **WHEN** the person moves a workstream and types the name of a group that is not there
- **THEN** the group is made with the workstream in it

#### Scenario: The found name again
- **WHEN** the person renames a workstream that they had named before and leaves the field empty
- **THEN** it has the name again that Dusk found

#### Scenario: A repository of its own
- **WHEN** the person makes a repository a workstream of its own
- **THEN** it stands in the list and its name can be typed at once

#### Scenario: A workstream onto a group
- **WHEN** the person drags a row onto another group and lets go
- **THEN** that group is marked while the mouse is over it, the workstream stands in it, and the note offers Undo, while its own group and the pinned ones take nothing

#### Scenario: A repository onto a workstream
- **WHEN** the person drags a repository from the panel onto the row of another workstream and lets go
- **THEN** it belongs to that one, the panel names it no longer, and the list does not move under the mouse

#### Scenario: A project that several use
- **WHEN** the person opens the menu of a project that other workstreams use too
- **THEN** the menu says that it belongs to one alone once it is moved

#### Scenario: One to add
- **WHEN** the person adds a repository to a workstream that has none
- **THEN** the list to pick from says which workstream each one belongs to now, those of the same group first

#### Scenario: With the keyboard alone
- **WHEN** the person pins the workstream with the focus, which goes to the top by that, and presses the same key again
- **THEN** the pin comes off that one again

#### Scenario: The server refuses
- **WHEN** a change is refused or Dusk does not answer
- **THEN** the list is as it was before the change and a note says what went wrong

### Requirement: Dismiss A Workstream
The person SHALL be able to dismiss a workstream for one of three reasons. "Out of date" SHALL take it out of the list. "Duplicate" SHALL ask which one it belongs to and put everything there. "Wrong" SHALL take it apart. Each SHALL say before the press what it does. A dismissed workstream SHALL leave the list, the counts and the search, and the next row SHALL be chosen. The note after it SHALL say that its threads go on and their asks still come up, and offer Undo. The foot of the page SHALL list the dismissed ones, the last one first, each with its name, group, reason and day and a way to bring it back. One that came back by itself, because the person wrote in it again, SHALL be said once.

#### Scenario: Through thirty rows by keyboard
- **WHEN** the person presses D and picks a reason
- **THEN** the row leaves, the next one is chosen, and D opens the reasons for that one

#### Scenario: A duplicate, weeks later
- **WHEN** the person opens the list of dismissed ones and brings back a duplicate
- **THEN** it stands in the list again with what belonged to it

#### Scenario: The last one of a group
- **WHEN** the person dismisses the only workstream of a group in which nothing else is open
- **THEN** the group leaves the list as an empty group does, and its dismissed one stands at the foot

#### Scenario: Out of date, and then there is news
- **WHEN** the person writes in a thread of a workstream that they had dismissed as out of date
- **THEN** it stands in the list again, and the page says once that it is back and why

### Requirement: Hidden Work Goes On
The workstreams of a hidden group SHALL NOT show in the list, the counts or the search. The foot of the page SHALL list the hidden groups, each with a way to show it again. Hiding SHALL NOT stop the work or its reading. A hidden group SHALL leave the other screens too, and the page SHALL say so when the person hides it.

#### Scenario: A group is hidden in Settings
- **WHEN** the person hides a group in Settings
- **THEN** its workstreams leave the page at once, and the foot of the page has the way back

#### Scenario: Every group is hidden
- **WHEN** the person hides the last group
- **THEN** the page still opens, says that every group is hidden, and lists them at its foot

### Requirement: Where The List Comes From
The page SHALL say above the list, and only then, that no plan sorted it and why, that the last sort failed, that the threads of a machine have not arrived, or that a tool waits for a new sign-in. Each line SHALL offer the step that helps, where there is one, and SHALL show all of its words however long the list is. While the list is being sorted, the bar above it SHALL say so where nothing moves by it. With a tool connected, the page SHALL say when the tools were last read, and offer to read them now. Things that came since the last sort SHALL be counted at the foot with a way to sort them.

#### Scenario: Without a plan
- **WHEN** no plan is picked
- **THEN** a line says why the list is sorted by rules, and leads to the plans

#### Scenario: A long list on a phone
- **WHEN** a line above the list takes three rows of text, and the list is longer than the screen
- **THEN** the line is as high as its text, and the list scrolls with it

#### Scenario: Sorting again
- **WHEN** a look begins while the person reads the list
- **THEN** the bar above it says "Sorting", and no row moves

#### Scenario: The server does not answer
- **WHEN** Dusk cannot be reached while the list is open
- **THEN** the list stays as it was last read, and the line on top of the page says why

#### Scenario: First look
- **WHEN** Dusk looks for the first time and has no list yet
- **THEN** the page says what it reads, and shows places for rows to come

#### Scenario: Nothing found
- **WHEN** a look ended and found no work
- **THEN** the page says how work gets here, and offers to connect a tool when none is connected

#### Scenario: Nothing is connected
- **WHEN** no machine and no tool is there yet, so nothing was looked for
- **THEN** the page says how work gets here, with a way to connect a tool and one to look now

#### Scenario: Tasks that a tool did not send whole
- **WHEN** three open issues of Linear came without something the page needs
- **THEN** a line says that three are missing here, and that they are in Linear

### Requirement: Find And Narrow
The page SHALL have tabs for all workstreams, those that need the person, done ones, moving ones and waiting ones, each with its count, and a search over names, groups, contexts, tasks, pull requests, people, repositories and projects. The group picked in the menu SHALL narrow the list and the counts. A search or a tab SHALL show matching quiet ones too. What a search finds among the tasks and pull requests that belong to no workstream SHALL stand under their group in one line, which names the first of them and opens the others. The search of the whole app SHALL find a workstream by its name, its group, what its row says, its context and the places it lives in.

#### Scenario: Search for a person
- **WHEN** the person types "mira"
- **THEN** the workstreams that wait on Mira or hold a task of Mira's show, whatever their standing

#### Scenario: The match is a task
- **WHEN** the words stand only in the title of a task
- **THEN** the row of its workstream names that task in place of the next step

#### Scenario: The match belongs to no workstream
- **WHEN** the words stand only in a pull request that belongs to a group and to none of its workstreams
- **THEN** the group shows one line that names it, and a press opens the panel of the group with the same search

#### Scenario: From another screen
- **WHEN** the person types "invoices" into the search of the app while a card is open, and picks a workstream
- **THEN** each one found has its group beside it, and the page opens with the picked one chosen, also when the page showed another group or a list from before that one was found

#### Scenario: No match
- **WHEN** nothing matches
- **THEN** the page says so and offers to clear the search

### Requirement: Names And Bubbles
Whoever is known only by a login SHALL be called by it with its first letter big, the same on every screen. A bubble with the whole text SHALL come up over a name, a title or a sentence only while some of it is cut off.

#### Scenario: Only a login is known
- **WHEN** a review waits on "quietbear42", and no tool says who that is
- **THEN** the page calls them "Quietbear42"

#### Scenario: A short name
- **WHEN** the mouse rests on the name of a workstream that is there in full
- **THEN** no bubble comes up

### Requirement: People In A Search
Where the words of a search hold the start of somebody's name, the row of a workstream in which something waits on them SHALL say what that is, with their name before it: best a thing that has the other words too. Where no such thing has them, and the row shows all of the words already, it SHALL stay as it is. A pull request SHALL be found by the name that the page gives to whoever reviews it.

#### Scenario: Somebody and a thing
- **WHEN** the person types "theo checkout", and a workstream has a return policy and a checkout that wait on Theo
- **THEN** its row names the checkout, with Theo's name before it

#### Scenario: A word that begins a name too
- **WHEN** the person types "the checkout", the next step of a row is "Review the checkout", and only a return policy waits on Theo there
- **THEN** the row keeps its next step

#### Scenario: A name that GitHub does not have
- **WHEN** GitHub has a reviewer only by a login, the page calls them Theo, and the person searches for "theo" in what belongs to no workstream
- **THEN** the pull request that waits on their review is found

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
