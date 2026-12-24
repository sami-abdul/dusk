## ADDED Requirements

### Requirement: Workstreams In Their Groups
The Workstreams page SHALL list the found workstreams under the name of their group. Inside a group those that need the person SHALL come first, then moving ones, then those that wait on someone. Quiet ones SHALL be folded into one line with their count and names. Groups SHALL be ordered by the most pressing workstream in them. Pinned workstreams SHALL stand above all groups, with their group named beside them. What belongs to a group and to none of its workstreams SHALL be one short line with its numbers at the end of the group, and a press on it SHALL list it in the panel, newest first. That list SHALL open quickly with hundreds of entries, and SHALL have a search and a part each for tasks and pull requests once it is longer than a few lines. The page SHALL NOT show a T3 thread, a machine as a row, or a row called after a repository's address.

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
Each row SHALL say the workstream's name, its standing in a word and a mark, where it stands in one line, the next step when there is one, whom it waits on, and when it last moved. A row without a line from the server SHALL say how many tasks and pull requests are open, or that nothing is open. When a review waits on the person and on somebody else, the row SHALL say "Review by you" and name the other one behind it. Two names SHALL be written in full, and where it stands SHALL give way to them. Two people beside each other SHALL NOT have the same letters.

#### Scenario: It waits on a person
- **WHEN** a workstream waits on Theo Marchetti
- **THEN** its row says "Waits on Theo" with initials

#### Scenario: It waits on two people
- **WHEN** a workstream waits on Mira and on Marc
- **THEN** its row says "Waits on Mira and Marc" in full, and their two faces have different letters

#### Scenario: The person and somebody else
- **WHEN** a workstream has a pull request that asks the person for a review and another one that waits on Mira
- **THEN** its row says "Review by you" and then that it waits on Mira

#### Scenario: Nothing is known but when it moved
- **WHEN** a workstream has no place, no task and no pull request
- **THEN** its row says when it last moved, and its panel has no part about where it lives, only the way to add a repository or project

#### Scenario: Nothing to say
- **WHEN** the server has no line for a workstream with three open tasks
- **THEN** the row says that three tasks are open

### Requirement: Open One
A press on a row SHALL choose it and unfold its open tasks and pull requests in place, and fold the one before without moving the pressed row. A task SHALL show its key, title, state, whose it is, its due day, and the labels of its pull requests. The labels SHALL say "Review by you" and "Waits on <name>". Pull requests without a task SHALL have a list of their own. Every key, title and label SHALL open its own tool. A task that is done SHALL show only while a pull request of it is open, and the others behind a line that counts them.

#### Scenario: A review that waits on the person
- **WHEN** a task has a pull request that asks the person for a review
- **THEN** the task shows "Review by you" with the number of the pull request, and it opens that pull request

#### Scenario: A task that is late
- **WHEN** the due day of an open task has passed
- **THEN** the task says since when it is late, in words and in the colour of urgency

#### Scenario: Another one opens above
- **WHEN** an unfolded row stands above the row that the person presses
- **THEN** the pressed row stays where it is while the one above folds

#### Scenario: With the keyboard
- **WHEN** the person presses J, K or an arrow key
- **THEN** the next workstream is chosen and the panel is about it, and Enter unfolds it and folds it again

### Requirement: The Panel About A Workstream
Beside the list a panel SHALL say about the chosen workstream: its group, what it is about, where it stands, what waits on the person, what waits on others with their names, the next step, and where it lives. Open asks SHALL be a number that leads to Needs you. Of a kind that has many entries it SHALL show the first few and a way to all of them. From 1280 pixels the panel SHALL stand beside the list. Below that a button SHALL open it over the page. On a phone a press on a row SHALL open one page with the panel and the tasks, and the back gesture SHALL close it. A press on the name of a group SHALL show the group in the same panel: what it is about, and what belongs to none of its workstreams.

#### Scenario: A part of a shared project
- **WHEN** a workstream holds those tasks of a project that start with "Prices:"
- **THEN** the panel names the project under "Where it lives" and says which of its tasks belong here

#### Scenario: Fifteen projects
- **WHEN** a workstream holds fifteen projects of one tool
- **THEN** the panel shows the first three of them, and "Show all" lists the others

#### Scenario: Two open asks
- **WHEN** two asks of a workstream's threads are open in the Inbox
- **THEN** the panel says so with a way to Needs you, and names no thread

#### Scenario: The page opens
- **WHEN** the person opens Workstreams in a wide window
- **THEN** the first workstream that needs them is chosen, the panel is about it, and no row is unfolded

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
The page SHALL have tabs for all workstreams, those that need the person, moving ones and waiting ones, each with its count, and a search over names, groups, contexts, tasks, pull requests, people, repositories and projects. The group picked in the menu SHALL narrow the list and the counts. A search or a tab SHALL show matching quiet ones too. What a search finds among the tasks and pull requests that belong to no workstream SHALL stand under their group in one line, which names the first of them and opens the others. The search of the whole app SHALL find a workstream by its name, its group, what its row says, its context and the places it lives in.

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
