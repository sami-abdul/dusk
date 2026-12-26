# phone-card Specification

## Purpose
How an open card is laid out on a phone, so that the question, the answers and the keyboard all have room.

## Requirements

### Requirement: An Open Card Has The Whole Phone
On a phone, an open card SHALL cover the whole screen, and the app's top bar, workspace filter, warning strip and tab bar SHALL NOT take room or focus until the person is back on the list. A screen counts as a phone under 768 pixels of width, or under 1024 pixels of width and 500 pixels of height with a touch screen. On any other screen the layout SHALL stay as it is.

#### Scenario: A card with four decisions
- **WHEN** a card with a long question and four decisions opens at 390 by 844
- **THEN** the conversation has at least 600 pixels of height

#### Scenario: A phone on its side
- **WHEN** the phone is turned while a card is open and text is in the reply field
- **THEN** the reply field is on the screen with its text, and the conversation has at least 140 pixels

#### Scenario: Back to the list
- **WHEN** the person goes back from the card
- **THEN** the list is where it was, and the bars are there and can be used

#### Scenario: A computer
- **WHEN** a card opens at 1440 by 900
- **THEN** the decisions stand in the dock above the reply field, and the head has its four actions

### Requirement: The Reply Field Stays Above The Keyboard
While a card covers a phone, it SHALL be as tall as the part of the screen that can be seen, and SHALL follow that part when the keyboard opens, closes or moves the page. What stood right above the reply field SHALL stay in view.

#### Scenario: The keyboard opens
- **WHEN** the reply field gets the focus and the keyboard takes 336 pixels
- **THEN** the reply field ends above the keyboard, and the line that stood above it still does

### Requirement: The Head Of A Phone Card
On a phone, the head of a card SHALL be one row with a way back, the title on up to two lines, the action Done in words while the card is open, and More. More SHALL open a sheet with every other action of the card. Each of these targets SHALL be at least 44 pixels in height.

#### Scenario: Snooze from the sheet
- **WHEN** the person presses More and then "In 4 hours"
- **THEN** the sheet closes, and the card is snoozed for four hours

#### Scenario: Other cards of the same thread
- **WHEN** a thread has three cards and the person presses "Show the 3 cards of this thread"
- **THEN** the list is open and shows those cards

### Requirement: Answers Follow The Question
On a phone, the decisions of a card, the bar of a message to a person and the suggestion to connect a tool SHALL stand in the conversation after the question. Once an answer is chosen, the button that sends it SHALL be in view above the reply field.

#### Scenario: One of four answers chosen
- **WHEN** the person chooses an answer for the first decision
- **THEN** the button to send it is on the screen without scrolling

### Requirement: The Card Says What Waits Below
On a phone, while the decisions or the bar of a message to a person are below the visible part of the conversation, a label SHALL name them, and a press on it SHALL bring them into view. With nothing to answer below, a round arrow SHALL lead to the end while the person is away from it.

#### Scenario: A long question
- **WHEN** a card with four decisions opens and its question is longer than the screen
- **THEN** the label "4 decisions" is shown, and a press on it shows the first decision

#### Scenario: Everything is in view
- **WHEN** the question and its decision fit on the screen
- **THEN** no label and no arrow is shown
