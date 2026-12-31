## ADDED Requirements

### Requirement: One Reading of a Flow List
The place of each entry of a Flow list, the question that stands there, who gets its answer, and whether an answer still stands SHALL come from the same pure functions in the server and the browser. A question SHALL be known by its ID alone, apart from the IDs of points and changes. These rules SHALL have an entry point of their own, so that a page without a list does not load them.

#### Scenario: Question whose text got shorter
- **WHEN** the program writes a question again with the same ID and a shorter text
- **THEN** both sides count it as the same question, and an answer given before still stands

#### Scenario: Question and point with one ID
- **WHEN** a question has the same ID as a point
- **THEN** an answer to the question does not count as one to the point

#### Scenario: Question that came after the page was read
- **WHEN** an answer names a point, and an agent has asked a question of its own there since
- **THEN** the answer has no place any more, so that it never goes out as one to a question that the person did not see

#### Scenario: Another reason with the same answers
- **WHEN** an answer names an entry and the reason that the person saw there, and the entry has another reason now
- **THEN** the answer has no place any more, also when the standard question of the new reason has an answer with the same words

#### Scenario: Answer older than a day
- **WHEN** 24 hours have passed since the person answered a question that is still in the list
- **THEN** the answer stands no longer and the question is open again

#### Scenario: List without a thread
- **WHEN** the list names no thread
- **THEN** every entry has its place and its question, and nobody who gets an answer

#### Scenario: Time that is a day alone
- **WHEN** the list gives a day without an hour, such as `2027-03-02`
- **THEN** it is midnight of that day where the rule runs, so that a page in California names the same day
