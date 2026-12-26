## ADDED Requirements

### Requirement: Without T3 Setup Asks For No Plan
While no T3 is set up on the computer that Dusk runs on, setup SHALL leave out the screen that asks for the plan, because every plan is one of that T3. The count of steps, the marks of the steps, the main buttons, Back, the back gesture and the place on which setup continues SHALL go by the screens that are left. No screen SHALL say then that this device is not connected, and Dusk SHALL NOT look for plans. A connected computer elsewhere changes none of that.

#### Scenario: Going on without T3
- **WHEN** somebody without T3 goes on from the connect screen
- **THEN** the screen for the tools opens as step 3 of 5
- **AND** no screen after it warns that this device is not connected

#### Scenario: Back
- **WHEN** they go back from the screen for the tools, with its button, the back gesture or a mark
- **THEN** the connect screen opens
- **AND** the mark of a screen they have seen after it opens that screen, without asking for T3 again

#### Scenario: Another computer is connected
- **WHEN** a computer elsewhere is connected and no T3 is on this one
- **THEN** setup leaves out the screen for the plan all the same

#### Scenario: T3 comes while setup is open
- **WHEN** T3 is set up on this computer while the connect screen is open
- **THEN** the screen for the plan comes next, and the count says six steps
- **AND** on a later screen the person stays where they are, and the count and the marks have the screen for the plan again

#### Scenario: Setup was left on the screen for the plan
- **WHEN** a setup continues that was left there, and no T3 is on this computer
- **THEN** the connect screen opens

#### Scenario: T3 is there and closed
- **WHEN** T3 is set up on this computer and does not run
- **THEN** setup asks for the plan, and the screens after the connect screen say that this device is not connected

#### Scenario: T3 was connected and is gone
- **WHEN** a setup continues on a computer whose T3 was connected before and is not there any more
- **THEN** it has the screen for the plan and the same warning, because something that was there is missing

### Requirement: The Workstreams Step Without T3
While no T3 is set up on this computer, the Workstreams step SHALL NOT speak of a plan that is missing and SHALL NOT offer to pick one. When there is no work yet it SHALL name only the tools that can bring some, and no thread to start in T3. What it counts is the person's own work alone.

#### Scenario: Work from a tool
- **WHEN** the person connected Linear and has no T3
- **THEN** the step shows the work from there, and no sentence on a plan

#### Scenario: Nothing yet
- **WHEN** nothing is connected
- **THEN** the step says that work comes up once GitHub, Linear or Plane is connected
