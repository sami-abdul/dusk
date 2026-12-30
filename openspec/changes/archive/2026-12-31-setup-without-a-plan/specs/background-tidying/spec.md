## MODIFIED Requirements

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
- **WHEN** the person picks a plan's card and leaves setup without pressing either button
- **THEN** setup records no pick. Only an explicit choice to go without a plan silences the reminder
