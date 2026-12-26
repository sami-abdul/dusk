# due-tasks Specification

## Purpose
Which card a due task stands on, what the person's Done, Later, Hide and priority reach, and how due tasks follow their group.

## Requirements

### Requirement: One Card For Each Tracker And Group
The tasks of the person that are late or due today SHALL stand on one card for each tracker and each group. No card SHALL list tasks of two trackers or of two groups. Tasks that stand in no group SHALL stand on one card for each tracker, in no group. Each day SHALL have cards of its own.

#### Scenario: Two clients and two trackers
- **WHEN** 25 tasks of "Northwind" are due in Plane and two of "Acme" in Linear, and there is no settings file
- **THEN** "Northwind" shows one card from Plane with 25 tasks, "Acme" shows one from Linear with two, and "All" shows both

#### Scenario: Tasks in no group
- **WHEN** tasks of Linear and of Plane are due that stand in no group
- **THEN** "All" shows one card for each of the two trackers, and no group shows either

#### Scenario: A tracker that cannot be read
- **WHEN** Plane cannot be read and Linear can
- **THEN** the cards of Plane stay as they are until it answers, and those of Linear follow what it says

### Requirement: What The Person Does Reaches One Card
Done, Later, Hide and a priority on a card of due tasks SHALL reach only the tasks on it. A priority that is remembered and "Always hide" SHALL hold for the later cards of the same tracker in the same group, and for no other. Settings and the notice SHALL name that group. A rule from before the update SHALL reach what it reached before.

Which rules reach a task SHALL go by the group that the task is in now. A rule SHALL stay with the group that it was made for, also when the work of that group goes into another one, so that it never hides tasks that it was not made for. A card that a rule held back on a day that is over SHALL NOT come up when the rule goes, because its tasks are on the card of today.

#### Scenario: A priority for one client
- **WHEN** the person gives the card of Plane in "Northwind" a low priority
- **THEN** that card has it, also tomorrow, and the card of Plane in "Acme" keeps its own

#### Scenario: Always hide
- **WHEN** the person hides that card and presses "Always hide cards from Plane in Northwind"
- **THEN** the card of Plane in "Acme" stays open, and Settings lists the rule with "Northwind" in it

#### Scenario: A task goes to where such cards are hidden
- **WHEN** a due task goes from "Acme" to "Northwind", where cards from Plane are always hidden
- **THEN** it is hidden with those of "Northwind", and a task that goes the other way comes up in "Acme"

#### Scenario: A group with such a rule goes into another one
- **WHEN** cards from Plane are always hidden in "Acme", and the work of "Acme" goes into "Northwind"
- **THEN** the tasks that were in "Northwind" stay in view, and those of "Acme" come up beside them without an alert

#### Scenario: Such a rule goes after some days
- **WHEN** the person removes that rule on its third day
- **THEN** one card comes up, the one of today

### Requirement: What Was Closed Or Put Off Stays So
A task that the person closed, hid or put off with its card SHALL stay so for that day. What comes up after that SHALL come up on an open card without it. After each read there SHALL be one open card at most for each tracker, group and day. When one that was put off is back, what came up meanwhile SHALL stand on it too. A card that closed by itself, because nothing on it was due any more, SHALL open again once something is.

#### Scenario: A task falls due after Done
- **WHEN** the person closed the card of the day with 25 tasks and one more falls due
- **THEN** a card with that one comes up, and the 25 stay closed

#### Scenario: A card that was put off is back
- **WHEN** the person put a card off for an hour, one more task fell due meanwhile, and the hour is over
- **THEN** one open card lists them all

### Requirement: Due Tasks Follow Their Group
When a task goes to another group, it SHALL go to the card there at once, and SHALL stay open, closed, hidden or put off as it was. That SHALL alert nothing and SHALL mark nothing as new. No card SHALL show a task under a group that it has left. The same SHALL hold when a group goes into another one, and for the first start after an update that finds a card with tasks of several trackers or groups.

A task that is new since the groups were last looked for SHALL stand in the group of its tracker project, when all of that project stands in one group. Else it SHALL stand in no group until the next look.

#### Scenario: A new task
- **WHEN** a task that is due today is new in a project of "Northwind"
- **THEN** it is on the card of "Northwind" with the read that brings it, or on one of its own there when the person closed that card today

#### Scenario: A project moves
- **WHEN** a project with a due task goes from "Acme" to "Northwind", and both groups have an open card of that tracker
- **THEN** the task is on the card of "Northwind" and off the one of "Acme" with the next event, and no alert is sent

#### Scenario: The card there is closed
- **WHEN** such a project goes to "Northwind" and the person closed the card there today
- **THEN** a card with the moved tasks alone comes up in "Northwind"

#### Scenario: Closed tasks move
- **WHEN** the person closed the card of "Acme", and its project goes to "Northwind", where a card is open
- **THEN** the moved tasks stay closed and are not on the open card

#### Scenario: Into a hidden group
- **WHEN** a project with a due task goes to a hidden group
- **THEN** no list and no card names that task from then on, closed cards included

#### Scenario: The first start after the update
- **WHEN** the version before left one card for today with 25 tasks of "Northwind" and two of "Acme"
- **THEN** each group has its own card with its own tasks. Both are open if that card was open, closed if it was closed, and put off until the same time if it was put off
