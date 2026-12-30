## ADDED Requirements

### Requirement: Each answer fits its question
The inbox SHALL show the full text of every offered answer inside its button and its question, including a word wider than the button. A recommendation SHALL affect emphasis only. Short answers SHALL keep their size and position.

#### Scenario: A long alternative
- **WHEN** a question offers a short recommendation and a long alternative on a narrow screen
- **THEN** the alternative wraps, its focus ring encloses the whole answer and the person can choose it with the keyboard
- **AND** "Something else" and "Not now" each stay on one line

#### Scenario: Several answers on a card
- **WHEN** a card has several questions and one offers four long answers or a word without spaces
- **THEN** each answer stays within its own question and the person can select answers before sending them together
