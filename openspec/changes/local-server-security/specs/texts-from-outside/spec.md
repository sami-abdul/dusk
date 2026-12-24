## ADDED Requirements

### Requirement: One message never takes the page away

The page draws texts that other people and their agents wrote. An error in the drawing of one message SHALL stay inside that message, which then SHALL show as it was written, and everything around it SHALL stay in use. A text SHALL show as it was written from the start when its marks stand deeper in each other than anybody writes them, when it is as long as a log, or when it holds more blocks of code than a message can. Of the files a message names, a hundred at most SHALL open as cards, and the others SHALL stay in their line of text. When a whole view fails, the page SHALL say so there and leave the other views to open.

#### Scenario: Marks thousands deep

- **WHEN** a message holds quotes or lists that stand thousands deep in each other
- **THEN** it shows as it was written
- **AND** the person can open, answer and dismiss every card as before, also after a reload

#### Scenario: A whole log

- **WHEN** the person opens the whole text of a message with half a million characters
- **THEN** it shows as it was written, and the page answers again within a moment

#### Scenario: An ordinary message

- **WHEN** a message holds lists in lists, quotes in quotes, tables, dividers and code as people and agents write them
- **THEN** it is drawn as before
