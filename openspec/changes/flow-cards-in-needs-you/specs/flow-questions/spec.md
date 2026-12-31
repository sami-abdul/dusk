## ADDED Requirements

### Requirement: A question is answered in Needs you

A question of the list SHALL open in Needs you as the card that the page of Flow has, without a way to close, rank or hide it. Its row SHALL say where it belongs, what is asked in short, and since when, if the list says so. It SHALL carry no group.

#### Scenario: An answer
- **WHEN** the person presses an answer
- **THEN** the card leaves the list and the counts at once, the next one opens, and the notice says "Sent" with Undo

#### Scenario: Undo
- **WHEN** they take it back while they look at Needs you
- **THEN** the question is there again and open, with what was typed

#### Scenario: Not now
- **WHEN** they put it off until a day
- **THEN** it waits in Later until 09:00 on that day, says so, and can be brought back and answered there

#### Scenario: The list comes later
- **WHEN** the card is there before the list, or the list cannot be read
- **THEN** the card shows what the server keeps of the question, without an answer to press, and says why

#### Scenario: The question goes
- **WHEN** a new list does not ask it any more
- **THEN** a notice names it and its card closes, but while something is typed for it the card stays with the words and says that nothing can be sent

#### Scenario: Closed
- **WHEN** an answered question is opened in Closed
- **THEN** it shows what was asked and what was answered, also when the list does not have it any more

#### Scenario: No list
- **WHEN** the person has no list
- **THEN** Needs you loads nothing of Flow
