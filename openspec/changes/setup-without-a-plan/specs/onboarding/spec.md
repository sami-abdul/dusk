## MODIFIED Requirements

### Requirement: Tidying Has Its Own Step
Setup SHALL ask for the plan that runs tidying on its own step, right after the connect step. The step SHALL show the sentence "Dusk sorts your work and clears asks that no longer need you. Pick the plan that runs this." with the product's name, and one card per plan with its logo, its name, the model and effort that would run, and the room left in words and as a bar. With two or more plans listed, the first plan in the order tidying tries them SHALL be marked Recommended while it can run and its room is known. The plan tidying runs on now SHALL be marked as in use. The model and effort SHALL be changed behind "Change model" on the picked card.

#### Scenario: Nothing picked in advance
- **WHEN** the step opens in a run of setup in which no plan was agreed to, a replay of a finished setup included
- **THEN** no card is picked and the main button is off and says to pick a plan first

#### Scenario: Plan picked
- **WHEN** the person picks the card of the plan "Studio Max"
- **THEN** the main button turns on and reads "Tidy with Studio Max", and pressing it moves on

#### Scenario: Go on without a plan
- **WHEN** plans are listed and the main button does not say "Continue"
- **THEN** the foot SHALL also offer "Go on without a plan" with "You can pick one later in Settings." Tab reaches it and Enter or Space moves on once, clearing any draft pick and agreement
- **AND** the answer counts for later steps, a reload, another window and completion

#### Scenario: A plan runs already
- **WHEN** setup lists plans and tidying has one in use
- **THEN** the second button says "Keep the plan in use" with "Tidying stays on the plan it uses now." It leaves that plan alone

#### Scenario: No second button
- **WHEN** setup reads the list or offers "Continue" or "Pick a plan later"
- **THEN** the second button is absent

#### Scenario: No way past without picking
- **WHEN** plans are listed, nothing has been answered, and the person presses Enter outside a control, holds Enter or presses a later step's dash
- **THEN** the step stays and nothing is recorded

#### Scenario: Double-click on the button before it
- **WHEN** the person double-clicks the connect step's button, presses Enter twice there or holds it down
- **THEN** setup stops on the tidying step with nothing picked

#### Scenario: Back after agreeing
- **WHEN** the person agreed to a plan, goes on and comes back, by Back, a dash or a reload
- **THEN** that plan is picked, and picking another one needs the button again before any later step opens
