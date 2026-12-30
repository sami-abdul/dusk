## ADDED Requirements

### Requirement: Independent questions survive both readers
The ordinary question and the additional question from a turn another agent began SHALL remain separate when the history reader checks old cards, when Dusk checks for duplicates or when a plan finds the question on a later card. The additional question SHALL NOT close or take over the ordinary one.

#### Scenario: A report follows an unanswered question
- **WHEN** a report asks a different question, the readers check the thread again and another report asks a third question
- **THEN** the original and third questions remain, including after a restart

### Requirement: A repeated plain question waits once
When another agent starts a turn that repeats a waiting question, Dusk SHALL keep one card and send no further alert. The waiting card SHALL keep its answers, day and Later setting. An ordinary question waiting behind another card SHALL keep its place. A repeat SHALL leave every other waiting question unchanged. A question the person moved to another day or opened again SHALL keep its original message. Other report questions SHALL follow their newest message. An answer or manual close SHALL cover every repeat Dusk has seen at that time.

A repeat SHALL have the same words in the same order, apart from capitals, punctuation and a reminder such as “Still open”. The report SHALL say that the question still waits in its own line or the sentence or heading immediately above it. Only “reminder”, “unanswered”, or “still” followed by “open”, “waiting”, “unanswered”, “undecided”, “pending” or “outstanding” with at most two words between SHALL signal a reminder. “I still need your approval” and “Same question as before” SHALL NOT suffice. A label such as “Waiting on you:” SHALL drop out of the comparison but SHALL NOT by itself signal a repeat. All text below the question SHALL match or be absent, including lists and separate paragraphs. A cut-off question or a report that asks for anything else SHALL count as a different question.

Once a report reminds the person about an ordinary question, a different question SHALL NOT replace it. The person can still answer or close it. When a later ordinary turn asks the same question in the same words and the text below matches or is absent, the newer question SHALL take the earlier one’s place and stay just as long. Closing lines and DONE in the question's own run SHALL still settle it as before. When a plan finds that a reply left a question unanswered, Dusk SHALL ignore remembered reminders when restoring questions and accepting replies.

#### Scenario: A schedule asks about a lamp after a reminder
- **WHEN** a report reminds the person about the redirect and a scheduled turn then asks which lamp to order
- **THEN** both questions and any separate report question stay open, even if Dusk reads the reminder and the schedule together after time offline. An answer on the card of either leaves the others open.

#### Scenario: A report repeats a question in Later
- **WHEN** a report asks the waiting question again
- **THEN** its one card stays in Later without an alert

#### Scenario: A report asks again after Close
- **WHEN** the person closes the waiting card and Dusk later sees another request for the same thing
- **THEN** Dusk shows a new card and alerts once, even if the person moved the original to another day or reopened it before closing it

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
- **WHEN** two turns about different changes both end with the single message “Should I merge it?”
- **THEN** Dusk adds a second card and alerts because the agent did not say the question still waits

#### Scenario: A reminder follows another report
- **WHEN** the person has a question about a page and a report asks about chairs, then a later report reminds them about the page
- **THEN** both original cards stay open without another alert, even after a restart

#### Scenario: The person opened a report question again
- **WHEN** the person opens a closed question again, then a report reminds them about it and another asks something else
- **THEN** the reopened card and the new question both stay on the list

#### Scenario: A reminder arrives while Dusk reads an answer
- **WHEN** a report asks again while the person's earlier words are on their way or a plan is reading them
- **THEN** the report gets its own card and stays open when the earlier answer closes the original
