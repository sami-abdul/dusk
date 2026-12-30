## MODIFIED Requirements

### Requirement: Tidying Has Its Own Step
Setup SHALL ask for the plan that runs tidying on its own step, right after the connect step. The step SHALL show the sentence "Dusk sorts your work and clears asks that no longer need you. Pick the plan that runs this." with the product's name, and one card per plan with its logo, its name, the model and effort that would run, and the room left in words and as a bar. With two or more plans listed, the first fixed-price plan in the order tidying tries them SHALL be marked Recommended while it can run and its room is known. A plan that may charge by use SHALL never be recommended. The plan tidying runs on now SHALL be marked as in use. The model and effort SHALL be changed behind "Change model" on the picked card.

#### Scenario: Nothing picked in advance
- **WHEN** the step opens in a run of setup in which no plan was agreed to, a replay of a finished setup included
- **THEN** no card is picked and the main button is off and says to pick a plan first

#### Scenario: Plan picked
- **WHEN** the person picks the card of the plan "Studio Max"
- **THEN** the main button turns on and reads "Tidy with Studio Max", and pressing it moves on

#### Scenario: Go on without a plan
- **WHEN** plans are listed, setup knows of no current plan and the main button does not say "Continue"
- **THEN** the foot SHALL also offer "Go on without a plan" with "You can pick one later in Settings." Tab reaches it and Enter or Space moves on once, clearing any draft pick and agreement
- **AND** the answer counts for later steps, a reload, another window and completion

#### Scenario: A plan runs already
- **WHEN** the latest successful scan lists plans and confirms tidying has one in use
- **THEN** the second button says "Keep the plan in use" with "Tidying goes on as it does now." It clears the draft pick and agreement without recording a refusal or changing the plan in use

#### Scenario: Another window saves a draft
- **WHEN** another window agrees to a plan without finishing setup
- **THEN** setup SHALL read the plans again before offering either quiet answer. If none is in use it SHALL offer "Go on without a plan"

#### Scenario: A refusal conflicts with keeping a plan
- **WHEN** the person chose "Keep the plan in use" and a later step receives a refusal saved in another window
- **THEN** setup SHALL return to the tidying step for a fresh answer before finishing

#### Scenario: No second button
- **WHEN** setup reads the list, the read fails or setup offers "Continue" or "Pick a plan later"
- **THEN** the second button is absent. After a failed read, "Check again" remains available

#### Scenario: No way past without picking
- **WHEN** plans are listed, nothing has been answered, and the person presses Enter outside a control, holds Enter or presses a later step's dash
- **THEN** the step stays and nothing is recorded

#### Scenario: Double-click on the button before it
- **WHEN** the person double-clicks the connect step's button, presses Enter twice there or holds it down
- **THEN** setup stops on the tidying step with nothing picked

#### Scenario: Back after agreeing
- **WHEN** the person agreed to a plan, goes on and comes back, by Back, a dash or a reload
- **THEN** that plan is picked, and picking another one needs the button again before any later step opens

### Requirement: Earlier Setups Fit The New Steps
A setup in progress that a build with five screens saved past the import step SHALL resume on the tidying step, once, with its other choices kept and without the plan that build had picked for the person. A finished or skipped setup SHALL stay finished or skipped and SHALL NOT open again on its own. A new run of a finished setup SHALL start without the earlier agreement to a plan, and the plan in use SHALL stay in force until the person finishes setup with another plan or an explicit choice to go without one.

#### Scenario: Left on the tools screen
- **WHEN** a build with five screens saved a setup on its fourth screen, the tools screen, and this build starts
- **THEN** setup opens on the tidying step with the quiet hours and alerts the person chose, and no plan is picked

#### Scenario: Finished before
- **WHEN** setup was finished on an earlier build and this build starts
- **THEN** the inbox opens, not setup

### Requirement: Six-Screen First Run
On a new install Dusk SHALL show six screens in this order: sample inbox, connect T3, the plan for tidying, connectors, the operator's workstreams, then alerts and phone. Without T3 on this computer it SHALL leave out the screen for the plan, as "Without T3 Setup Asks For No Plan" says. The operator SHALL be able to go back, skip setup and finish later. Progress SHALL be stored on the server, so it survives a reload and a server restart and a phone sees the same state as a desktop. Choices SHALL stay a draft until the last screen commits them, except what counts at once: a machine or a tool that is connected, the choice for alerts in this browser, and what the operator changes in the list of workstreams. A write from a window holding an older version SHALL be refused.

#### Scenario: Interrupted setup
- **WHEN** the operator reloads the page on the third screen
- **THEN** onboarding opens on the third screen with the earlier choices kept

#### Scenario: Skipping setup
- **WHEN** the operator skips setup or presses Escape
- **THEN** the draft is not committed. Dusk drops the draft plan and agreement but remembers an explicit choice to go without a plan for reminders

#### Scenario: Existing install
- **WHEN** an install that already has synced cards upgrades
- **THEN** onboarding does not open by itself, and the operator can start it from Settings

#### Scenario: Replay from Settings
- **WHEN** the operator runs setup again from Settings
- **THEN** it starts on the first screen and saves nothing it is shown
