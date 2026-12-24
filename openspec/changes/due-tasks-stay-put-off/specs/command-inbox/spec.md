## ADDED Requirements

### Requirement: Due Tasks That Were Put Off Stay Away
When a person snoozes a card of due tasks, the app SHALL keep its tasks off the cards of the following days until the time that the person picked. Until then the snoozed card SHALL hold those of its tasks that are still due and belong to its workspace, and SHALL close by itself once none is left. From that time on the tasks SHALL stand on the card of that day, together with what else is due, and on no other open card. Tasks that become due meanwhile, and tasks that the person moves to today, SHALL come as if nothing had been put off.

#### Scenario: Until Monday
- **WHEN** a person snoozes three due tasks on Thursday until Monday at 09:00
- **THEN** no card shows them on Friday, Saturday and Sunday, also after a restart
- **AND** on Monday at 09:00 those of them that are still due stand on the card of Monday, with what else is due by then

#### Scenario: Something else becomes due
- **WHEN** a fourth task becomes due on Friday
- **THEN** a card comes for it alone, and the three that were put off stay away

#### Scenario: Done meanwhile
- **WHEN** all three are done in their tracker before Monday
- **THEN** the snoozed card closes by itself, and nothing comes back on Monday
