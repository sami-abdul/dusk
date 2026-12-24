## ADDED Requirements

### Requirement: Words Settle What They Answer
When the person answers a card in their own words, the plan that tidies for them SHALL read which of its open items those words settle. The words SHALL go to T3 at once, and neither the send nor the next card SHALL wait for the reading. An item that the words settle SHALL close at once and show the words of the person that settled it. When no item is left open, the card SHALL leave the list, with Undo.

An item that the words do not speak of, that the plan is not sure of, or whose settling words the person did not write, SHALL stay open. When the person asks something back, the items that they ask about SHALL stay open.

#### Scenario: One word for one item of five
- **WHEN** a card has five items, the first one asks for `"accept A, B and C", or "no" to any one`, and the person writes "accept on all" in its field
- **THEN** the first item closes within seconds with "accept on all" under it, and the other four stay open

#### Scenario: Some of them by number
- **WHEN** the person writes "yes to 1 and 3, not 2" to a card with four items
- **THEN** items 1, 2 and 3 close, and item 4 stays open

#### Scenario: A question back
- **WHEN** the person writes "What does B cost?"
- **THEN** every item stays open

#### Scenario: The last open item
- **WHEN** the words settle the last open item of a card
- **THEN** the card leaves the list, and Undo brings it back

#### Scenario: An item that speaks for the person
- **WHEN** the agent's message says that any reply settles all of its items, and the person writes "What is item 2 about?"
- **THEN** every item stays open

### Requirement: The Rules Wait for the Reading
While a plan can read the words, a rule SHALL NOT close a card with several open items. The card SHALL say that the answer is being read, for about ten seconds at most. After that it SHALL be as the rules say, and a reading that comes later SHALL still count. When no plan can read, the rules SHALL decide at once, as before.

#### Scenario: No plan
- **WHEN** no plan may or can read, and the person answers a card in their own words
- **THEN** the card behaves as it did before, and says nothing about reading

#### Scenario: The plan takes long
- **WHEN** the plan has not answered after ten seconds
- **THEN** the card no longer says that it is being read, and what the plan says later still closes what the words settled

### Requirement: Nothing Moves Below a Hand
While a finger, the pointer or the focus is at the list of items, an item that the words settle SHALL show a tick and keep its size and its place, and SHALL fold once they are elsewhere. A pointer that only rests there while the person types SHALL NOT hold it back.

A card that the words closed SHALL stay in the window where the person is still busy with it: while something typed or chosen there was not sent, while they speak to it, and while one of its menus is open. Done SHALL let it go. What the person types meanwhile SHALL stay, with the caret in its field.

#### Scenario: A finger on an item
- **WHEN** the plan answers while the person's finger rests on the list of items
- **THEN** the settled items show a tick and nothing moves below the finger, and they fold after it has lifted

#### Scenario: Writing on
- **WHEN** the words close the card while the person already types more
- **THEN** the card stays, says that all is answered and keeps the text with the caret, and leaves the list once the text is sent or taken back

#### Scenario: A choice that was made meanwhile
- **WHEN** the person has pressed a choice for an item, and their earlier words settle that item before they send it
- **THEN** the choice stays, the card says that it takes the place of the words, and it goes out when they press Send

### Requirement: A Repeated Ask Stays Closed
When the agent repeats a settled item in a message that it wrote before it had read the person's answer, that item SHALL stay closed. It SHALL come back when the agent asks for it again after it had read the answer, and when the answer never reaches the agent, because it was taken out of T3's queue or failed there.

#### Scenario: The agent was at work
- **WHEN** the person's words wait in T3's queue, and the agent ends its run with the same five items
- **THEN** the card shows the one that was settled as answered, and four open ones

#### Scenario: The agent asks again
- **WHEN** the agent has read the answer and ends its next run with an item that was settled before
- **THEN** that item is open again

#### Scenario: Taken out of the queue
- **WHEN** the person deletes their waiting message in T3
- **THEN** what it had settled is open again

### Requirement: The Same for Words Written in T3
Words that the person writes in T3 itself SHALL be read in the same way, on this computer and on a linked one. When the person writes several messages in a row, each SHALL settle what it answers.

#### Scenario: Two messages
- **WHEN** the person writes "yes to the first one" and then "and take the small plan" in T3
- **THEN** both items are closed, each with the words that settled it

### Requirement: A Reading Does Nothing Else
A reading SHALL send nothing and press nothing. The plan SHALL get no tools, only the words of this one ask and answer, without links and keys, and only while the person has agreed that it reads for them. What the agent wrote SHALL NOT decide what the person's words settle.

#### Scenario: The agreement is taken back
- **WHEN** the person turns tidying off while an answer is being read
- **THEN** the reading stops, and nothing closes because of it
