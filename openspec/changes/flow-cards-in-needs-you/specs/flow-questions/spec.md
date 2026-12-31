## ADDED Requirements

### Requirement: A question is answered in Needs you

A question of the list SHALL open in Needs you as the card that the page of Flow has, without a way to close, rank or hide it. Its row SHALL say where it belongs, what is asked in short, and since when, if the list says so. It SHALL carry no group.

#### Scenario: An answer
- **WHEN** the person presses an answer
- **THEN** the card leaves the list and the counts at once, the next one opens, and the notice says "Sent" with Undo

#### Scenario: Undo
- **WHEN** they take it back while they look at Needs you
- **THEN** the question is there again and open, with what was typed. One that was answered in Later is there again in Later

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

### Requirement: A card that opens by itself takes no press at first

When a card of Needs you goes after an answer, after "Not now" or by itself, and another one opens in its place, that one SHALL take no press and no key that acts on it for the first 700 ms, whatever kind of card it is.

#### Scenario: A double press on the last question
- **WHEN** the person presses an answer or "Not now" twice within a moment, and an ordinary card opens under the second press
- **THEN** nothing of that card goes out

#### Scenario: Back at once on a phone
- **WHEN** the person answers on a phone and presses Back right after
- **THEN** the list is there at once, because that press sends nothing

#### Scenario: One card closed after the other
- **WHEN** the person closes or hides cards one after the other
- **THEN** each press counts at once, because it tells nobody anything and has Undo

### Requirement: An answer goes out on the newest list alone

An answer SHALL go out only on the newest list, in Needs you and on the page of Flow.

#### Scenario: A newer list is on its way
- **WHEN** the person presses an answer before the newest list is here
- **THEN** the press waits, and goes out once that list asks the same, with the same answers, of the same thread

#### Scenario: It asks something else
- **WHEN** the question, its answers or its thread are others by then
- **THEN** nothing goes out, a notice says so, and the card shows what is asked now

#### Scenario: The newest list cannot be read
- **WHEN** the newest list cannot be read
- **THEN** the card says that it shows the one before, and holds its answers until the list is here
