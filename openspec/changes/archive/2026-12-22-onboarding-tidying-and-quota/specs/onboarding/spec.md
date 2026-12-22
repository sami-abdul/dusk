## ADDED Requirements

### Requirement: Plain Words on Screens One and Three
Screen 1 SHALL explain under its title that Dusk reads the operator's T3 threads and pulls out every ask that needs them, which waits until they answer. Screen 3 SHALL describe the threads it leaves out as threads agents started, SHALL describe background tidying in words a newcomer understands, and SHALL NOT show a read-only pill.

#### Scenario: First screen
- **WHEN** the sample inbox opens
- **THEN** the copy says what Dusk does with T3 threads and how many sample threads need the operator, without the old "nothing here gets sent" line

#### Scenario: Left-out threads
- **WHEN** the scan leaves out threads that agents started
- **THEN** the count is labelled as threads agents started, not as subagents

### Requirement: Every Subscription With Its Logo
Screen 3 SHALL list every subscription that can run tidying, with no fold, each with its provider's own logo when Dusk has one, and SHALL always have one picked when any exists.

#### Scenario: Five subscriptions
- **WHEN** T3 has five subscriptions that can run tidying
- **THEN** all five are listed and the one with the most room is picked
