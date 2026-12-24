## ADDED Requirements

### Requirement: Tidying Speaks Of Plans Only
What a person reads about tidying in Settings, in Needs You and in the list of runs SHALL NOT mention the rules that run without a plan. While no plan is picked, it SHALL say that tidying waits for the pick and that nothing is sent to a model until then. While no plan can serve, it SHALL say so with the reason for each plan. What an earlier version stored with those rules in it, a note, a run or a card, SHALL be shown in today's words, and a card that a person closed SHALL stay closed. A run that failed or ended early SHALL say why in plain words, with the plan and the program it runs on, and nothing about providers, subscriptions or structured responses.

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

#### Scenario: A program that is not there
- **WHEN** the program of the plan cannot be started
- **THEN** the list of runs says "Tidying could not start this plan. Check it in T3, or pick another plan."

#### Scenario: Update from an earlier version
- **WHEN** the earlier version stored a note, a run and a card with the words "only the fixed rules run", and the person closed that card
- **THEN** after the update all three say it in today's words, and the next pass leaves the card closed
