## ADDED Requirements

### Requirement: The First Seconds On A Slow Network
The page SHALL show the product's mark on the colour of the theme as soon as its first file has arrived, before the stylesheet and the program are there. After 8 seconds it SHALL say under the mark that it is still loading. It SHALL NOT show a part of a screen without its looks. Where everything is there within a third of a second, no mark SHALL show.

#### Scenario: The first opening on a slow network
- **WHEN** Dusk is opened for the first time at 400 kbit per second
- **THEN** the mark is there within 3 seconds, and the list follows without a white page between them

#### Scenario: A wait that is long
- **WHEN** the program has not arrived after 8 seconds
- **THEN** the page says under the mark that Dusk is still loading and opens by itself

### Requirement: Copying At Every Address
Every button that copies SHALL work also where the browser offers the page no clipboard, as at an address that starts with `http`. A button in a window that covers the page SHALL work too, and the field a person was typing in SHALL keep the keyboard. Where copying fails, the button SHALL say so, and the text SHALL stay where it can be selected.

#### Scenario: A draft at a plain address
- **WHEN** a person at `http://` presses "Copy" on a draft
- **THEN** the text is on the clipboard and the button says so

#### Scenario: A code in a card
- **WHEN** a person at `http://` presses the copy button beside a sign-in code
- **THEN** the code is on the clipboard

### Requirement: Dictation Says What It Needs
The microphone SHALL be offered only where the browser can record. Where dictation is set up and the browser does not record, Settings SHALL say that browsers record only at an address that starts with `https` or on the computer itself. When the person refused the microphone, when there is none, or when another program uses it, Dusk SHALL say which of these it is and what to do.

#### Scenario: A phone at a plain address
- **WHEN** dictation is set up and Dusk is open at `http://`
- **THEN** a card has no microphone for a finger, and Settings says what it needs

#### Scenario: Refused
- **WHEN** a person presses the microphone and the browser refuses it
- **THEN** Dusk says that the browser does not let it use the microphone, and where to allow it

### Requirement: A Recording Is Not Lost
A recording SHALL be kept until it is written down, until Dusk refuses it with a reason, or until the person throws it away. When Dusk does not answer, the page SHALL say that the recording waits, and SHALL send it again when Dusk answers. While Dusk is writing down another recording, the page SHALL send the next one again by itself. A recording that Dusk refused with a reason SHALL NOT be sent again by itself, and the reason SHALL be shown.

#### Scenario: The network drops after speaking
- **WHEN** a person stops a recording, the network is gone, and it comes back a minute later
- **THEN** the words are in the reply field without a press

#### Scenario: Not waiting any longer
- **WHEN** a recording waits for Dusk and the person presses "Discard recording"
- **THEN** nothing is sent, and the microphone can be used again

#### Scenario: Two recordings one after the other
- **WHEN** a person stops a second recording while Dusk still writes down the first
- **THEN** both texts arrive without a message about an error
