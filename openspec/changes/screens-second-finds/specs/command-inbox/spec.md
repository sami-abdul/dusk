## ADDED Requirements

### Requirement: Settings Follows What Happens Elsewhere
While Settings is open it SHALL show tidying as it is now: a run that began or ended, a switch set in another window, and a plan picked elsewhere, without a reload and without a notice. A change the person is making on the page SHALL NOT be undone by it, and a read that fails SHALL leave the page as it is.

#### Scenario: Tidying runs while the page is open
- **WHEN** tidying runs on its schedule while Settings is open
- **THEN** each part shows that run and its time within a few seconds

#### Scenario: Two windows
- **WHEN** the person turns tidying off in one window while Settings is open in another
- **THEN** the other window shows it as off

## MODIFIED Requirements

### Requirement: Preference and Priority Learning Loop
The system SHALL keep what a person taught it as rules that hide matching cards or change how urgent they are, also for cards that come later. Settings SHALL show each rule as one sentence that says what happens to which cards, with the workspace it holds for and the reason the person gave, and SHALL NOT show the names of its fields. Each rule SHALL have a switch. A deleted rule SHALL come back as it was by Undo. Cards a rule hid SHALL come back when it is turned off or deleted, and the notice SHALL say how many did. Sign-ins and broken connections SHALL never be hidden by a rule, and Settings SHALL say so.

#### Scenario: Hiding a card with a reason suppresses similar noise
- **WHEN** the person presses Hide on a card, writes "Garden plan" and the reason "Not mine", and presses "Remember and hide"
- **THEN** the rule is stored, later cards that match go to Hidden, and Settings shows "Hide cards that mention “Garden plan”" with that reason

#### Scenario: A rule about how urgent a card is
- **WHEN** the person sets the cards of the thread "Checkout redesign" to Urgent and has it remembered
- **THEN** Settings shows "Show cards of “Checkout redesign” as Urgent"

#### Scenario: Deleted by mistake
- **WHEN** the person deletes a rule that hides three cards and presses Undo
- **THEN** the notice said that three cards are back, and after Undo the rule stands where it was and the three cards are hidden again
