## ADDED Requirements

### Requirement: No T3 Is No Missing Plan
Tidying runs on a plan of T3 on the computer that Dusk runs on. While no T3 was ever set up there, that is no fault: no card, no alert, no notice and no page SHALL ask the person to pick a plan. Settings SHALL say in the place of the plans that they come from T3 on this computer, and that a plan on another computer cannot tidy here. When the person comes back to that window, the list SHALL be read again. As soon as T3 names a plan with room, tidying SHALL ask for the pick as it does for everybody.

#### Scenario: Settings without T3
- **WHEN** somebody without T3 opens the tidying settings
- **THEN** they say why there is no plan, and show no fault

#### Scenario: The page Workstreams without T3
- **WHEN** the fixed rules sorted the work because there is no T3
- **THEN** the page says nothing of a plan
- **AND** while it is empty, it asks for no thread in T3

#### Scenario: "Tidy now" without T3
- **WHEN** somebody without T3 presses "Tidy now"
- **THEN** the notice says what was tidied, and nothing of a plan

#### Scenario: T3 comes later
- **WHEN** T3 is connected on this computer after setup and has a plan with room
- **THEN** the card that asks for a plan appears

#### Scenario: T3 was here before
- **WHEN** this inbox belongs to a T3 that is gone from this computer
- **THEN** Dusk says that tidying is paused, and why
