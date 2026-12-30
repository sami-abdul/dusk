## ADDED Requirements

### Requirement: Independent questions survive both readers
The ordinary question and the additional question from a turn another agent began SHALL remain separate when the history reader checks old cards, when Dusk checks for duplicates or when a plan finds the question on a later card. The additional question SHALL NOT close or take over the ordinary one.

#### Scenario: A report follows an unanswered question
- **WHEN** a report asks a different question, the readers check the thread again and another report asks a third question
- **THEN** the original and third questions remain, including after a restart

### Requirement: A repeated plain question waits once
When another agent starts a turn that repeats a waiting question, Dusk SHALL keep one card and send no further alert. The waiting card SHALL keep its answers, day and Later setting. An ordinary question waiting behind another card SHALL keep its place. A repeated report question SHALL follow its newest message. An answer or manual close SHALL cover every repeat Dusk has seen at that time.

A repeat SHALL have the same words in the same order, apart from capitals, punctuation and a reminder such as “Still open”. The new question SHALL either say it is a repeat in its own line, the sentence or heading immediately above it, or match the entire earlier message word for word. A label such as “Waiting on you:” SHALL drop out of the comparison but SHALL NOT by itself signal a repeat. A list of choices below the question SHALL match or be absent. A cut-off question or one with a new point SHALL count as a different question.

#### Scenario: A report repeats a question in Later
- **WHEN** a report asks the waiting question again
- **THEN** its one card stays in Later without an alert

#### Scenario: A report asks again after Close
- **WHEN** the person closes the waiting card and Dusk later sees another request for the same thing
- **THEN** Dusk shows a new card and alerts once

#### Scenario: A short question depends on its subject
- **WHEN** the agent says the invoice is ready and asks whether to send it, after asking the same words about an offer
- **THEN** Dusk keeps both questions because the preceding sentence changes what “it” means

#### Scenario: A report names another thing
- **WHEN** a report asks the question about chairs again and adds a choice of lamp
- **THEN** the report gets its own card because the earlier question did not cover the lamp

#### Scenario: A report repeats a question moved to another day
- **WHEN** the person has said “Wait until Monday.” and another agent starts a turn that repeats the question
- **THEN** Dusk keeps the day on the card without another alert

#### Scenario: The agent says the question is still open
- **WHEN** a report says “The prices are here. Still open: should I remove the redirect?” while “Should I remove the redirect?” waits
- **THEN** Dusk keeps one card and sends no new alert

#### Scenario: The same words without a reminder
- **WHEN** the report says “The prices are here. Should I remove the redirect?” while “Should I remove the redirect?” waits
- **THEN** Dusk adds a second card and alerts because the message differs and the agent did not say it was a repeat
