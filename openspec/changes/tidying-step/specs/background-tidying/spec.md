## ADDED Requirements

### Requirement: Setup And Settings Ask The Same Way
Settings, Automation & Rules SHALL ask for the tidying plan with the same sentence, cards, "Change model", sentence on what tidying sends, and button as setup's tidying step. The plan in use SHALL be picked and marked as in use. A change SHALL be saved only by the button, which names the plan, together with the T3 profile its list was read under. A plan in use that no card shows SHALL be named as missing in words, and stays until the person picks another. A list that could not be read again SHALL keep its cards and say so. When a change could not be saved, the note about it and its Retry SHALL stay in sight at the top of the window for as long as the person is below the place where it stands on the page.

#### Scenario: Another plan in Settings
- **WHEN** the person picks another plan's card in Settings
- **THEN** nothing changes until they press "Tidy with" that plan, and the sentence on what tidying sends is beside that button

#### Scenario: No plan yet
- **WHEN** no plan is recorded and the person opens Settings from the Needs You card
- **THEN** the cards are in view, none is picked, and the plan with the most room is marked Recommended

#### Scenario: Setting without a thinking level
- **WHEN** the plan in use was saved without a thinking level
- **THEN** its card says "Default effort" and stays picked, and opening Settings changes nothing

#### Scenario: Save that did not come through
- **WHEN** the person presses "Tidy with" a plan at the foot of the cards on a phone, and the save gets no answer and changed nothing
- **THEN** a note at the top of the window says so and offers Retry, and the plan is still picked with its button

#### Scenario: T3 uses another profile now
- **WHEN** the T3 folder names another profile while Settings is open and the person presses "Check again"
- **THEN** the plans of that profile are listed, a pick made from the old list is dropped, and nothing is saved

### Requirement: Plans T3 Has By Itself
T3 has a Codex and a Claude plan without any settings of the person's, and names them only in its own answer. Once the T3 on this computer is connected, Dusk SHALL list them like the plans the person named in T3, in a first setup too, with the name, models and state T3 reports. Tidying SHALL be able to run on them with the program and the sign-in folder T3 uses. A plan T3 has by itself whose program it cannot find SHALL NOT be listed. A plan the person named in T3 whose program it cannot find SHALL be listed with that reason. When T3's settings file is there and cannot be read, Dusk SHALL NOT assume such a plan, so tidying never runs on another account than T3 does. A list T3 did not send itself, such as the one from its files while T3 is offline, cannot name such a plan and SHALL NOT count against it: tidying the person picked it for stays on it. Nor SHALL such a list count against the model picked on a plan it does name.

#### Scenario: A T3 nobody changed
- **WHEN** a person who is signed in to Codex and changed nothing in T3 connects it and opens the tidying step
- **THEN** a "Codex" card shows the model that would run and the room T3 reports, and tidying can run on it

#### Scenario: Program not installed
- **WHEN** T3 cannot find Claude's program and the person never set Claude up there
- **THEN** no Claude card is shown

#### Scenario: Settings file not readable
- **WHEN** T3's settings file is there and holds no valid JSON
- **THEN** no plan runs from T3's default folders, and setup says that T3's settings file could not be read, not that there is no plan

#### Scenario: T3 offline after the pick
- **WHEN** the person picked the Codex plan T3 has by itself, T3 is offline, and its files name only another plan
- **THEN** the next pass uses Codex, nothing goes to the other plan, and Settings does not say that the picked plan is gone from T3

#### Scenario: Picked model missing while T3 is offline
- **WHEN** the person picked a model of "Studio Max", T3 is offline, and its files name that plan without that model
- **THEN** the next pass uses that model, and nothing goes to another plan or model

#### Scenario: Levels the program takes
- **WHEN** T3 lists "Ultrathink" for a Claude model, which it writes into the prompt and Claude Code does not take as a level
- **THEN** "Change model" does not offer it for tidying

### Requirement: Setup Consent Names The Picked Plan
The tidying step SHALL show the sentence on what tidying sends in its fixed foot, above the button that names the picked plan, so both are on screen whenever the button is pressed, and SHALL show the sentence once. Pressing the button SHALL store consent as the plan on screen and the T3 profile the scan read it under. Picking a card alone SHALL store nothing. Finishing setup SHALL record the pick only while that plan is still the saved plan and that profile is still the one on disk. Consent stored as a bare true or false SHALL count as none. When setup finishes without a pick, Dusk SHALL raise the Needs You card at once when a plan can be named, and the card SHALL name the Settings tab that holds the picker by the name that tab shows.

#### Scenario: Many plans
- **WHEN** T3 has ten plans and the person picks the last one
- **THEN** the button with the plan's name and the sentence are in the foot, without scrolling

#### Scenario: Profile replaced before finishing
- **WHEN** the T3 folder names another profile between the press and finishing setup
- **THEN** setup records no pick, and Needs You asks

#### Scenario: Consent for another plan
- **WHEN** a save arrives whose consent names another plan than the one stored
- **THEN** that consent counts for neither plan

#### Scenario: Setup finishes without a pick
- **WHEN** the person finishes setup with no plan agreed to
- **THEN** the pick card appears in Needs You right away and names Settings, then Automation & Rules

#### Scenario: Enter while the foot is off screen
- **WHEN** a plan is picked and the person presses Enter on the tidying step while the sentence or the button is not fully on screen, as in a short window at a high zoom
- **THEN** the foot scrolls into view, focus moves to the button, nothing is recorded, and the next Enter agrees

#### Scenario: Enter held down
- **WHEN** the person holds Enter on any setup step, with focus on the page or on its main button
- **THEN** setup moves one step at most, and on the tidying step with the foot off screen it only reveals the foot

#### Scenario: Second press right after the reveal
- **WHEN** the person presses Enter again within 600 ms of the tidying step bringing the plan into view
- **THEN** nothing is recorded and the step stays, while a click on the button in that time agrees

#### Scenario: Enter just after the pick
- **WHEN** the person picks a card on the tidying step and presses Enter 0, 20 or 60 ms later with focus on the page
- **THEN** nothing is recorded and the step stays, and a press a second later agrees

#### Scenario: Enter on the picked card
- **WHEN** the person clicks a card and presses Enter a second later, with focus still on that card
- **THEN** setup agrees to that plan as its button does, and a press within 600 ms of the pick records nothing

#### Scenario: Plan changed before the button
- **WHEN** the person picks another plan and presses Enter at once
- **THEN** nothing is recorded until the new plan has been on screen for 600 ms

#### Scenario: Refresh fails after a profile change
- **WHEN** the T3 folder names another profile and the next live catalog read fails
- **THEN** the model list comes from the new profile's files alone, never from the old profile's last answer

#### Scenario: The pick card's action
- **WHEN** the person opens the "Pick a plan for tidying" card
- **THEN** it offers a button that opens Settings on the plan picker, and says nothing about completing a sign-in

## MODIFIED Requirements

### Requirement: Quota and Health From T3
Dusk SHALL read each subscription's quota and health from the paired local T3: the provider's status and sign-in state, and the `usedPercent` of each `usageLimits` window in `server.getConfig`. The kit's usage readings SHALL be used only for a provider T3 gave no windows for. A subscription whose numbers Dusk cannot see SHALL NOT be called out of room, and when T3 says why it has no numbers, Dusk SHALL say so in plain words. While T3 does not answer, its last answer SHALL stand in for it, without the usage windows that have reset since, and the Needs You card SHALL NOT name how much was left then.

#### Scenario: Host without the kit
- **WHEN** T3 reports a signed-in provider with a weekly window at 40% used and the kit has no readings
- **THEN** the plan shows 60% left and can run tidying

#### Scenario: T3 cannot read usage
- **WHEN** T3 marks a provider as needing usage access
- **THEN** the plan says T3 needs usage access instead of "Quota unknown", and it can still be picked

#### Scenario: T3 offline since a plan ran out
- **WHEN** T3 said that a plan is out of room until 12:00 and does not answer any more
- **THEN** tidying uses another plan until 12:00, and after that the plan can run again

#### Scenario: No numbers at all
- **WHEN** neither T3 nor the kit gives numbers for any plan
- **THEN** setup lists the plans with that reason, marks none Recommended, and never says no subscription has room

### Requirement: Pick, Move On, Then Ask
Dusk SHALL pick no subscription for the person, and SHALL send no stored conversation to any subscription until the person has picked one. When the chosen subscription cannot serve, tidying SHALL use the next one with room for that pass. When none can serve, the fixed rules SHALL still run and Dusk SHALL raise one Needs You card, which closes once a subscription can serve again. An install with no subscription set SHALL NOT get one saved for it: Dusk SHALL raise one Needs You card that names the subscription with the most room and says tidying sends the text of waiting conversations to it, Settings SHALL list that subscription first, and until the person picks only the fixed rules SHALL run.

#### Scenario: Upgrade with no plan
- **WHEN** an install upgrades with no tidying subscription saved
- **THEN** nothing is saved, no model is asked, and one Needs You card names the subscription with the most room and says what tidying sends to it

#### Scenario: The person picks
- **WHEN** the person picks a subscription in Settings or setup
- **THEN** the pick card closes and the next pass may ask that subscription

#### Scenario: Chosen plan runs out
- **WHEN** the chosen subscription's window reaches 100%
- **THEN** the next pass uses another subscription with room and Settings says so

#### Scenario: Chosen plan turned off
- **WHEN** the person turns the chosen subscription off in T3
- **THEN** the next pass uses another subscription with room, and Settings says that the chosen one is turned off in T3

#### Scenario: No models named for the chosen plan
- **WHEN** the chosen plan is off or signed out in T3, and T3 then names no models for it
- **THEN** its card keeps the picked model and level, stays marked as in use, and says why it cannot run, and nothing says that the model is gone

#### Scenario: Nothing can serve
- **WHEN** every subscription is out of room or signed out
- **THEN** one Needs You card says tidying has no subscription, and it closes when one can serve again

#### Scenario: First plan appears later
- **WHEN** setup finished without a plan because T3 had none, and one appears in T3
- **THEN** the next pass raises the pick card and sends nothing

### Requirement: One Send Check Before Every Model Call
Every model call SHALL pass one check right before its process starts, after all preparation, and again before each batch. A call SHALL go out only when the plan is the person's current recorded pick, or a move from that pick to another of their plans, the pick was recorded under the T3 profile on disk now, the T3 folder is still this inbox's profile when read again after preparation, the run has not been stopped, and every conversation, card or check in the prompt is still stored and still waiting. Otherwise nothing SHALL start and the run SHALL end quietly with a plain reason. Setup SHALL record a pick only when the person pressed the tidying step's button while the plan's name and the sentence on what tidying sends were on screen. Wherever a plan is picked or offered, Dusk SHALL say that tidying sends open asks, failed checks and conversations that wait for the person, each message with its sender, channel, subject and day, to the plan picked, and to another of the person's plans when that one can't run.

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
- **WHEN** the scan finishes after the person moved on from the step that started it
- **THEN** the tidying step lists the plans, picks none, and records nothing until its button is pressed

#### Scenario: Card picked, button not pressed
- **WHEN** the person picks a plan's card and leaves setup without pressing the button
- **THEN** setup records no pick, and Needs You asks after setup

## REMOVED Requirements

### Requirement: Setup Consent Names What Was on Screen
**Reason**: The plan is no longer picked on the import step, and none is picked in advance.
**Migration**: "Setup Consent Names The Picked Plan" holds the same guards on the tidying step.
