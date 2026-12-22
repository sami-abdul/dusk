## ADDED Requirements

### Requirement: Tidying Always Runs on a Subscription
Background tidying SHALL always be set to one T3 subscription, and Dusk SHALL offer no rules-only choice in setup, Settings or the API. On every pass the fixed rules SHALL run first, and the subscription SHALL be asked only about the cases the rules leave unclear. A stored rules-only choice SHALL load as no choice.

#### Scenario: Old rules-only record
- **WHEN** a setup record saved by an earlier build holds a rules-only choice
- **THEN** it loads with no maintenance choice, and the planner picks a subscription

#### Scenario: Rules run first
- **WHEN** a tidying pass runs
- **THEN** the fixed rules close what they can before any subscription is asked

### Requirement: Quota and Health From T3
Dusk SHALL read each subscription's quota and health from the paired local T3: the provider's status and sign-in state, and the `usedPercent` of each `usageLimits` window in `server.getConfig`. The kit's usage readings SHALL be used only for a provider T3 gave no windows for. A subscription whose numbers Dusk cannot see SHALL NOT be called out of room, and when T3 says why it has no numbers, Dusk SHALL say so in plain words.

#### Scenario: Host without the kit
- **WHEN** T3 reports a signed-in provider with a weekly window at 40% used and the kit has no readings
- **THEN** the plan shows 60% left and can run tidying

#### Scenario: T3 cannot read usage
- **WHEN** T3 marks a provider as needing usage access
- **THEN** the plan says T3 needs usage access instead of "Quota unknown", and it can still be picked

#### Scenario: No numbers at all
- **WHEN** neither T3 nor the kit gives numbers for any plan
- **THEN** setup still picks a plan and never says no subscription has room

### Requirement: Pick, Move On, Then Ask
Dusk SHALL preselect the subscription with the most room, and SHALL send no stored conversation to any subscription until the person has picked one. When the chosen subscription cannot serve, tidying SHALL use the next one with room for that pass. When none can serve, the fixed rules SHALL still run and Dusk SHALL raise one Needs You card, which closes once a subscription can serve again. An install with no subscription set SHALL NOT get one saved for it: Dusk SHALL raise one Needs You card that names the preselected subscription and says tidying sends the text of waiting conversations to it, Settings SHALL offer that subscription for one tap, and until the person picks only the fixed rules SHALL run.

#### Scenario: Upgrade with no plan
- **WHEN** an install upgrades with no tidying subscription saved
- **THEN** nothing is saved, no model is asked, and one Needs You card names the subscription with the most room and says what tidying sends to it

#### Scenario: The person picks
- **WHEN** the person picks a subscription in Settings or setup
- **THEN** the pick card closes and the next pass may ask that subscription

#### Scenario: Chosen plan runs out
- **WHEN** the chosen subscription's window reaches 100%
- **THEN** the next pass uses another subscription with room and Settings says so

#### Scenario: Nothing can serve
- **WHEN** every subscription is out of room or signed out
- **THEN** one Needs You card says tidying has no subscription, and it closes when one can serve again

### Requirement: Tidying Keeps to the Bound T3 Profile
While the T3 data folder belongs to another profile than the one this Dusk is bound to, or its profile cannot be read, the planner SHALL offer no subscription, no subscription's home or executable SHALL resolve for running, and a tidying pass SHALL ask no model. The check SHALL run again when the model is about to run, not only when the plan is picked. Settings SHALL show that tidying is paused with the same profile message Dusk shows elsewhere.

#### Scenario: Profile switched after the pick
- **WHEN** Dusk is bound to profile A, a plan is saved, and the T3 data folder now names profile B
- **THEN** a tidying pass runs only the fixed rules, no provider command starts, and Settings shows the profile message

### Requirement: One Send Check Before Every Model Call
Every model call SHALL pass one check right before its process starts, after all preparation, and again before each batch. A call SHALL go out only when the plan is the person's current recorded pick, or a move from that pick to another of their plans, the pick was recorded under the T3 profile on disk now, the T3 folder is still this inbox's profile when read again after preparation, the run has not been stopped, and every conversation, card or check in the prompt is still stored and still waiting. Otherwise nothing SHALL start and the run SHALL end quietly with a plain reason. Setup SHALL record a pick only when the person left the import step while the plan's name and the sentence on what tidying sends were on screen. Wherever a plan is picked or offered, Dusk SHALL say that tidying sends the text of waiting messages to the plan picked, and to another of the person's plans when that one can't run.

#### Scenario: Plan changed during a run
- **WHEN** the person picks another plan while a run is in progress
- **THEN** no later call of that run goes to the old plan, and the run says the plan changed

#### Scenario: Chat removed during a run
- **WHEN** WhatsApp is disconnected while a run has batches left
- **THEN** no later batch is sent

#### Scenario: Folder replaced while preparing
- **WHEN** the T3 folder is replaced by another profile's while a call prepares
- **THEN** no provider process starts

#### Scenario: Pick from another profile
- **WHEN** a plan was picked while the T3 folder named profile A and it now names profile B
- **THEN** the pick does not count until the folder names A again

#### Scenario: Plan arrives after the person left the import step
- **WHEN** the scan finishes after the person pressed Continue on the import step
- **THEN** setup records no pick, and Needs You asks after setup

### Requirement: Setup Consent Names What Was on Screen
The import step SHALL show the chosen plan's name and the sentence on what tidying sends in its fixed foot, beside the Import button, so both are on screen whenever the button is pressed, and SHALL show the sentence once. Pressing Import SHALL store consent as the plan on screen and the T3 profile the scan read it under. Finishing setup SHALL record the pick only while that plan is still the saved plan and that profile is still the one on disk. Consent stored as a bare true or false SHALL count as none. When setup finishes without a pick, Dusk SHALL raise the Needs You card at once, and the card SHALL name the Settings tab that holds the picker by the name that tab shows.

#### Scenario: Long project list
- **WHEN** the scan lists 30 projects and the person presses Import without scrolling
- **THEN** the plan's name and the sentence were in the foot beside the button

#### Scenario: Profile replaced before finishing
- **WHEN** the T3 folder names another profile between Import and finishing setup
- **THEN** setup records no pick, and Needs You asks

#### Scenario: Another window changed the plan
- **WHEN** one window agreed to plan A and another saved plan B before the first window's save went through
- **THEN** the consent counts for neither, and setup records no pick

#### Scenario: Setup finishes without a pick
- **WHEN** the person finishes setup with no plan agreed to
- **THEN** the pick card appears in Needs You right away and names Settings, then Automation & Rules

#### Scenario: Enter while the foot is off screen
- **WHEN** a plan is on offer and the person presses Enter on the import step while the sentence or the Import button is not fully on screen, as in a window 700 pixels wide where the whole page scrolls
- **THEN** the foot scrolls into view, focus moves to Import, nothing is recorded, and the next Enter imports

#### Scenario: Enter held down
- **WHEN** the person holds Enter on any setup step, with focus on the page or on its Continue or Import button
- **THEN** setup moves one step at most, and on step 3 with the foot off screen it only reveals the foot

#### Scenario: Second press right after the reveal
- **WHEN** the person presses Enter again within 600 ms of step 3 bringing the plan into view
- **THEN** nothing is recorded and the step stays, while a click on Import in that time imports

#### Scenario: Enter just after a slow scan shows the plan
- **WHEN** the scan finishes on step 3 and Enter comes 0, 20 or 60 ms after the plan renders
- **THEN** nothing is recorded and the step stays, and a press a second later imports

#### Scenario: Plan changed on step 3
- **WHEN** the person picks another plan on step 3 and presses Enter at once
- **THEN** nothing is recorded until the new plan has been on screen for 600 ms

#### Scenario: Refresh fails after a profile change
- **WHEN** the T3 folder names another profile and the next live catalog read fails
- **THEN** the model list comes from the new profile's files alone, never from the old profile's last answer

#### Scenario: The pick card's action
- **WHEN** the person opens the "Pick a plan for tidying" card
- **THEN** it offers a button that opens Settings on the plan picker, and says nothing about completing a sign-in

#### Scenario: Offer accepted after T3 changed profile
- **WHEN** Settings or the pick card offered a plan under T3 profile A, the folder now names profile B, and the person accepts the offer
- **THEN** the pick is refused with a plain message, nothing is saved under either profile, and Settings shows profile B's plans

#### Scenario: Plan changed from a page left open on another profile
- **WHEN** the person picked a plan on profile A, left Automation & Rules open, T3 moved to profile B, and the person picks a model, an effort or no plan from the old list
- **THEN** the change is refused, A's pick stays saved for when T3 returns to A, B has no pick, and the page drops A's list
