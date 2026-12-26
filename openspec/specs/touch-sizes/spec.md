# touch-sizes Specification

## Purpose
How large things to press and to read are for a finger, and what they keep clear of.

## Requirements

### Requirement: Large Enough For A Finger
Where the main pointer is a finger, every button, menu row, option, tab, field and link that stands on its own SHALL take a press on at least 44 by 44 pixels, or on 40 in a glass control. A link inside a sentence keeps the height of its line. A control that looks smaller SHALL take the press around its own edge. With a mouse the sizes SHALL stay as they are, at any width.

#### Scenario: The top bar of a phone
- **WHEN** the list is open at 360 by 740 with a finger
- **THEN** each button of the top bar has at least 44 by 44 pixels, and nothing is cut

#### Scenario: A tablet
- **WHEN** the app is open at 820 by 1180 with a finger
- **THEN** the rows of the side bar are at least 44 pixels high

#### Scenario: An issue in Workstreams
- **WHEN** a project is unfolded on a phone and a person presses 10 pixels above or below the title of an issue
- **THEN** the issue opens, and a review below the title opens when that is what is pressed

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

#### Scenario: A part of the page that could not be loaded
- **WHEN** a notice says so on a phone
- **THEN** it stands above the bar with the five screens, and beside the notch of a turned phone

### Requirement: Room For The List On A Turned Phone
On a phone that lies on its side the tabs of the list, its filter and "Select" SHALL share one line, also between a notch and the edge across from it, and the four actions for selected cards SHALL share one row. The side bar names the list there, so the heading SHALL be for screen readers alone.

#### Scenario: The list on its side
- **WHEN** the list is open at 844 by 390 with a finger, below a notice about a sign-in
- **THEN** two whole cards can be read

#### Scenario: Two cards are selected
- **WHEN** two cards are selected at that size
- **THEN** all four actions stand in one row, and a whole card can be read below them

### Requirement: Whole Words In Narrow Rows
A row SHALL NOT tear a word from what it belongs to, and SHALL NOT put a single tab on a line of its own at 360 pixels or wider.

#### Scenario: The tabs of Settings
- **WHEN** Settings is open at 360 pixels
- **THEN** its four tabs stand on one line, by their names alone

#### Scenario: Quiet hours in setup
- **WHEN** the step about alerts is open at 360 pixels
- **THEN** the word "to" stands beside the time it belongs to

### Requirement: No Keys Without A Keyboard
Where the main pointer is a finger, the app SHALL NOT offer the page of keyboard shortcuts or show key caps beside a button. The keys themselves SHALL go on working for a keyboard that is attached.

#### Scenario: The top bar
- **WHEN** the list is open on a phone
- **THEN** the top bar has no button for keyboard shortcuts
