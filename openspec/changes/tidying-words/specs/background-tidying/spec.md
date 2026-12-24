## ADDED Requirements

### Requirement: Tidying Speaks Of Plans Only
What a person reads about tidying in Settings, in Needs You and in the list of runs SHALL NOT mention the rules that run without a plan. While no plan is picked, it SHALL say that tidying waits for the pick and that nothing is sent to a model until then. While no plan can serve, it SHALL say so with the reason for each plan. What an earlier version stored in other words, a note, a run, the reason why one failed or a card, SHALL be shown in today's words, and a card that a person closed SHALL stay closed. A run that failed or ended early SHALL say why in plain words, with the plan and the program it runs on, and nothing about providers, subscriptions or structured responses. A run that failed because of this computer SHALL NOT send the person to T3 or to another plan.

#### Scenario: No plan picked
- **WHEN** no plan is picked and one could tidy
- **THEN** Settings and the Needs You card both say "Tidying waits for you to pick a plan. Nothing is sent to a model until you do."

#### Scenario: No plan can serve
- **WHEN** one plan is out of room and the other is signed out in T3
- **THEN** Settings says that none of the plans can tidy right now, and the Needs You card names both plans with their reasons

#### Scenario: A plan can serve again
- **WHEN** one of those plans has room again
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

## MODIFIED Requirements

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
- **THEN** one Needs You card says that none of the plans can tidy right now, with the reason for each, and it closes when one can serve again

#### Scenario: First plan appears later
- **WHEN** setup finished without a plan because T3 had none, and one appears in T3
- **THEN** the next pass raises the pick card and sends nothing
