## ADDED Requirements

### Requirement: The Last Screen Has The Same Choice
The last screen of setup SHALL offer "Off", "Notifications" and "Notifications with sound" with "Play it", with the words and the behaviour of Settings. The choice SHALL stand at "Off" until the person presses another one. A press SHALL count at once, before setup is finished. A replay from Settings SHALL show the choice and change nothing.

#### Scenario: Notifications with sound in setup
- **WHEN** a person presses "Notifications with sound" on the last screen and allows notifications in the browser's own question
- **THEN** the sound plays once with the press, a silent test alert comes by itself, and the screen says that alerts are on in this browser

#### Scenario: Nothing pressed
- **WHEN** a person finishes setup without a press on the choice
- **THEN** no browser asked them anything, and Settings says "Off"
