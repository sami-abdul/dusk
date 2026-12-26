# phone-in-the-hand Specification

## Purpose
How the app answers a phone's keyboard, its gestures and its narrow screen.

## Requirements

### Requirement: Return Writes A Line
Where the main pointer is a finger, the Return key in a reply, or in a note that asks the agent for a change, SHALL write a new line and SHALL NOT send. The send button, and Command or Control with Return, SHALL send.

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

### Requirement: Notices Where They Can Be Seen
On a phone a notice SHALL stand at the top of the part of the page that is seen, also while an iPhone has pushed the page up for its keyboard.

#### Scenario: A failed answer while typing the next one
- **WHEN** a person types on an iPhone with the page pushed up, and a notice comes
- **THEN** it stands below the head of the card, inside what is seen

### Requirement: Pictures Under Fingers
In the picture viewer two fingers SHALL zoom the picture around the point between them, and one finger SHALL move a zoomed picture. On a picture that is not zoomed a swipe sideways SHALL show the next or the previous one, and a swipe down SHALL close the viewer. A shorter swipe SHALL leave everything as it is.

#### Scenario: Two drafts to choose from
- **WHEN** a person on a phone opens the first of two pictures and swipes to the left
- **THEN** the second picture is there, fitted to the screen

#### Scenario: Reading small print
- **WHEN** a person puts two fingers on a picture and moves them apart
- **THEN** the picture grows, and what was between the fingers stays between them

### Requirement: Back Closes One Thing At A Time
The back gesture SHALL close what lies on top and leave what is under it as it was: a picture, a menu, a window, what lies over a card or a conversation, the card or the conversation itself, and then the view. It SHALL leave Dusk only from the inbox. In setup it SHALL go to the screen before, and from the first one to Settings when setup was opened there. What cannot close yet, because it is saving something, SHALL stay open and close on a later back.

#### Scenario: A sheet over a card
- **WHEN** a person on a phone opens a card and its More sheet, and goes back twice
- **THEN** first the sheet closes and then the card

#### Scenario: Another view
- **WHEN** Settings is open and the person goes back twice
- **THEN** the inbox comes first, and Dusk is left only after that

#### Scenario: Setup
- **WHEN** a person goes back from the third screen of setup
- **THEN** the second screen is there with their choices

#### Scenario: A machine is being connected
- **WHEN** a person goes back while the window for a machine is still connecting it
- **THEN** the window stays, and back closes it once that is done

#### Scenario: The page was loaded again
- **WHEN** the page is loaded again with a card open, and the person goes back
- **THEN** the card closes
