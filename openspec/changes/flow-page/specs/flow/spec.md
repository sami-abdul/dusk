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

### Requirement: Nothing moves under somebody who types
While something is typed or spoken for a question, the page SHALL keep that question, its field and the words, whatever a new list brings, and SHALL send nothing for a question that has changed or gone.

#### Scenario: Another question
- **WHEN** a new list asks something else there, or brings another reason
- **THEN** a line says that it has changed, and Enter, the arrow, an answer and the button of that line all show it as it is now, with the words and the keyboard in its field

#### Scenario: Entry gone
- **WHEN** a new list does not have the entry any more
- **THEN** its field stays with the words, and only the sending is off

#### Scenario: No thread any more
- **WHEN** a new list names no thread while something is typed
- **THEN** the field stays with the words, nothing can be sent, and the line above it says why

#### Scenario: Nothing typed
- **WHEN** a new list asks something else and nothing is typed
- **THEN** the new question shows at once

#### Scenario: Narrowed list
- **WHEN** the chosen reason, or everything that the program gave up on, is not in the new list any more
- **THEN** all rows show again

### Requirement: Ways to Flow
Key 6 SHALL open Flow and the search SHALL find it by its name and the names of its tabs, both only while there is a list. Keys 1 to 5 SHALL lead where they led before.

#### Scenario: Back on a phone
- **WHEN** the card of a named point lies on a question and the person goes back
- **THEN** that card closes and the question stays

### Requirement: Answers from Flow
A press on an answer SHALL send it together with what is typed in the field, exactly once, to the thread that the list names. The page SHALL say "Sent" with Undo for five seconds, and the row SHALL say "Answered" at once, in every window.

#### Scenario: Undo
- **WHEN** the person presses Undo in time
- **THEN** nothing goes out, and the question is open with the typed words in the field

#### Scenario: Undo that takes long
- **WHEN** Undo gets its answer after two seconds, after the person pressed anything else, or on another load of the page
- **THEN** the page stays where it is, and a notice says that the answer was taken back and offers to open the question

#### Scenario: Undo that was cut off
- **WHEN** the page closes before its Undo had an answer, and the server still shows the answer
- **THEN** the next page asks for it again within two seconds

#### Scenario: Undo too late
- **WHEN** the server no longer holds the answer back
- **THEN** the notice with Undo goes away, also under a resting pointer

#### Scenario: Double click
- **WHEN** a second press comes less than 700 ms after another question opened in the card, by the time at which it was made
- **THEN** it sends nothing

#### Scenario: Refused
- **WHEN** the server refuses an answer
- **THEN** the page says that nothing was sent and why, and the question is open with the typed words in the field

#### Scenario: No answer from the server
- **WHEN** a press gets no answer or its page closes
- **THEN** the page tries the same press again or takes it back, so that it goes out once or not at all, and no typed word is lost

#### Scenario: Did not get through
- **WHEN** an answer comes back later
- **THEN** a notice says so once, and its button leads to what was answered, why it came back and the typed words, also when the question is not in the list any more

#### Scenario: Nobody knows whether it arrived
- **WHEN** an answer comes back that is not sure
- **THEN** the notice and the card say "Not sure it arrived" and not that it did not get through

#### Scenario: Several come back
- **WHEN** several answers come back at the same look
- **THEN** one notice says how many, and its button leads to all of them

#### Scenario: Left over
- **WHEN** an answer came back, or words stand in a field in this browser, for something that the list does not ask any more, and no open card has that field
- **THEN** a line under the sentence says so in every view, also when no view is left, and leads to all of them, each with what was answered and typed

#### Scenario: Deleted
- **WHEN** the person deletes one of them
- **THEN** its words leave this browser, and this browser does not count that answer any more, also after it loads again

#### Scenario: Words for another question
- **WHEN** an entry asks something else than when the words for it were written
- **THEN** they stand beside the question, and its field stays as it is, also when the card closed while a line said that the question has changed

#### Scenario: Answer from yesterday
- **WHEN** a question is still in the list a day after its answer
- **THEN** it is open again and says when it was answered, and with what

#### Scenario: Nobody to answer
- **WHEN** the list names no thread
- **THEN** the card shows the question and says that an answer has nowhere to go, without a button or a field

#### Scenario: No conversation behind the card
- **WHEN** a card of Flow opens
- **THEN** nothing asks T3 for the history of a thread
