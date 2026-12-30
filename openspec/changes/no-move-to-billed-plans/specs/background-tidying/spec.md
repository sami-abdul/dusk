## MODIFIED Requirements

### Requirement: Pick, Move On, Then Ask
Dusk SHALL pick no subscription for the person, and SHALL send no stored conversation to any subscription until the person has picked one. When the chosen subscription cannot serve, tidying SHALL use the next fixed-price plan with room for that pass. When none can serve, the fixed rules SHALL still run and Dusk SHALL raise one Needs You card, which closes once a subscription can serve again. When nobody has picked a plan, Dusk SHALL save nothing and run only the fixed rules. If a fixed-price plan can run, the pick card SHALL name the first such plan in Settings and say tidying sends the text of waiting conversations to it. When only plans that may charge by use can run, Dusk SHALL explain why it waits for a pick instead of suggesting one.

Dusk SHALL treat a plan as fixed-price only when its sign-in says so or, if unclear, a session or weekly limit covers the whole plan. A sign-in billed by use SHALL override any limit. Setup and Settings SHALL list runnable fixed-price plans before other runnable plans, mark only fixed-price plans as Recommended and label only checked plans without fixed-price evidence "May be billed by use". When T3 says nothing about a runnable plan and the kit has no reading, Dusk SHALL leave its price unknown, never switch to it, ask for a first pick without a suggestion if no fixed-price plan can run, and explain the missing information if the picked plan fails.

Dusk SHALL treat a custom destination as billed by use even on a subscription, and an unverified destination or sign-in as unknown. Before each send after an automatic move, Dusk SHALL check the replacement against the last list from T3 and stop if it no longer qualifies. A manual pick still runs while T3 starts.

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
