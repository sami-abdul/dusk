## ADDED Requirements

### Requirement: Return Writes A Line
Where the main pointer is a finger, the Return key in a reply SHALL write a new line and SHALL NOT send. The send button, and Command or Control with Return, SHALL send.

#### Scenario: A second line
- **WHEN** a person on a phone types a line in the reply of a card and presses Return
- **THEN** the field has a second line and nothing was sent

#### Scenario: A computer
- **WHEN** a person with a mouse presses Return in the reply
- **THEN** the reply is sent, as before

### Requirement: Nothing Marked That Nobody Chose
Where a card covers the list, the list SHALL NOT mark a card as open.

#### Scenario: The list on a phone
- **WHEN** the list opens on a phone
- **THEN** no row looks chosen

### Requirement: Titles That Can Be Read
On a phone a search result SHALL show up to two lines of its title. A tracker row in a card SHALL show its whole title.

#### Scenario: Five due items in a card
- **WHEN** a card with tracker items is open at 390 by 844
- **THEN** each title can be read, and the two buttons of a row stand side by side under it

### Requirement: No Pull To Load Again
Where the main pointer is a finger, a pull at the top of a list or a conversation SHALL NOT load the page again.

#### Scenario: One pull too many
- **WHEN** a person pulls down at the top of the list with a half-written answer in a card
- **THEN** the page stays as it is

### Requirement: Only What Works Is Offered
Where the main pointer is a finger and dictation is not set up, a reply SHALL have no microphone. A notice about the card on the screen SHALL NOT offer to open it.

#### Scenario: A copy without dictation
- **WHEN** a card is open on a phone and the computer has no dictation
- **THEN** there is no microphone beside the field

#### Scenario: The next reminder of the open card
- **WHEN** a person snoozes the card that is open
- **THEN** the notice has no "Open card"
