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
