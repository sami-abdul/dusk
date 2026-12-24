## ADDED Requirements

### Requirement: A Question in Plain Words Is a Card
When an agent has ended its run with a message that has no closing lines and asks the person for something, the Inbox SHALL show a card for it. A message asks when it puts a question to the person, asks for an answer without a question mark, names what the agent needs from the person before it can go on, or says that it goes on once the person has said or done something. It SHALL count wherever it stands in the message, also above a list of choices or above reasons. The question marks "?", "？" and "؟" count.

Words in code, quotes, links and tables SHALL NOT count. Neither SHALL a question that the message answers itself, a sentence about what an app asks or needs, nor a closing courtesy such as "Let me know if you want pictures too" or "Feel free to ask".

The card SHALL show what is asked as its title and the whole message below it, and take an answer like every other card. A message that has closing lines SHALL be judged by them alone.

#### Scenario: A choice at the end
- **WHEN** an agent ends its run with "Which one do you want?" and a list of two choices
- **THEN** the Inbox shows a card with that question, and the browser alerts like for any other question

#### Scenario: A request without a question mark
- **WHEN** an agent ends its run with "I haven't sent the mail yet. Tell me which date is right and I'll send it."
- **THEN** the Inbox shows a card for it, and the browser alerts

#### Scenario: Something the agent lacks
- **WHEN** an agent ends its run with "To finish the invoice I need:" and a list of two things
- **THEN** the card names both

#### Scenario: A report about a form
- **WHEN** a message says "The form needs your name. Nothing is sent until you press the button." and asks nothing itself
- **THEN** there is no card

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
When the message says that the asked work is done and only offers more, a card for it SHALL have the low priority and SHALL NOT send an alert. An offer that asks nothing, such as "I can add tests if you like", SHALL NOT make a card.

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
