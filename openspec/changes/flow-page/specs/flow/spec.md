## ADDED Requirements

### Requirement: Page only with a list
The web app SHALL show Flow as a page of its own while the snapshot names a list, and nothing of it otherwise.

#### Scenario: No list
- **WHEN** the snapshot has no Flow data
- **THEN** there is no tab, the phone's bar has five places, `?view=flow` leads to Needs you, nothing asks for the list and the code of the page is not loaded

#### Scenario: Dusk starts again
- **WHEN** a list was there and the snapshot names none for a moment, as after a start of the server
- **THEN** the page, its tab, the open card and the typed words stay for 30 seconds, and a page that opens at `?view=flow` waits five seconds with a quiet line before it leads to Needs you

#### Scenario: Another reading
- **WHEN** the snapshot names another revision than the page holds
- **THEN** the page reads the list again, shows the old one meanwhile, and keeps what is open and what is typed

#### Scenario: List that cannot be read
- **WHEN** reading the list fails
- **THEN** the page says so, offers another try and goes on showing the list it has

#### Scenario: Old list
- **WHEN** the program wrote the list more than an hour ago, or more than five minutes in the future
- **THEN** the time at the top stands out

### Requirement: Work at a glance
The page SHALL count points by state in each part and at each step, name where most work is stuck, and list what a color, a step, a question mark or a group holds after one press. Views without anything in them SHALL have no tab. Entries that the server left out SHALL stand at the foot, each with its reason.

#### Scenario: Stuck on the way
- **WHEN** a point is stuck after the step "Reviewed"
- **THEN** the page and its card say that it is stuck on the way to the step that follows, under the name that the list gives it

#### Scenario: Seven steps in a narrow place
- **WHEN** a product has seven steps with names of up to 21 letters and its card is as wide as a phone
- **THEN** every name stands there in full and no word is broken

### Requirement: Answers from Flow
A press on an answer SHALL send it together with what is typed in the field, exactly once, to the thread that the list names. The page SHALL say "Sent" with Undo for five seconds, and the row SHALL say "Answered" at once, in every window.

#### Scenario: Undo
- **WHEN** the person presses Undo in time
- **THEN** nothing goes out, and the question is open with the typed words in the field

#### Scenario: Refused
- **WHEN** the server refuses an answer
- **THEN** the page says that nothing was sent and why, and the question is open with the typed words in the field

#### Scenario: No answer from the server
- **WHEN** a press gets no answer, its page closes, or the server has no list yet after a start
- **THEN** the page tries the same press again or takes it back, so that it goes out once or not at all, and no typed word is lost

#### Scenario: Did not get through
- **WHEN** an answer comes back later
- **THEN** a notice says so and opens the question, whose card shows what was answered, why it came back and the typed words in the field

#### Scenario: Answer from yesterday
- **WHEN** a question is still in the list a day after its answer
- **THEN** it is open again and says when it was answered, and with what

#### Scenario: Nobody to answer
- **WHEN** the list names no thread
- **THEN** the card shows the question and says that an answer has nowhere to go, without a button or a field

#### Scenario: No conversation behind the card
- **WHEN** a card of Flow opens
- **THEN** nothing asks T3 for the history of a thread
