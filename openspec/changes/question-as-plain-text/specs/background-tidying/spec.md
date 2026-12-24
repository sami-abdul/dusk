## ADDED Requirements

### Requirement: A Question Reaches the Plan as Plain Text
Dusk SHALL give a question to a plan's program in a form that every program passes on word for word, so that nothing of the person's comes along because a message says so, for every program and version. The model SHALL read what the messages say, and an answer SHALL be shown with the marks the messages had. Dusk SHALL start the program of a plan in one place only. It SHALL tell Claude Code to leave the person's `CLAUDE.md` out.

#### Scenario: Marks in a message
- **WHEN** a waiting message, or a name that goes along with it, holds marks that a program could read as its own
- **THEN** the question says the same to the model, and the program adds nothing of the person's to it

#### Scenario: An amount of money
- **WHEN** a waiting message says "$5,000"
- **THEN** the question tells the model how to read the dollar sign, and the model reads that amount

#### Scenario: Marks in an answer
- **WHEN** the plan's answer repeats such a mark, or the form it was sent in
- **THEN** the person sees the mark
- **AND** so they do when somebody wrote that form as text

#### Scenario: The person's own instructions
- **WHEN** the picked plan is a Claude subscription, its folder has a `CLAUDE.md`, and its Claude Code is new enough to leave that out
- **THEN** no question holds any of it
