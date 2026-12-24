## ADDED Requirements

### Requirement: Tidy Now Is Always at Hand
"Tidy now" SHALL stand in the sidebar over its full width, above the icons at its foot, and at the top of Settings. Where the page has no sidebar, as on a phone, it SHALL be an icon among those at the top, with its name for a screen reader and on hover. Below 380 pixels it MAY be left out while the page reconnects, because no run starts then. Every one of these buttons SHALL start the same run and lead to the same notice, and SHALL say "Tidying…" while tidying runs, whoever started it.

#### Scenario: Press in the sidebar
- **WHEN** the person presses "Tidy now" in the sidebar while the Inbox is open
- **THEN** the button says "Tidying…", all parts that are turned on run, and a notice says what came of it

#### Scenario: Settings is open next to the sidebar
- **WHEN** the person presses "Tidy now" in the sidebar while Settings shows the list of runs
- **THEN** the button in Settings says "Tidying…" too, and the list has the new runs afterwards

#### Scenario: On a phone
- **WHEN** the page is as narrow as a phone
- **THEN** "Tidy now" is an icon at the top, next to the recent activity

### Requirement: One Run of Everything at a Time
Dusk SHALL start no run of everything while tidying runs, whether that was started in this window, in another one or by itself. A page that is open SHALL show within two seconds that tidying runs, and that it has ended.

#### Scenario: Press in a second window
- **WHEN** tidying runs and "Tidy now" is pressed in another window that does not know of it yet
- **THEN** no part runs a second time, and the notice there says that tidying runs already

### Requirement: The Notice Says What Came of a Press
After a press on "Tidy now" one notice SHALL say how many cards were closed, with "Undo", and what else was done. When nothing was done it SHALL say so. "Undo" SHALL put back the cards that this run closed and that nobody has changed since, and the next runs SHALL leave these open. When a part fails, the notice SHALL say so and SHALL still name what was closed, with "Undo".

#### Scenario: Cards were closed
- **WHEN** a run closes three old asks
- **THEN** the notice says "3 cards closed" with "Undo", and after "Undo" all three are open and stay so in the next run

#### Scenario: Nothing to do
- **WHEN** a run with a plan finds nothing
- **THEN** the notice says "Nothing to tidy"

#### Scenario: One part fails
- **WHEN** a run closes two old asks and the plan then gives no answer
- **THEN** the notice says "2 cards closed" with "Undo", and why the rest did not work

### Requirement: The Notice Leads to What Is Missing
When tidying has no plan, is off, is paused, has no plan with room, or has every part turned off, the press SHALL still do what needs no plan, and the notice SHALL say what is missing. A button on it SHALL open Settings at the place where the person changes that.

#### Scenario: No plan is picked
- **WHEN** no plan is picked and "Tidy now" is pressed
- **THEN** the notice says that tidying has no plan yet, and its button opens Settings at the plans

#### Scenario: Tidying is off
- **WHEN** tidying is off and "Tidy now" is pressed
- **THEN** the notice says that tidying is off, and its button opens Settings at the switch
