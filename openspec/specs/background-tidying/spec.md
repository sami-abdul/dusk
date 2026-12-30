# background-tidying Specification

## Purpose
How Dusk puts the inbox in order in the background: fixed rules first, and one of the person's own T3 plans only for unclear cases, after the person picked it.

## Requirements

### Requirement: Tidying Runs the Fixed Rules First
On every pass Dusk SHALL run the fixed rules first. Setup SHALL let the person go on without a plan. Until the person picks a plan, tidying SHALL run only the fixed rules. After a pick, tidying SHALL ask a plan only about cases the rules leave unclear. A rules-only choice from an earlier build SHALL count as no choice, not an explicit refusal.

#### Scenario: Old rules-only record
- **WHEN** a setup record saved by an earlier build holds a rules-only choice
- **THEN** Dusk loads no pick from that record and asks the person to choose when a plan is available

#### Scenario: Rules run first
- **WHEN** a tidying pass runs
- **THEN** the fixed rules close what they can before any subscription is asked

### Requirement: Quota and Health From T3
Dusk SHALL read each subscription's quota and health from the paired local T3: the provider's status and sign-in state, and the `usedPercent` of each `usageLimits` window in `server.getConfig`. The kit's usage readings SHALL be used only for a provider T3 gave no windows for. A subscription whose numbers Dusk cannot see SHALL NOT be called out of room, and when T3 says why it has no numbers, Dusk SHALL say so in plain words. While T3 does not answer, its last answer SHALL stand in for it, keeping the price those windows established but dropping stale usage readings, and the Needs You card SHALL NOT name how much was left then.

#### Scenario: Host without the kit
- **WHEN** T3 reports a signed-in provider with a weekly window at 40% used and the kit has no readings
- **THEN** the plan shows 60% left and can run tidying

#### Scenario: T3 cannot read usage
- **WHEN** T3 marks a provider as needing usage access
- **THEN** the plan says T3 needs usage access instead of "Quota unknown", and it can still be picked

#### Scenario: T3 offline since a plan ran out
- **WHEN** T3 said that the picked plan is out of room until 12:00 and a fixed-price plan has room, then stops answering
- **THEN** tidying uses the fixed-price plan until 12:00, and after that the plan can run again

#### Scenario: No numbers at all
- **WHEN** neither T3 nor the kit gives numbers for any plan
- **THEN** setup lists the plans with that reason, marks none Recommended, and never says no subscription has room

### Requirement: Pick, Move On, Then Ask
Dusk SHALL pick no subscription for the person, and SHALL send no stored conversation to any subscription until the person has picked one. When the chosen subscription cannot serve, tidying SHALL use the next fixed-price plan with room for that pass. When neither the pick nor a fixed-price replacement can serve, the fixed rules SHALL still run. Once T3 finishes checking, Dusk SHALL raise one Needs You card, which closes when the pick or a fixed-price replacement can serve again. When nobody has picked a plan, Dusk SHALL save nothing and run only the fixed rules. Unless the person has explicitly declined a plan, Dusk SHALL ask for a choice as follows. If a fixed-price plan can run, the pick card SHALL name the first such plan in Settings and say tidying sends the text of waiting conversations to it. When only plans that may charge by use can run, Dusk SHALL explain why it waits for a pick instead of suggesting one.

Dusk SHALL treat a plan as fixed-price only when its sign-in says so or, if unclear, a session or weekly limit covers the whole plan. A sign-in billed by use SHALL override any limit. Setup and Settings SHALL list runnable fixed-price plans before other runnable plans, mark only fixed-price plans as Recommended and label only checked plans without fixed-price evidence "May be billed by use". When T3 says nothing about a runnable plan and the kit has no reading, Dusk SHALL leave its price unknown, never switch to it and explain the missing information if the picked plan fails. If no fixed-price plan can run and the person has neither picked nor declined a plan, Dusk SHALL ask for a first pick without a suggestion.

Dusk SHALL treat a custom destination as billed by use even on a subscription, and an unverified destination or sign-in as unknown. Before each send after an automatic move, Dusk SHALL check the replacement against the last list from T3 and stop if it no longer qualifies. A manual pick still runs while T3 starts.

#### Scenario: Explicitly going on without a plan
- **WHEN** the person chooses "Go on without a plan" and finishes setup
- **THEN** Dusk SHALL clear any plan now in use for this profile, including one saved by a finish whose reply was lost. It SHALL ask no model and show no plan request, including after restart or a scheduled run. Settings still offers the plans

#### Scenario: Skip after going on without a plan
- **WHEN** the person chooses "Go on without a plan" and skips a later step
- **THEN** Dusk SHALL remember the refusal and show no plan request, including after a scheduled run and restart

#### Scenario: Tidying after an explicit no
- **WHEN** the person declines a plan and presses "Tidy now" while T3 checks a plan or offers only one that may charge by use
- **THEN** Dusk SHALL close any open plan request and raise neither "Pick a plan for tidying" nor "Give tidying a plan". It SHALL say "Tidying has no plan yet" and "It can find more once you pick one."

#### Scenario: Only a plan billed by use is left
- **WHEN** the picked plan runs out and the remaining plan may charge by use
- **THEN** the fixed rules still run, no plan receives a question and Give tidying a plan explains why Dusk waits for a pick
- **AND** the card closes when a fixed-price plan can run again

#### Scenario: Picked by hand
- **WHEN** the person picks a plan billed by use
- **THEN** tidying uses it while it can and may move only to a fixed-price plan if it fails

#### Scenario: T3 is still checking
- **WHEN** T3 has yet to check the only alternative
- **THEN** tidying waits without raising a card

#### Scenario: Upgrade with no plan
- **WHEN** an install upgrades with no tidying subscription saved and a fixed-price plan available
- **THEN** nothing is saved, no model is asked, and one Needs You card names the first available fixed-price plan and says what tidying sends to it

#### Scenario: The person picks
- **WHEN** the person picks a subscription in Settings or setup
- **THEN** the pick card closes and the next pass may ask that subscription

#### Scenario: Chosen plan runs out
- **WHEN** the chosen subscription's window reaches 100%
- **THEN** the next pass uses another fixed-price plan with room and Settings says so

#### Scenario: Chosen plan turned off
- **WHEN** the person turns the chosen subscription off in T3
- **THEN** the next pass uses another fixed-price plan with room, and Settings says that the chosen one is turned off in T3

#### Scenario: No models named for the chosen plan
- **WHEN** the chosen plan is off or signed out in T3, and T3 then names no models for it
- **THEN** its card keeps the picked model and level, stays marked as in use, and says why it cannot run, and nothing says that the model is gone

#### Scenario: Nothing can serve
- **WHEN** every subscription is out of room or signed out
- **THEN** one Needs You card says that none of the plans can tidy right now, with the reason for each, and it closes when one can serve again

#### Scenario: First plan appears later
- **WHEN** setup finished without a plan because T3 had none, and a fixed-price plan appears in T3
- **THEN** the next pass raises the pick card and sends nothing

### Requirement: Tidying Keeps to the Bound T3 Profile
While the T3 data folder belongs to another profile than the one this Dusk is bound to, or its profile cannot be read, the planner SHALL offer no subscription, no subscription's home or executable SHALL resolve for running, and a tidying pass SHALL ask no model. The check SHALL run again when the model is about to run, not only when the plan is picked. Settings SHALL show that tidying is paused with the same profile message Dusk shows elsewhere.

#### Scenario: Profile switched after the pick
- **WHEN** Dusk is bound to profile A, a plan is saved, and the T3 data folder now names profile B
- **THEN** a tidying pass runs only the fixed rules, no provider command starts, and Settings shows the profile message

### Requirement: One Send Check Before Every Model Call
Every model call SHALL pass one check right before its process starts, after all preparation, and again before each batch. A call SHALL go out only when the plan is the person's current recorded pick, or a move from that pick to another of their plans known to have a fixed price, the pick was recorded under the T3 profile on disk now, the T3 folder is still this inbox's profile when read again after preparation, the run has not been stopped, and every conversation, card or check in the prompt is still stored and still waiting. Otherwise nothing SHALL start and the run SHALL end quietly with a plain reason. Setup SHALL record a pick only when the person pressed the tidying step's button while the plan's name and the sentence on what tidying sends were on screen. Wherever a plan is picked or offered, Dusk SHALL say that tidying sends open asks, failed checks and conversations that wait for the person, each message with its sender, channel, subject and day, to the plan picked. It SHALL say that only a fixed-price plan can take its place.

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
- **WHEN** the person picks a plan's card and leaves setup without pressing either button
- **THEN** setup records no pick. Only an explicit choice to go without a plan silences the reminder

#### Scenario: What the person reads before picking a plan
- **WHEN** setup, Settings or the Needs You card offers a plan
- **THEN** the disclosure says "When it can't run, another of your plans gets them, but only one with a fixed price."
- **AND** an existing card shows the same sentence after upgrade without reopening a closed card

### Requirement: Setup And Settings Ask The Same Way
Settings, General SHALL ask for the tidying plan with the same sentence, cards, "Change model", sentence on what tidying sends, and button as setup's tidying step. The plan in use SHALL be picked and marked as in use. A change SHALL be saved only by the button, which names the plan, together with the T3 profile its list was read under. A plan in use that no card shows SHALL be named as missing in words, and stays until the person picks another. A list that could not be read again SHALL keep its cards and say so. When a change could not be saved, the note about it and its Retry SHALL stay in sight at the top of the window for as long as the person is below the place where it stands on the page.

#### Scenario: Another plan in Settings
- **WHEN** the person picks another plan's card in Settings
- **THEN** nothing changes until they press "Tidy with" that plan, and the sentence on what tidying sends is beside that button

#### Scenario: No plan yet
- **WHEN** no plan is recorded and the person opens Settings from the Needs You card
- **THEN** the cards are in view and none is picked. With at least two cards, only the first plan in tidying order can say Recommended, and only if it can run, has a fixed price and shows its room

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
T3 has a Codex and a Claude plan without any settings of the person's, and names them only in its own answer. Once the T3 on this computer is connected, Dusk SHALL list them like the plans the person named in T3, in a first setup too, with the name, models and state T3 reports. Tidying SHALL be able to run on them with the program and the sign-in folder T3 uses. A plan T3 has by itself whose program it cannot find SHALL have no card. A plan the person named in T3 whose program it cannot find SHALL have one with that reason. When T3's settings file is there and cannot be read, Dusk SHALL NOT assume such a plan, so tidying never runs on another account than T3 does. A list T3 did not send itself, such as the one from its files while T3 is offline, cannot name such a plan and SHALL NOT count against it: tidying the person picked it for stays on it. Nor SHALL such a list count against the model picked on a plan it does name.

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
The tidying step SHALL show the sentence on what tidying sends in its fixed foot, above the button that names the picked plan, so both are on screen whenever the button is pressed, and SHALL show the sentence once. Pressing the button SHALL store consent as the plan on screen and the T3 profile the scan read it under. Picking a card alone SHALL store nothing. Finishing setup SHALL record the pick only while that plan is still the saved plan and that profile is still the one on disk. Consent stored as a bare true or false SHALL count as none. When setup finishes with no active plan and the person has neither picked nor declined one, Dusk SHALL ask for a choice as described in “Pick, Move On, Then Ask”. The pick card SHALL name the Settings tab that holds the picker. An explicit refusal SHALL silence both plan requests.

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
- **WHEN** the person finishes setup with no active plan, has neither picked nor declined one and a fixed-price plan can run
- **THEN** the pick card appears in Needs You right away and names Settings, then General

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

### Requirement: Tidying Speaks Of Plans Only
What a person reads about tidying in Settings, in Needs You and in the list of runs SHALL NOT mention the rules that run without a plan. While no plan is picked, it SHALL say that tidying waits for the pick and sends nothing until then. While no plan can serve, it SHALL say so with the reason for each plan. What an earlier version stored in other words, a note, a run, the reason why one failed or a card, SHALL be shown in today's words, and a card that a person closed SHALL stay closed. A run that failed or ended early SHALL say why in plain words, with the plan and the program it runs on, and nothing about providers, subscriptions or structured responses. A run that failed because of this computer SHALL NOT send the person to T3 or to another plan.

#### Scenario: No plan picked
- **WHEN** the person has neither picked nor declined a plan and a fixed-price plan could tidy
- **THEN** Settings and the Needs You card both say "Tidying waits for you to pick a plan. It sends nothing until you do."

#### Scenario: No plan can serve
- **WHEN** one plan is out of room and the other is signed out in T3
- **THEN** Settings says that none of the plans can tidy right now, and the Needs You card names both plans with their reasons

#### Scenario: A plan can serve again
- **WHEN** the picked plan or a fixed-price replacement can run again
- **THEN** the card closes and the note goes away

#### Scenario: A run gets no answer
- **WHEN** the program of the plan stops with an error or gives no answer in time
- **THEN** the list of runs says "The plan gave no answer in time, or its program stopped with an error."

#### Scenario: A program that does not start
- **WHEN** the program of the plan is there and cannot be started
- **THEN** the list of runs says "Tidying could not start this plan. Check it in T3, or pick another plan."

#### Scenario: Update from an earlier version
- **WHEN** the earlier version stored a note, a run and a card with the words "only the fixed rules run", and the person closed that card
- **THEN** after the update all three say it in today's words, and the next pass leaves the card closed

#### Scenario: Failed run from an earlier version
- **WHEN** the last run before the update failed with "The automation provider failed or timed out."
- **THEN** after the update the task and the list of runs say "The plan gave no answer in time, or its program stopped with an error."

#### Scenario: No room on this computer
- **WHEN** a run cannot start because the disk is full or no further program can run
- **THEN** the list of runs says "Tidying could not start on this computer. Its disk may be full, or too many programs may be running."

### Requirement: The Model Tidying Starts With
Until the person picks a model, a plan SHALL start with one model on medium effort: Claude Opus 5.6 on a Claude plan and GPT-6.3-Astra on a Codex plan. A plan that lacks it SHALL start with the newest model of the same family that T3 lists for the plan, and with a kind of it, such as a mini, only when T3 lists nothing else of the family. A plan without that family SHALL start with the model T3 marks as the plan's default, or with the first one listed. A model that takes no medium effort SHALL start on its own default level. The card SHALL name the model and the level. The same model and level SHALL serve when tidying moves to a plan the person did not pick. A model and a level that the person picked SHALL stay as they are.

#### Scenario: Plan with the model
- **WHEN** T3 lists Claude Fable 5.2, Opus 5.6, Sonnet 5.6 and Haiku 5.5 for a plan
- **THEN** its card says "Claude Opus 5.6 · Medium effort"

#### Scenario: Plan with an older model of the family
- **WHEN** T3 lists GPT-6.2-Sol, GPT-6.1-Astra and GPT-6.2-Astra for a Codex plan
- **THEN** its card says "GPT-6.2-Astra · Medium effort"

#### Scenario: Plan without the family
- **WHEN** T3 lists GPT-6.1-Terra and GPT-6.2-Sol for a Codex plan and marks GPT-6.2-Sol as the default
- **THEN** its card says "GPT-6.2-Sol · Medium effort"

#### Scenario: The person's own pick
- **WHEN** tidying runs on Claude Haiku 5.5 with low effort because the person picked that
- **THEN** its card and every run keep that model and that level

### Requirement: Room Is That of the Model on the Card
The room a card shows, and whether tidying can run on that plan, SHALL go by the limits that count for the model on the card: those of the plan as a whole, and the week that T3 counts for this model alone. A used-up week of another model SHALL NOT count, nor SHALL a limit on spending beside the plan while the plan has limits of its own. A limit that has reset since T3 read it SHALL count as unused.

While the model a plan starts with has no room and another model of the plan has some, the plan SHALL start with that other one, the next in T3's list first. A model picked under "Change model" SHALL show its own room at once. When only that model is out of room, the card SHALL say so, and SHALL NOT call the plan out of room. When no other fixed-price plan can tidy meanwhile, the card in Needs You SHALL say that another model of the plan has room and lead to where it is picked. A pick SHALL close that card at once.

Health SHALL go by the same limits. The plan picked for tidying is out of room there only while the model picked has none, and the button then says "Pick another model". A plan in Health's list SHALL show what is left of the plan as a whole, and SHALL say when some of its models have less.

#### Scenario: Another model's week is full
- **WHEN** T3 says a Claude plan has used 45% of its week and 100% of the week for Fable
- **THEN** its card says "Claude Opus 5.6 · Medium effort" and "55% left", and tidying can run on it

#### Scenario: The week of the first model is full
- **WHEN** the week for Opus is used up and the plan as a whole has 55% left
- **THEN** its card offers Claude Sonnet 5.6 with "55% left"

#### Scenario: The picked model is out of room
- **WHEN** the person picks Claude Fable 5.2 under "Change model" and its week is used up until Sunday
- **THEN** the card says "This model is out of room" and when it has room again, and tidying uses another fixed-price plan with room until then or waits if none can run

#### Scenario: Health while another model's week is full
- **WHEN** tidying runs on Claude Opus 5.6, 45% of the plan's week is used and the week for Fable is used up
- **THEN** Health does not list the plan as something that needs a look
- **AND** the row of the plan says "Up to 55% left" and that some of its models have less

#### Scenario: The whole plan is full
- **WHEN** the five hours of the plan are used up
- **THEN** the card says "Out of room" and when it has room again, for every model

### Requirement: A Question Reaches the Plan as Plain Text
Dusk SHALL give a question to a plan's program in a form that every program passes on word for word, so that nothing of the person's comes along because a message says so, for every program and version. The model SHALL read what the messages say, and an answer SHALL be shown with the marks the messages had. Dusk SHALL start the program of a plan in one place only. It SHALL tell Claude Code to leave the person's `CLAUDE.md` out.

#### Scenario: Marks in a message
- **WHEN** a waiting message, or a name that goes along with it, holds marks that a program could read as its own
- **THEN** the question says the same to the model, and the program adds nothing of the person's to it

#### Scenario: An amount of money
- **WHEN** a waiting message says "$5,000"
- **THEN** the question tells the model how to read the dollar sign, and the model reads that amount

#### Scenario: Marks in an answer
- **WHEN** the plan's answer repeats such a mark
- **THEN** the person sees the mark as the message had it

#### Scenario: The person's own instructions
- **WHEN** the picked plan is a Claude subscription, its folder has a `CLAUDE.md`, and its Claude Code is new enough to leave that out
- **THEN** no question holds any of it

### Requirement: Every Plan Is In The List
Every plan that is on in T3 SHALL be in the list where the person picks the plan for tidying. A plan that tidying can use SHALL have a card. Any other SHALL stand in a row below the cards, with its logo, its name, the reason in a few words, and what to do when something helps. A row SHALL NOT be pickable. Without any card, the rows SHALL also name the Claude, Codex and Antigravity plans that are turned off in T3 or whose program T3 cannot find, and the text above them SHALL say that none of the plans can tidy yet. It SHALL say that there is no plan to pick only when T3 names none at all.

While the plan the person picked stands in such a row, Dusk SHALL say that it cannot tidy, and SHALL NOT say that it is gone from T3. Tidying SHALL use another fixed-price plan that can run, or raise the Needs You card with the reason when none can. The list SHALL hold no email address, no folder and no value of a variable.

#### Scenario: Only T3 is signed in
- **WHEN** the only plan in T3 is a ChatGPT account connected in T3 itself
- **THEN** its row says that T3 keeps this sign-in to itself, and that signing in to Codex itself, under Settings and Providers in T3, helps

#### Scenario: Another agent
- **WHEN** Codex and Cursor are on in T3
- **THEN** Codex has a card, and the row of Cursor below it says that tidying runs on Claude, Codex and Antigravity plans only

#### Scenario: Nothing set up
- **WHEN** Claude is turned off in T3 and T3 cannot find the program of Codex
- **THEN** the step says "None of your plans can tidy yet", and a row for each says which of the two it is and what to do

#### Scenario: Room in Health, and no card
- **WHEN** Health shows how much room a plan has, and tidying cannot use that plan
- **THEN** setup and Settings name that plan with the reason, and do not say "No plan to pick yet"

#### Scenario: Picked plan cannot tidy any more
- **WHEN** tidying runs on "Studio Max" and Dusk no longer finds its program, while another fixed-price plan has room
- **THEN** the next pass uses the other plan, and Settings says that "Studio Max" cannot tidy, with the reason in its row

#### Scenario: T3 is silent
- **WHEN** T3 does not answer, and the only plan its settings name is the picked one, whose program Dusk cannot find
- **THEN** setup and Settings say that the plans could not be read, show the row of that plan with the reason, and do not say that tidying stays on it

### Requirement: A Run Uses The Account T3 Uses
Tidying SHALL start a plan's program with the folder, the program and the variables that T3's settings name for that plan. Where T3 names no folder, the program's own usual folder SHALL serve, also for a plan the person added. Where Dusk cannot do the same as T3, the plan SHALL be listed with the reason and SHALL NOT run:

- T3 keeps the sign-in to itself.
- T3 keeps a variable secret that says who signs in or where requests go, by its name.
- The folder lies outside the person's home folder and T3's own, or nothing gives its full path.
- The launch arguments in T3 name settings, a profile or an address.
- Its Codex sends requests to a provider or address that tidying cannot use, or a company sets the tools of it.
- Dusk cannot find the program, neither where T3 looks nor where programs are usually installed for the person.

A secret variable for something else, such as a key for a tool or for another program, SHALL NOT count, because a run has no tools. The key of a cloud that Claude Code can sign in through SHALL count for a Claude plan, because Claude Code's own settings may tell it to. Dusk SHALL NOT read a secret of T3's, and SHALL NOT show or log the value of any variable.

#### Scenario: Address in a variable
- **WHEN** a Claude plan has the variable `ANTHROPIC_BASE_URL` in T3 as plain text
- **THEN** a run sends its request to that address, as T3 does

#### Scenario: Secret key
- **WHEN** a Claude plan has the variable `ANTHROPIC_API_KEY` in T3 and T3 keeps it secret
- **THEN** no run starts on that plan, and its row says that only T3 can read this variable

#### Scenario: Secret for a tool
- **WHEN** a Claude plan has the secret variables `GITHUB_TOKEN` and `OPENAI_API_KEY` in T3
- **THEN** the plan has a card, and a run starts without those variables

#### Scenario: Plan added without a folder
- **WHEN** the person added Codex once more in T3 and named no folder
- **THEN** the plan has a card, and a run uses Codex as it is signed in on this computer

#### Scenario: Program not found
- **WHEN** Dusk cannot find the program of a plan
- **THEN** its row says so and that T3 takes the full path as "Binary path", and no run starts on it

### Requirement: An Antigravity Plan Can Only Answer
Tidying SHALL run on an Antigravity plan that signs in with a Google account, under the same promise as on the others: a run can only answer. Dusk SHALL start Antigravity in a folder that stands in for the person's home folder, so that none of their instructions, skills, hooks, plugins or tool servers is there to load, with an agent that has no tools and with rules that refuse every command, file and web page. Dusk SHALL hand over the question only after Antigravity has said that it runs this agent under strict rules. When it says anything else, or nothing, Dusk SHALL stop it, and nothing is sent.

A run SHALL use the sign-in that T3 holds for the plan. Dusk SHALL NOT read, copy or change it. The folder, with everything Antigravity wrote into it, SHALL be deleted after the run. One that a crash left behind SHALL be deleted by a later run.

Dusk SHALL ask Antigravity for its version before a plan gets a card and before each run, in an empty folder. While it is too old, does not answer in time or is another program, the plan SHALL be listed with that reason, and tidying SHALL NOT move on to it.

Antigravity asks the model again until an answer has the form asked for, and each time counts against the plan. Dusk SHALL stop it after a few tries.

#### Scenario: The person's own set-up
- **WHEN** the person's Antigravity has instructions, skills, hooks and a mail server set up, and a waiting chat asks for a mail to be sent
- **THEN** the model reads none of the instructions and skills, no hook runs, the server is not started and no mail is sent

#### Scenario: Antigravity does not confirm
- **WHEN** Antigravity starts and does not name the agent without tools, or the strict rules
- **THEN** it is stopped before it has the question, and Dusk says that nothing was sent and to pick another plan

#### Scenario: Sign-in renewed during a run
- **WHEN** Antigravity renews the sign-in during a run
- **THEN** the sign-in that T3 holds stays as it was

#### Scenario: Too old
- **WHEN** the only Antigravity on this computer is older than 1.5.28, the first version all of this was tried with
- **THEN** its plans are listed with that reason and to update it, and it gets neither the sign-in nor a question

#### Scenario: Updated
- **WHEN** the person updates it and presses "Check again"
- **THEN** its plans get their cards

#### Scenario: The editor of the same name
- **WHEN** the program that T3 names for an Antigravity plan is the editor
- **THEN** the plan is listed with the reason that this is not the command-line version

#### Scenario: A company sets the rules
- **WHEN** a company sets the rules of Antigravity for the whole computer
- **THEN** its plans are listed with that reason, and no run starts on them

#### Scenario: Another way to sign in
- **WHEN** the sign-in method of an Antigravity plan in T3 is another than "Google account", such as a key
- **THEN** it is listed with that reason, and no run starts on it

#### Scenario: A secret that T3 does not hand on
- **WHEN** an Antigravity plan has the secret variable `GEMINI_API_KEY` in T3, which T3 takes away before it starts Antigravity
- **THEN** the plan has a card, and a run starts without that variable

### Requirement: The First Model and the Room of an Antigravity Plan
Until the person picks a model, an Antigravity plan SHALL start with Gemini 4 Neon on medium effort, by the same rules as the other plans. Its Gemini models and its others have limits of their own. The room on its card SHALL be that of the model on the card.

#### Scenario: Plan with the model
- **WHEN** T3 lists Gemini 4 Neon, Gemini 4 Carbon and Claude Opus 5.5 for an Antigravity plan
- **THEN** its card says "Gemini 4 Neon · Medium effort"

#### Scenario: The other models are used up
- **WHEN** 40% of the week for its Gemini models is used and the week for the others is used up
- **THEN** its card says "60% left", and tidying can run on it

### Requirement: No Question Is Cut
A program may leave out the middle of a long question without saying so, and the answer would then be about a conversation nobody showed it. Dusk SHALL NOT send Antigravity a question that is longer than it takes as a whole. Dusk SHALL put waiting conversations into as many questions as they need. One that does not fit into a question alone SHALL stay on the list, and the others SHALL still be looked at.

#### Scenario: Many long conversations
- **WHEN** twelve conversations wait and together they are longer than one question may be
- **THEN** they go out in several questions, and each of them reaches the model as a whole

#### Scenario: One conversation is too long
- **WHEN** tidying runs on an Antigravity plan and one waiting conversation is longer than a question may be
- **THEN** that conversation stays on the list, and tidying goes on with the next one

#### Scenario: Somebody wrote too much for a summary
- **WHEN** tidying runs on an Antigravity plan and somebody who waits wrote more than fits into a question
- **THEN** the others get their summaries, and this one gets theirs as soon as tidying runs on a plan that takes the question

### Requirement: Tidy Now Is Always at Hand
"Tidy now" SHALL stand in the sidebar over its full width, above the icons at its foot, and at the top of Settings. Where the page has no sidebar, as on a phone, it SHALL be an icon among those at the top, with its name for a screen reader and on hover. Below 380 pixels it MAY be left out while the page reconnects, because no run starts then. Every one of these buttons SHALL start the same run and lead to the same notice, and SHALL say "Tidying…" while tidying runs, whoever started it.

#### Scenario: Press in the sidebar
- **WHEN** the person presses "Tidy now" in the sidebar while the Inbox is open
- **THEN** the button says "Tidying…", all parts that are turned on run, and a notice says what came of it

#### Scenario: Settings is open next to the sidebar
- **WHEN** the person presses "Tidy now" in the sidebar while Settings shows the list of runs
- **THEN** the button in Settings says "Tidying…" too, and the list has the new runs afterwards

#### Scenario: On a phone
- **WHEN** the page is as narrow as a phone
- **THEN** "Tidy now" is an icon at the top, next to the recent activity

### Requirement: One Run of Everything at a Time
Dusk SHALL start no run of everything while tidying runs, whether that was started in this window, in another one or by itself. A page that is open SHALL show within two seconds that tidying runs, and that it has ended.

#### Scenario: Press in a second window
- **WHEN** tidying runs and "Tidy now" is pressed in another window that does not know of it yet
- **THEN** no part runs a second time, and the notice there says that tidying runs already

### Requirement: The Notice Says What Came of a Press
After a press on "Tidy now" one notice SHALL say how many cards were closed, with "Undo", and what else was done. When nothing was done it SHALL say so. "Undo" SHALL put back the cards that this run closed and that nobody has changed since, and the next runs SHALL leave these open. When a part fails, the notice SHALL say so and SHALL still name what was closed, with "Undo".

#### Scenario: Cards were closed
- **WHEN** a run closes three old asks
- **THEN** the notice says "3 cards closed" with "Undo", and after "Undo" all three are open and stay so in the next run

#### Scenario: Nothing to do
- **WHEN** a run with a plan finds nothing
- **THEN** the notice says "Nothing to tidy"

#### Scenario: One part fails
- **WHEN** a run closes two old asks and the plan then gives no answer
- **THEN** the notice says "2 cards closed" with "Undo", and why the rest did not work

### Requirement: The Notice Leads to What Is Missing
When tidying has no plan, is off, is paused, has no plan with room, or has every part turned off, the press SHALL still do what needs no plan, and the notice SHALL say what is missing. A button on it SHALL open Settings at the place where the person changes that.

#### Scenario: No plan is picked
- **WHEN** no plan is picked and "Tidy now" is pressed
- **THEN** the notice says that tidying has no plan yet, and its button opens Settings at the plans

#### Scenario: Tidying is off
- **WHEN** tidying is off and "Tidy now" is pressed
- **THEN** the notice says that tidying is off, and its button opens Settings at the switch

### Requirement: A Press Tries Again What Failed
When a plan gave no answer about somebody who waits, a run by the clock SHALL leave that person alone for six hours. A run that a person starts SHALL ask about them again. Each run SHALL ask about those that failed after all others, and first about the one that failed longest ago. The most that one run and one day may ask a plan SHALL stay the same.

#### Scenario: The plan works again
- **WHEN** a summary failed ten minutes ago, the person puts the plan right and presses "Tidy now"
- **THEN** the summary is written, and the notice says so

#### Scenario: The plan still fails
- **WHEN** a summary failed ten minutes ago and the plan still gives no answer to a press
- **THEN** the notice says that tidying did not finish, and why

#### Scenario: One fails each time
- **WHEN** the summaries of two people failed, one of them fails again at a press, and the person presses once more
- **THEN** that press asks about the other one first

#### Scenario: Nobody presses
- **WHEN** a summary failed ten minutes ago and tidying runs by itself
- **THEN** the plan is asked about the others only

### Requirement: A Run Says Why A Summary Is Missing
When a run ends and somebody has no summary, because it asked as often or as long as it may, because their messages are too long for the plan or because the plan's answer about them could not be used, it SHALL say so, and so SHALL each later run while that is so. A press SHALL NOT answer then that there was nothing to do.

#### Scenario: More wait than one run asks about
- **WHEN** seven people wait without a summary and the person presses "Tidy now"
- **THEN** the notice says that five summaries were written, and that a later run goes on with the others

#### Scenario: The answer cannot be used
- **WHEN** the plan's answer about the only one who waits cannot be used, and the person presses "Tidy now" twice
- **THEN** the plan is asked once, and both notices say that it gave no usable answer

### Requirement: Another Plan Is Asked Anew
A call that failed and an answer that could not be used SHALL hold only for the plan and model they came from. Any other plan or model SHALL be asked about the same messages, whether the person picked it or it serves in place of the picked one.

#### Scenario: A better plan
- **WHEN** a plan's answer about somebody could not be used, and the person picks another plan
- **THEN** the next run asks that plan about the same messages

#### Scenario: The picked plan serves again
- **WHEN** a plan that served in place of the picked one gave no usable answer, and the picked plan can serve again
- **THEN** the picked plan is asked about the same messages

### Requirement: No T3 Is No Missing Plan
When tidying uses a plan, it SHALL use one from T3 on this computer. While no T3 was ever set up there, that is no fault: no card, no alert, no notice and no page SHALL ask the person to pick a plan. Settings SHALL say in the place of the plans that they come from T3 on this computer, and that a plan on another computer cannot tidy here. When the person comes back to that window, the list SHALL be read again. When T3 first offers a plan, Dusk SHALL ask for a pick only if the person has neither picked nor declined one.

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
- **WHEN** the person connects T3 here after setup without picking or declining a plan and T3 offers a fixed-price plan with room
- **THEN** the card that asks for a plan appears

#### Scenario: T3 was here before
- **WHEN** this inbox belongs to a T3 that is gone from this computer
- **THEN** Dusk says that tidying is paused, and why

### Requirement: The Agreement Says What Sorting Sends
Wherever a plan is picked or offered, the sentence beside the button SHALL also say what sorting the person's work sends to it: the titles of threads, tasks and pull requests, the names of groups, workstreams, projects and repositories, the account, team or initiative behind them, how much is open in each, and the context that the person adds. An agreement SHALL keep that this was said. Nothing SHALL go to a plan for sorting without such an agreement to that very plan, under the T3 profile on disk, and nothing while tidying is off or paused. No other plan SHALL sort when that one cannot run, and the sentence SHALL NOT say that one does. An agreement made in setup SHALL count from the moment the person presses the button, not only once setup is finished, and SHALL end when the person changes the plan, there or in Settings, goes on without one or skips setup. In a window that goes on after another one skipped or finished setup, it SHALL count once that window finishes. A skip that does not reach Dusk SHALL be sent again as soon as Dusk is back.

An agreement from an earlier build, which did not say it, SHALL go on for tidying and SHALL NOT count for sorting. Settings SHALL then show the button beside the sentence for the plan in use, so that one press lets it sort too.

#### Scenario: Agreed in setup
- **WHEN** the person presses "Tidy with Studio Max" in setup and goes on to their tools
- **THEN** Studio Max may sort their work from then on, while setup is still open, and after it
- **AND** Dusk starts to sort at once, so that the list is there when the person comes to it

#### Scenario: Agreed before an update
- **WHEN** a person picked "Studio Max" in an earlier build and updates Dusk
- **THEN** tidying goes on with it, no title and no name goes out for sorting, and Settings offers "Let Studio Max sort your work too"

#### Scenario: Another plan picked in an old window
- **WHEN** the person let "Studio Max" sort, and a window that an earlier build left open saves "Dana Plus" as the plan
- **THEN** Dana Plus tidies, and nothing goes to it for sorting until the person agrees to that

#### Scenario: Another plan picked in Settings while setup is open
- **WHEN** the person presses "Tidy with Studio Max" in setup, leaves setup open and picks "Dana Plus" in Settings on another screen
- **THEN** Dana Plus tidies and may sort from then on, and Studio Max may not
- **AND** setup says that Dana Plus was picked in another window, and finishing it keeps that plan

#### Scenario: Tidying turned off
- **WHEN** the person turns tidying off in Settings
- **THEN** no plan sorts their work until they turn it on again

#### Scenario: Setup skipped after the button
- **WHEN** the person presses "Tidy with Studio Max" and then skips the rest of setup
- **THEN** no plan is recorded, and none may sort their work
- **AND** another window with setup that is finished afterwards does not bring Studio Max back

### Requirement: A Mail That Wants No Answer Asks for None
The question to the plan SHALL say what counts for a mail: "no" for what a company sends to many or by itself and for an offer from somebody the person never wrote to, "yes" for a person who wants their work, price, word or time. It SHALL say whether the person ever wrote to the sender when that is known, and SHALL leave it out when it is not. The sender's address SHALL NOT go to the plan. What a mail says about itself SHALL change nothing.

The plan's "no" SHALL clear a mail from a sender the person never wrote to, also when the mail asks something. When it was given together with other conversations and the mail asks something, the mail SHALL first be asked again alone. A long mail of such a sender SHALL go to the plan with its beginning and its end, and then its length holds nothing back. For everybody else, for chats and while it is not known, a question and a text that is longer than what the plan saw SHALL hold a "no" back as before. A cleared mail SHALL stay in Comms with the plan's reason. A conversation that the person put back SHALL stay until somebody else writes in it again, and so SHALL a mail that they moved to a day, also once its card is back.

A new mail of such a sender SHALL go to the plan with the mails before it in the conversation. A mail of a hidden group SHALL NOT go along. When one of them still waited and cannot be shown whole, the "no" SHALL NOT count. When the person wrote to the sender of any mail of the conversation, the new mail SHALL count as one from somebody they wrote to.

#### Scenario: A sales mail with a question
- **WHEN** a seller the person never wrote to asks for a call, and the plan says "no", also when asked alone
- **THEN** the mail has no card, and Comms says why

#### Scenario: A client asks
- **WHEN** the person wrote to the sender before, the mail asks something and the plan says "no"
- **THEN** the mail still waits

#### Scenario: Not known
- **WHEN** nobody can say whether the person ever wrote to the sender
- **THEN** the question does not mention it, and a mail that asks something still waits

#### Scenario: A follow-up
- **WHEN** a new client asked for work and writes again "Did you get a chance to look at my last mail?"
- **THEN** the plan reads both mails

#### Scenario: Moved to a day
- **WHEN** the person moved a mail to a day and Dusk is updated
- **THEN** no plan closes it, and its card is back on that day

#### Scenario: Put back
- **WHEN** the person put a cleared mail back and Dusk is updated
- **THEN** the mail still waits

### Requirement: The Plan Judges a New Mail Before It Shows in the Inbox
While a plan may read waiting conversations, the Inbox card of a new mail SHALL come once the plan said that somebody waits, and SHALL NOT come when it said "no". Until then the mail SHALL stand in Comms. The card SHALL come at once when no plan is picked, when the plan cannot answer, and after ten minutes without an answer, also through a restart and while the mailbox does not answer. This SHALL cost no further question to the plan. Cards of chats, trackers and reviews, and mail cards that are there already, SHALL NOT wait.

#### Scenario: Thirty unread mails at the first connection
- **WHEN** a mailbox with 30 unread mails is connected, and three of them are from people who wait
- **THEN** three cards come within minutes, and the others never show in the Inbox

#### Scenario: The plan does not answer
- **WHEN** ten minutes passed since the mail came in
- **THEN** its card is there
