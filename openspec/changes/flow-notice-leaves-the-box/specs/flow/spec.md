## ADDED Requirements

### Requirement: The box about an answer that came back has no notice on top of it

While a window shows the box about an answer that did not get through, that window SHALL have no notice about the same answer. Every other window SHALL decide for itself.

#### Scenario: Somebody opens the question while the notice is up

- **WHEN** the box about the answer comes in sight, by "Open" or in any other way
- **THEN** the notice about that answer goes away, and one about several answers goes on about the others, also when a notice about one more answer came after it

#### Scenario: The question is open already

- **WHEN** an answer comes back while its card is open and the box is in sight
- **THEN** no notice about it comes in that window, also not after the card closes

#### Scenario: Nobody can see the box

- **WHEN** the box is scrolled out of sight or another card lies over it
- **THEN** the notice comes as it does elsewhere, for 12 seconds and with "Open"

### Requirement: The guide begins where a fresh install ends

The guide to the list SHALL say that the folder of the settings file may not exist, and give the command that makes it before it shows the file. It SHALL say how to open the file, save it and leave, and that a file in the other settings folder stays the one to use.

#### Scenario: Somebody has just installed the app

- **WHEN** a person without a settings folder follows the guide word for word
- **THEN** each step works, and the app reads the list after the restart
