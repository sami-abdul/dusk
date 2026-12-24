## ADDED Requirements

### Requirement: A Question in Plain Words Is a Card
When an agent has ended its run with a message that has no closing lines and asks the person for something at its end, the Inbox SHALL show a card for it. Such a message is one whose last paragraph asks a question, whose last list has a question right above it, or whose last list has questions in it. The question marks "?", "？" and "؟" count. A request without a question mark, such as "Let me know which one you prefer", "Tell me whether I should go on", "Please confirm" or "I wait for your go-ahead", SHALL count too. A question mark in code, a quote, a link or a heading SHALL NOT count, and neither SHALL a closing courtesy such as "Let me know if you want pictures too" or "Feel free to ask". The card SHALL show the question as its title and the whole message below it, and take an answer like every other card.

A message that has closing lines SHALL be judged by them alone.

#### Scenario: A choice at the end
- **WHEN** an agent ends its run with "Which one do you want?" and a list of two choices
- **THEN** the Inbox shows a card with that question, and the browser alerts like for any other question

#### Scenario: An answer
- **WHEN** the person answers that card in the Inbox
- **THEN** the answer arrives in the thread in T3 once, and the card closes

#### Scenario: Closing lines say that all is done
- **WHEN** a message asks "Shall I go on?" and ends with `DONE`
- **THEN** there is no card

#### Scenario: A question mark in code
- **WHEN** a message ends with a code block that holds a question mark, and asks nothing itself
- **THEN** there is no card

### Requirement: An Offer Is Quiet
When the agent has finished and its question only offers more work, the card SHALL have the low priority and SHALL NOT send an alert.

#### Scenario: More work on offer
- **WHEN** an agent writes "Everything is done. Want me to add tests as well?"
- **THEN** the card stands at the end of the list and no alert is sent

### Requirement: One Card for One Stop
A question in plain words SHALL have a card only while it is the newest message of its thread and the thread waits for nothing else. While the agent works, while T3 asks something in that thread, while a failed run or closing lines have a card, or while a message of the person waits in the queue, there SHALL be no card for it. When the thread stops at the same question again, its card SHALL come back as it was, without a second alert. A message of the person, or a newer message of the agent, SHALL close it.

#### Scenario: The person answers in T3
- **WHEN** the person writes in that thread in T3
- **THEN** the card closes and Closed says that it was answered in T3

#### Scenario: The run did not end well
- **WHEN** the person stopped the run, or it failed
- **THEN** the text it left behind makes no card of its own

### Requirement: No Old Questions
A question in plain words SHALL make a card only when it was written less than three days before its machine was connected, or later. After an update that brings this rule, the first start with it counts instead of an earlier connection.

#### Scenario: Setup on a computer with old threads
- **WHEN** a person connects T3 with threads whose last message is a question from two weeks ago
- **THEN** none of those is a card, and a question from yesterday is one

### Requirement: Agents That Follow the Kit
On a computer where the kit is installed whose agents write closing lines, a question in plain words SHALL NOT make a card.

#### Scenario: The kit is installed
- **WHEN** the kit's folder exists on the computer Dusk runs on
- **THEN** only closing lines, failed runs and T3's own requests make cards, as before

### Requirement: The Same Number in Setup
For every connected machine, the server SHALL be able to say how many of its cards wait on the person. The number SHALL come from the cards themselves.

#### Scenario: Setup counts what waits
- **WHEN** the import step asks for a machine's threads
- **THEN** it gets the number of cards that the Inbox then shows for that machine
