## ADDED Requirements

### Requirement: Nothing goes without a word

Whatever Delete takes SHALL stand above it, and the page SHALL say that it is final and for this browser alone. A notice about an answer that was given long before SHALL name its question.

#### Scenario: Answered again on another device
- **WHEN** words are still in the field of this browser for a question that was answered since elsewhere
- **THEN** they stand there as such, and Delete is offered for them and not without them

#### Scenario: A page that was closed after a press
- **WHEN** a page finds the next day that the answer went out
- **THEN** "Sent" names what it was about

### Requirement: Another thread is another question

An answer SHALL go to the thread that the person read of. When a new list names another one, a press SHALL count only after a moment, and what somebody types SHALL be held with "This has changed", also when a list without any thread came in between.

#### Scenario: A list without a thread in between
- **WHEN** somebody types for one thread, the next list names none and the one after it names another
- **THEN** the card says that this has changed, and sends nothing before they saw the new thread
