## ADDED Requirements

### Requirement: A Question Reaches the Plan as Plain Text
Dusk SHALL give a question to a plan's program in a form that every program passes on word for word, so that what people wrote is text and nothing else, for every program and version. The model SHALL read what the messages say, and an answer that repeats their words SHALL be shown the way the messages had them. Dusk SHALL start the program of a plan in one place only. Claude Code SHALL start without the person's `CLAUDE.md`.

#### Scenario: Marks in a message
- **WHEN** a waiting message, or a name that goes along with it, holds marks that a program could read as its own
- **THEN** the question says the same to the model, and the program adds nothing to it

#### Scenario: An amount of money
- **WHEN** a waiting message says "$5,000"
- **THEN** the question says it the same way

#### Scenario: Marks in an answer
- **WHEN** the plan's answer repeats such a mark
- **THEN** the person sees the mark as the message had it

#### Scenario: The person's own instructions
- **WHEN** the picked plan is a Claude subscription and its folder has a `CLAUDE.md`
- **THEN** no question holds any of it
