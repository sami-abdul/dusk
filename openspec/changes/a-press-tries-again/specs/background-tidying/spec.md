## ADDED Requirements

### Requirement: A Press Tries Again What Failed
When a plan gave no answer about somebody who waits, a run by the clock SHALL leave that person alone for six hours. A run that a person starts SHALL ask about them again, after all others, and first about the one that failed longest ago. So a press SHALL NOT say that there was nothing to do while a summary is missing for that reason. The most that one run and one day may ask a plan SHALL stay the same.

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
