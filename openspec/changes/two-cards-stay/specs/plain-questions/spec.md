## ADDED Requirements

### Requirement: Independent questions survive both readers
The ordinary question and the additional question from a turn another agent began SHALL remain separate when the history reader checks old cards, when Dusk checks for duplicates or when a plan finds the question on a later card. The additional question SHALL NOT close or take over the ordinary one.

#### Scenario: A report follows an unanswered question
- **WHEN** a report asks a different question, the readers check the thread again and another report asks a third question
- **THEN** the original and third questions remain, including after a restart

### Requirement: A repeated plain question waits once
While the same question waits in the thread, a repeat SHALL add no card or alert. The waiting card SHALL keep its answers, day and Later setting. An ordinary question waiting behind another card SHALL keep its place. A repeated report question SHALL follow its newest message. Dusk SHALL compare every new question with the waiting ones, without the preceding explanation. A new point SHALL count as a different question. An answer or manual close SHALL cover every repeat Dusk has seen at that time.

#### Scenario: A report repeats a question in Later
- **WHEN** a report asks the waiting question again
- **THEN** its one card stays in Later without an alert

#### Scenario: A report asks again after Close
- **WHEN** the person closes the waiting card and Dusk later sees another request for the same thing
- **THEN** Dusk shows a new card and alerts once
