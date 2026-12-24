## ADDED Requirements

### Requirement: Large Enough For A Finger
Where the main pointer is a finger, every button, menu row, option, tab and field SHALL take a press on at least 44 by 44 pixels, or on 40 in a glass control. A control that looks smaller SHALL take the press around its own edge. With a mouse the sizes SHALL stay as they are, at any width.

#### Scenario: The top bar of a phone
- **WHEN** the list is open at 360 by 740 with a finger
- **THEN** each button of the top bar has at least 44 by 44 pixels, and nothing is cut

#### Scenario: A tablet
- **WHEN** the app is open at 820 by 1180 with a finger
- **THEN** the rows of the side bar are at least 44 pixels high

#### Scenario: A narrow window on a computer
- **WHEN** the window is 390 pixels wide and is used with a mouse
- **THEN** the buttons of the top bar have the size they have on the desktop

### Requirement: Large Enough To Read
Where the main pointer is a finger, no text SHALL be smaller than 12 pixels, other than letters inside a small drawing. The text of a field SHALL have at least 16 pixels, so that an iPhone does not zoom in when it is pressed.

#### Scenario: The filter of the list
- **WHEN** a person on an iPhone presses "Filter queue"
- **THEN** the page keeps its size

#### Scenario: A screen that is added later
- **WHEN** a new screen writes a line with 11 pixels
- **THEN** it has 12 on a phone without a word about it in that screen

### Requirement: Clear Of The Edges
The page SHALL use the whole screen of a phone. Everything that can be read or pressed SHALL keep clear of the notch, the round corners and the home bar, upright and turned, on every screen and in every layer that covers the page.

#### Scenario: A phone on its side
- **WHEN** the phone has a notch of 59 pixels at its left and is turned with the list open
- **THEN** the side bar begins next to the notch

#### Scenario: On the Home Screen
- **WHEN** Dusk is open from the Home Screen and the page is scrolled to its end
- **THEN** the last button is above the home bar

### Requirement: No Keys Without A Keyboard
Where the main pointer is a finger, the app SHALL NOT offer the page of keyboard shortcuts or show key caps beside a button. The keys themselves SHALL go on working for a keyboard that is attached.

#### Scenario: The top bar
- **WHEN** the list is open on a phone
- **THEN** the top bar has no button for keyboard shortcuts
