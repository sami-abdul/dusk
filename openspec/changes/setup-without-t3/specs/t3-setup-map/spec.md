## ADDED Requirements

### Requirement: The Map Says How Far T3 Is Set Up Here
The setup map SHALL say whether T3 on the computer Dusk runs on is ready, installed but never opened, or not installed, as `t3-setup` judges it. It SHALL be read anew for every answer, so that a T3 that is installed or opened while Dusk runs shows with the next one, without a restart. While that computer never had a T3, its entry SHALL be `absent`: a fact and no fault, without a button. Such a computer SHALL NOT count among the machines, neither as connected nor as missing. A T3 that was there before and is gone is another matter, and its entry SHALL say why it does not answer.

#### Scenario: T3 is installed and opened while Dusk runs
- **WHEN** no T3 is on the computer as Dusk starts, and the person installs it and then opens it
- **THEN** the map says first that T3 is not installed, then that it was never opened, then that it is ready
- **AND** one press connects it

#### Scenario: Only another computer has a T3
- **WHEN** no T3 is on this computer and "Studio" is connected
- **THEN** the list says that 1 of 1 is connected

#### Scenario: T3 was deleted
- **WHEN** Dusk was connected to T3 on this computer and T3 was deleted since
- **THEN** its entry says that T3 Code is not installed, and it counts as missing
