## ADDED Requirements

### Requirement: The Plan Comes Before The Work
Setup SHALL show its screens in this order: the sample inbox, T3, the plan for tidying, the tools, the person's work, then alerts and phone. No screen after the plan SHALL open before the person picked a plan or went on without one where there was none to pick. The plans SHALL be read as soon as this device's T3 is connected, or once the person goes on without it.

#### Scenario: First run
- **WHEN** the person connects their T3 and goes on
- **THEN** the next screen asks for the plan, and the tools and the work come after it

#### Scenario: A later screen without a plan
- **WHEN** plans are listed, none is picked, and the person presses the marker of the tools, the work or the alerts
- **THEN** nothing opens and nothing is recorded

### Requirement: A Half Done Setup Continues On A Fitting Screen
A setup in progress SHALL open on the screen it was left on, also when a build with another order of screens saved it. One that was left on the screen of threads, which stood before the plan, SHALL open on the plan. A window that an earlier build left open SHALL still save its place and its choices, and setup SHALL open on the screen it saved.

#### Scenario: Left on the screen of threads
- **WHEN** an earlier build saved a setup on its third screen, the threads, and this build starts
- **THEN** setup opens on the plan, with nothing picked, and the choices made before are kept

#### Scenario: Left on the tools
- **WHEN** an earlier build saved a setup on the tools screen after the person agreed to a plan
- **THEN** setup opens on the tools screen, and that plan is still picked one screen back

#### Scenario: Left on the last screen
- **WHEN** an earlier build saved a setup on the alerts screen
- **THEN** setup opens on the alerts screen, and Back shows the person's work

#### Scenario: A window of an earlier build saves its place
- **WHEN** a window that an earlier build left open goes on to its fourth screen, the plan, and is then loaded again
- **THEN** setup opens on the plan, not past it
