## ADDED Requirements

### Requirement: The Sample Card Is Like A Real One
The card in setup's sample inbox SHALL be built as a card of the person's own inbox is: a head with its title and where it comes from, the agent's message marked as the one that needs an answer, and the place for the reply. Where it offers to take defaults, it SHALL show each question with its default. It SHALL use words that a person who never used Dusk understands, and SHALL say wherever something seems to be sent or saved that this is a sample. The words beside the card SHALL name its buttons as the card does.

#### Scenario: Taking the defaults
- **WHEN** the person opens the first sample card
- **THEN** it lists two questions of the agent, each with its safe default, above the button that takes both

#### Scenario: Teaching a rule
- **WHEN** the person writes why a card did not need them and presses "Remember and hide"
- **THEN** the card says what their own inbox would do from then on, and that this was a sample and no rule was saved
