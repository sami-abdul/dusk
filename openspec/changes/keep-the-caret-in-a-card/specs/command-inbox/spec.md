## ADDED Requirements

### Requirement: A Field In A Card Keeps The Caret
When the conversation of an open card arrives or grows, the app SHALL keep the caret in the field of the card that the person is in, with all that was typed, and SHALL keep that field where it stands on the screen as far as the length of the conversation allows. What the person opens above the field by a press SHALL stay in sight instead. While the person is in no field, an arriving conversation SHALL bring the question of the card on the screen. Messages that arrive as history SHALL NOT move in one by one.

#### Scenario: Typing before the conversation is there
- **WHEN** a person opens a card on a phone, taps the field of an agent's question and types, and the conversation arrives in the middle of a word
- **THEN** the caret stays in the field, the keyboard stays open, and the next letters stand behind the first ones
- **AND** the field is still on the screen, above the keyboard

#### Scenario: Every field of a card
- **WHEN** a person types into the draft of a card, or into the reply box below the conversation, and the conversation arrives meanwhile
- **THEN** the caret stays in that field, and all that was typed is there

#### Scenario: Something above the field grows later
- **WHEN** a person types into a field, and the full text of a long question or a picture above it comes only then
- **THEN** the field stays where it stands on the screen

#### Scenario: Reading a card
- **WHEN** a person opens a card, is in no field, and the conversation arrives
- **THEN** the card shows its question
- **AND** it does so too when the person was back in the list of cards at that moment and opens the card again

#### Scenario: Earlier messages
- **WHEN** a person has opened a long message in full and loads earlier messages
- **THEN** the message stays open, and the earlier ones stand above without moving in
