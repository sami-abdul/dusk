## ADDED Requirements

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
