## ADDED Requirements

### Requirement: Unsent Text Of The New Thread Window Is Kept
Closing the new thread window SHALL keep the brief and the title a person typed, with the project, plan and branch chosen for them, and the next opening in the same workspace SHALL show them. Choices made without any text are not kept. Only starting the thread, Clear text, or emptying the fields SHALL remove them.

#### Scenario: Closed with Escape
- **WHEN** a person types a brief, presses Escape and opens the window again
- **THEN** the brief and the other choices are there

#### Scenario: Clear text
- **WHEN** a person presses Clear text in the window
- **THEN** the brief and the title are empty, and stay empty the next time the window opens

#### Scenario: The thread started
- **WHEN** a thread was started from the window
- **THEN** the next opening is empty

### Requirement: A Rule Can Be Deleted
Deleting a rule in Settings SHALL remove it. Undo after hiding a card with a rule SHALL reopen the card and remove that rule.

#### Scenario: Delete in Settings
- **WHEN** a person deletes a rule in Settings
- **THEN** the rule is gone and the cards it hid follow the rules that are left

#### Scenario: Undo of a hide
- **WHEN** a person hides a card with "Remember and hide" and presses Undo
- **THEN** the card is open again and the rule is gone

### Requirement: Due Days Are The Person's Own
A due date from a tracker SHALL count as a day in the person's own time zone: the zone saved with their quiet hours, else the zone of the server. An item SHALL be due today during that day and overdue only after it ends. A changed zone SHALL count from the next read without a restart.

#### Scenario: Evening of the due day
- **WHEN** a person in Berlin has an item due on 23 December and it is 21:00 there on 23 December
- **THEN** the item is due today and not overdue

#### Scenario: Morning ahead of the server
- **WHEN** a person in Auckland has an item due on 24 December and it is 07:00 there on 24 December
- **THEN** the item is due today

#### Scenario: The card of due items
- **WHEN** a person in New York has an item due today and it is 17:00 there
- **THEN** the card of due items is due today and not overdue
