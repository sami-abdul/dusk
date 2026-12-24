## MODIFIED Requirements

### Requirement: Open One
A press on a row SHALL choose it and show in the panel what needs the person there. It SHALL unfold nothing and move no line of the list. A small arrow at the start of a row SHALL unfold its tasks in place, and fold the one before without moving the pressed row. A row without an open task SHALL have no arrow, except while it is unfolded. A task SHALL show its key, title, state, its due day and whose it is, and SHALL open its own tool. A task that is done SHALL stand behind a line that counts these. A button at the end of a row SHALL say how many pull requests are open there and list them in the panel, and a second press on it SHALL go back to what needs the person, or to what the work is about when nothing does. A row without an open pull request SHALL have no button.

#### Scenario: A press on a row
- **WHEN** the person presses a workstream with forty pull requests in the middle of the list
- **THEN** the panel shows what needs them there, and every line of the list stays where it is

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
Beside the list a panel SHALL show the chosen workstream in parts, with a switch at its top: what needs the person, its pull requests, and what it is about. The first two SHALL have their number beside them. A part SHALL be in the switch only while something is in it, and the panel SHALL open on the first one. While a context that the person typed is not saved, it SHALL open on what the work is about. When the last thing that needed the person is gone, the panel SHALL say so and show the next part.

What needs the person SHALL be the open questions of its threads, as a number that leads to Needs you, then the reviews that wait on them and their late and due tasks, each in one line that opens it. The pull requests SHALL be all open ones, what needs something first: those that wait on the person, those that cannot go on, those that wait on others, and then the rest. Each SHALL say its title and number, how it stands, who else reviews it, when it last moved as far as a tool says that, and the task it is for, and SHALL open its page. Where the list has pull requests of several repositories, each SHALL name its own, with the owner where two of them have the same name. What it is about SHALL be its context, where it stands, what waits on others with their names, the next step, and where it lives.

Of a kind that has many entries the panel SHALL show the first few and a way to all of them, but every pull request SHALL be listed. From 1280 pixels the panel SHALL stand beside the list, and the person SHALL be able to pull its edge from 380 to 720 pixels, with the mouse or the arrow keys. The browser SHALL keep that width, and two presses on the edge SHALL bring the usual one back. Below 1280 pixels a press on a row, and a button, SHALL open the panel over the page. On a phone a press on a row SHALL open one page that begins with what needs the person and has the tasks with what the work is about, and the back gesture SHALL close it. A press on the name of a group SHALL show the group in the same panel: what it is about, and what belongs to none of its workstreams.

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
- **THEN** the panel says so with a way to Needs you, and names no thread

#### Scenario: The page opens
- **WHEN** the person opens Workstreams in a wide window
- **THEN** the first workstream that needs them is chosen, the panel shows what needs them there, and no row is unfolded

#### Scenario: A wider panel
- **WHEN** the person pulls the edge of the panel to the left and loads the page again
- **THEN** the panel has the width they gave it

## ADDED Requirements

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
