## ADDED Requirements

### Requirement: Check Again Shows That It Looked
When the person presses "Check again" for the tidying plans, setup and Settings SHALL say beside it that T3 is being checked, for long enough to be seen also when the answer comes at once. Then they SHALL say when they last looked. What stood on the screen SHALL stay there meanwhile, but setup SHALL take no agreement to a plan until the new list is there. Where no plan can be picked, the line SHALL also say what came of it, and it SHALL stand above the button, so that nothing covers it on a phone. The time SHALL go on counting while the screen is open.

#### Scenario: Nothing new
- **WHEN** the step says "None of your plans can tidy yet", and the person presses "Check again" and T3 answers the same at once
- **THEN** the line beside the button says "Checking T3…" for a moment, then "Last checked just now" and that no plan can tidy yet

#### Scenario: A plan was added
- **WHEN** the person signs in to Claude in T3 and presses "Check again"
- **THEN** the card of the plan takes the place of that text as soon as T3 has answered

#### Scenario: T3 does not answer
- **WHEN** the person presses "Check again" and T3 does not answer
- **THEN** the screen says that the plans could not be read, and the line says "Last checked just now"
