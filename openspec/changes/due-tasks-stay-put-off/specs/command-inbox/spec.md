## ADDED Requirements

### Requirement: Due Tasks That Were Put Off Stay Away
When a person snoozes a card of due tasks, the app SHALL keep its tasks off the cards of the following days until the time that the person picked. Until then the snoozed card SHALL hold those of its tasks that are still due and belong to its workspace, and SHALL close by itself once none is left. From that time on the tasks SHALL stand on the card of that day, together with what else is due, and on no other open card. Tasks that become due meanwhile, and tasks that the person moves to today, SHALL come as if nothing had been put off.

A card that the person closes or hides SHALL keep its tasks off the page for the rest of that day, also when it was put off before.

A card SHALL get no more tasks while it is put away, whether snoozed, closed or hidden. What is due besides, and what was put off until a time on that day, SHALL stand on another card of that day, and Undo SHALL bring both together on one. Tasks of a hidden group, which the person does not see on the card, SHALL NOT be put away with it.

#### Scenario: Until Monday
- **WHEN** a person snoozes three due tasks on Thursday until Monday at 09:00
- **THEN** no card shows them on Friday, Saturday and Sunday, also after a restart
- **AND** on Monday at 09:00 those of them that are still due stand on the card of Monday, with what else is due by then

#### Scenario: Something else becomes due
- **WHEN** a fourth task becomes due on Friday
- **THEN** a card comes for it alone, and the three that were put off stay away

#### Scenario: Something else becomes due on the same day
- **WHEN** a person snoozes the card of today until Monday, and an hour later a fourth task becomes due
- **THEN** a card with the fourth task comes at once, and the snoozed card stays as it was

#### Scenario: Something else becomes due after Done
- **WHEN** a person closes the card of today, and an hour later a fourth task becomes due
- **THEN** a card with the fourth task comes, and the closed card stays closed with what was on it

#### Scenario: The card of that day is put away too
- **WHEN** the time of the three has come, and the person has snoozed, closed or hidden the card of that day
- **THEN** a card comes with the three alone

#### Scenario: Closed before its time
- **WHEN** the person closes the snoozed card on Friday
- **THEN** its tasks stay away on Friday, and those that are still due come with the card of Saturday

#### Scenario: Done meanwhile
- **WHEN** all three are done in their tracker before Monday
- **THEN** the snoozed card closes by itself, and nothing comes back on Monday
