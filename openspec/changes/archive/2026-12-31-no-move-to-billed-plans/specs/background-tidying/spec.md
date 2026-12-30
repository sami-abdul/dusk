## MODIFIED Requirements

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
Dusk SHALL pick no subscription for the person, and SHALL send no stored conversation to any subscription until the person has picked one. When the chosen subscription cannot serve, tidying SHALL use the next fixed-price plan with room for that pass. When none can serve, the fixed rules SHALL still run and Dusk SHALL raise one Needs You card, which closes once a subscription can serve again. When nobody has picked a plan, Dusk SHALL save nothing and run only the fixed rules. Unless the person has explicitly declined a plan, Dusk SHALL ask for a choice as follows. If a fixed-price plan can run, the pick card SHALL name the first such plan in Settings and say tidying sends the text of waiting conversations to it. When only plans that may charge by use can run, Dusk SHALL explain why it waits for a pick instead of suggesting one.

Dusk SHALL treat a plan as fixed-price only when its sign-in says so or, if unclear, a session or weekly limit covers the whole plan. A sign-in billed by use SHALL override any limit. Setup and Settings SHALL list runnable fixed-price plans before other runnable plans, mark only fixed-price plans as Recommended and label only checked plans without fixed-price evidence "May be billed by use". When T3 says nothing about a runnable plan and the kit has no reading, Dusk SHALL leave its price unknown, never switch to it, ask for a first pick without a suggestion if no fixed-price plan can run, and explain the missing information if the picked plan fails.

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
