## MODIFIED Requirements

### Requirement: Only Questions for the Person
A message SHALL count whole only when it ended a run that got through. When the agent went on after it in the same run, or the run failed or was stopped, it SHALL count only when its question speaks to the person or it says that the agent waits for them. In a thread that belongs to the person, a question SHALL count whoever began the run. In a thread an agent or schedule opened, only questions after the person's first message, form answer or feedback with an approval SHALL count. A thread the person or T3's command opened SHALL have no such limit. While a message of the person waits that the agent has not read, a question SHALL have no card.

#### Scenario: An agent talks to itself
- **WHEN** an agent writes "I need the log first." or "Is the build through?" and goes on in the same run
- **THEN** there is no card

#### Scenario: The list is faster than the message
- **WHEN** T3's list says that a run is over before its last message has reached Dusk
- **THEN** a question in the middle of that run makes no card and no alert, and an older question that had no card gets none either until that message is here

#### Scenario: The connection broke during a run
- **WHEN** the person wrote to an agent and the connection breaks while it works on that, and T3 does not name that run any more once the connection is back
- **THEN** the run counts as over, and what the agent asked at the end of a later run has a card

#### Scenario: The person answers in Dusk
- **WHEN** an agent opens a thread, the person answers a T3 form in Dusk and the agent ends that run with a plain question
- **THEN** the question has a card

#### Scenario: The person answers in T3
- **WHEN** the person answers the same form in T3 and the agent ends that run with a plain question
- **THEN** the question has a card

#### Scenario: Another agent asked something
- **WHEN** a report from another agent starts a run in the person's thread and the agent asks "Should I merge it?"
- **THEN** the question has a card and a later report leaves it open

#### Scenario: Only agents have written
- **WHEN** an agent opens a thread and its agent asks a plain question before the person has written there
- **THEN** the question has no card and stays closed after the person's first message

#### Scenario: The person wrote earlier
- **WHEN** the person has written in a thread that an agent opened and another agent starts a later run that ends in a plain question
- **THEN** the new question has a card

#### Scenario: The run was stopped
- **WHEN** a run is stopped right after "Should I publish it now, or wait until Monday?"
- **THEN** the question has a card

#### Scenario: First words with an approval
- **WHEN** the first thing the person writes in a thread an agent or schedule opened is feedback on an approval
- **THEN** a question from before the feedback stays closed and a question at the end of that same run has a card

#### Scenario: A report leads to a new question
- **WHEN** another agent starts a run that ends with a new question while a card still waits
- **THEN** the new question replaces the old one, alerts once, and Closed says that a newer question took its place

### Requirement: No Old Questions
A question in plain words SHALL make a card only when it was written less than three days before its machine was connected for the first time, or later. After an update that brings this rule, the first start with it counts instead of an earlier connection.

A question that only becomes visible because another agent started its run SHALL follow the same three-day limit from the first start after this update. A question from before that start SHALL arrive without an alert. Other questions SHALL keep their earlier limits.

#### Scenario: Setup on a computer with old threads
- **WHEN** a person connects T3 with threads whose last message is a question from two weeks ago
- **THEN** none of those is a card, and a question from yesterday is one

#### Scenario: Connected again
- **WHEN** T3 had signed Dusk out for a week, and the person connects the machine again
- **THEN** what its agents asked in that week is on the list

#### Scenario: A computer already connected before the update
- **WHEN** the update finds two questions the earlier rule skipped, one from yesterday and one from four days ago
- **THEN** the first arrives quietly, the second stays out, and a new question after the update alerts as usual
