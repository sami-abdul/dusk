## ADDED Requirements

### Requirement: Words Settle What They Answer
When the person answers a card in their own words, the plan that tidies for them SHALL read which of its open items those words settle. The words SHALL go to T3 at once, and neither the send nor the next card SHALL wait for the reading. An item that the words settle SHALL close at once and show the words of the person that settled it. When no item is left open, the card SHALL leave the list, with Undo.

An item that the words do not speak of, that the plan is not sure of, or whose settling words the person did not write, SHALL stay open. When the person asks something back, the items that they ask about SHALL stay open.

A draft of a message to somebody and a question in T3's own form SHALL keep their buttons, and no words settle them.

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
- **WHEN** the words settle the last open item of a card with several items
- **THEN** the card leaves the list, and Undo brings it back

#### Scenario: A card with one item
- **WHEN** the person answers a card that asks one thing
- **THEN** it leaves the list as soon as the answer is sent, as before, and comes back when the plan is sure that nothing was settled

#### Scenario: An item that speaks for the person
- **WHEN** the agent's message says that any reply settles all of its items, and the person writes "What is item 2 about?"
- **THEN** every item stays open

### Requirement: Lines With the Numbers of the Items
When a message consists of lines that each begin with the number of an item on the card, each such line SHALL settle its item as soon as T3 has the message, whether or not a plan can read. An item without a line SHALL stay open.

A line that puts its item off, asks something or could mean something else SHALL NOT settle it by itself. A plan SHALL read such a message, and when none can, the other lines SHALL count. A bare "ok" SHALL count as such a line where only the person can do what the item asks for.

A line that the person types for an item SHALL count more than a button that they press for the same item and send with it, `Not now` as well as an answer. The agent SHALL get the line without what the button says.

#### Scenario: Five lines for five items
- **WHEN** a card has five items, and the person answers "1. yes" to "5. Tuesday" in five lines while the agent is busy and the message waits in T3's queue
- **THEN** all five close at once and the card leaves the list, on this computer and over a link, and no plan is asked

#### Scenario: Four lines for five items
- **WHEN** the person answers four of the five in this way
- **THEN** these four close at once, and the fifth stays open

#### Scenario: A line that is no answer
- **WHEN** one of the lines is "3. later" or "3. ?"
- **THEN** the plan reads the message, and item 3 stays open unless the plan is sure that it is settled

#### Scenario: A button and a line for the same item
- **WHEN** the person presses `Not now` on the first of three items, types "1. Move to Tuesday next week." and a line for each of the other two, and sends both
- **THEN** the first stays open under that Tuesday, the other two close at once, and the agent gets the three lines alone

#### Scenario: A line that asks, beside a button
- **WHEN** the person has chosen an answer for item 1 and types "1. which one is cheaper?"
- **THEN** the agent gets the question alone, and item 1 stays open

### Requirement: The Rules Wait for the Reading
While a plan can read the words, a rule SHALL NOT close a card with several open items. The card SHALL say that the answer is being read, for about ten seconds at most. After that it SHALL be as the rules say, and a reading that comes later SHALL still count. When no plan can read, the rules SHALL decide at once, as before.

#### Scenario: No plan
- **WHEN** no plan may or can read, and the person answers a card in their own words
- **THEN** the card behaves as it did before, and says nothing about reading

#### Scenario: The plan takes long
- **WHEN** the plan has not answered after ten seconds
- **THEN** the card no longer says that it is being read, and what the plan says later still closes what the words settled

#### Scenario: The rules after the wait
- **WHEN** the plan has not answered after ten seconds, and the card asks several things
- **THEN** all of it stays open, as it does without a plan, and what the plan says later still counts

#### Scenario: Alerts
- **WHEN** an agent asks again while the person's answer to the same items is being read
- **THEN** no alert goes out until that is known, and none for an item that the words settled

### Requirement: Going On After an Answer
The person SHALL be able to write more on a card that their words closed, and in T3. It SHALL go to the same agent, and the card SHALL stay closed unless the person asks something about an item, takes it back or puts it off. Then that item SHALL be open again, and all others SHALL stay as they were. When no plan can read it and the rules take it for a question, all that words had settled SHALL be open again. What the person writes in T3 once the agent has gone on with the answer SHALL open nothing.

What the person wrote to one ask SHALL count in the order in which they wrote it, however long each message takes to read. What they press on an item, `Not now` as well as an answer, SHALL count more than words that they wrote before it.

An answer that waited for a connection SHALL NOT reach the agent after something the person wrote later about the same ask. It SHALL stay with the person, together with the newer words.

#### Scenario: Thanks
- **WHEN** the words closed the card, and the person writes "thanks" on it
- **THEN** the message goes to the agent and the card stays closed

#### Scenario: A question after it
- **WHEN** the words closed the card, and the person writes "wait, what does B cost?" on it or in T3
- **THEN** the message goes to the agent and the card is back with that item open, and the others still settled

#### Scenario: Two messages right after each other
- **WHEN** the person writes "yes to 1 and 2" and then "wait, what does 2 cost?"
- **THEN** item 1 is settled and item 2 is open, whichever message is read first

#### Scenario: Not now on a card that has just closed
- **WHEN** the words close the card while the person has chosen `Not now` for one of its items, and they press Send
- **THEN** the card is back with that item open, and the others still settled

#### Scenario: The agent has gone on
- **WHEN** the agent has read the answer and says what it does next, and the person asks something in T3 after that
- **THEN** the card stays closed

#### Scenario: An older answer comes through
- **WHEN** a phone without a connection keeps "yes, send it" for twenty minutes, and the person has written "wait until tomorrow" on their computer since
- **THEN** the older answer is not sent, and the phone shows the newer words and asks the person to look again

### Requirement: Words for One of Several Asks
An answer from a card SHALL count for the ask of that card. Words in T3 SHALL count for the ask that the line above them names, as every Dusk writes it, and without such a line for what the agent had asked last by then, in closing lines or in plain words. Numbers in the words SHALL be the numbers of that ask. In any other ask the words SHALL settle only an item that is the same there.

The line SHALL name an ask only when it is, word for word, what its card is called or one of its items. When one known ask has it, the words SHALL be for that one. When several have it that are the same ask once more, they SHALL be for the latest. When several have it that differ, the words SHALL settle nothing in any of them, and each of them SHALL stay when the words move something. When no known ask has it, the words SHALL count for none.

#### Scenario: Dusk on another computer
- **GIVEN** an ask that waits for the day it was moved to, and a newer ask of the same agent
- **WHEN** the person answers items 1 and 2 of the older one in Dusk on another computer
- **THEN** items 1 and 2 of the older ask are settled, and the newer ask stays as it is

#### Scenario: The same item in two asks
- **GIVEN** an ask with "Call the bank" and "Sign the lease", and a newer one with "Sign the lease" and "Pick a colour"
- **WHEN** the person presses Done on "Sign the lease" of either one in Dusk on another computer
- **THEN** both asks stay open here with all their items, until the agent goes on or the person answers here

#### Scenario: An ask that is not known here
- **WHEN** no ask that is known here has the line above an answer from another computer
- **THEN** the answer settles nothing here

#### Scenario: A question in plain words
- **WHEN** the agent asks two things in plain words after an ask, and the person answers them with "1. Yes" and "2. Fish" in T3
- **THEN** the lines settle nothing in the ask before it

### Requirement: An Item Moved to Another Day
When the person's words put an item off to a day that they name or that follows from their words, the item SHALL stay open under that day, with a time only when they named one. Its card SHALL stand in the list where that day puts it, and SHALL NOT look pressing because of what the item was before. An item that earlier words had settled SHALL open again under the day. The item SHALL say "Moved to" and the day, show the words and offer Undo, which gives it its old day back. It SHALL keep its buttons and count as open, and a press on all defaults SHALL leave it out.

Such words are no answer when the person types them on the item itself either: the item SHALL stay open, and the agent SHALL get them behind the number of the item. Words typed beside a button SHALL be read for each item that the buttons leave open, and words that move something also for an item that goes on `Not now` in the same message.

Of several days for one item the one that was written last SHALL count. An answer to the item SHALL take the day away, `Not now` SHALL leave it as it is, and "later" without a day SHALL change nothing. Neither the agent's closing words nor the word rules SHALL close a moved item, also when the agent is done before the plan has read the words. A newer ask of the agent for the same SHALL take its place.

A day SHALL count only when the calendar has it, when it is no earlier than the words and no more than a year after them, and when the words that name it stand in the message. Without a plan an exact date in a line with the item's number SHALL count, and any other wording SHALL leave the item open as it was. Words that never reach the agent SHALL move nothing.

#### Scenario: Next week
- **WHEN** the person writes "1. Move to Tuesday next week." on a card with three items, and answers the other two
- **THEN** these two close, and the first stays open and says "Moved to" with that Tuesday and the words

#### Scenario: The others, beside a button
- **WHEN** the person presses `Done` on the first of three items, types "Move the others to Tuesday next week." and sends both
- **THEN** the first closes, the other two stay open under that Tuesday, and the agent gets "1. Done." with the words below it

#### Scenario: In the field of the item
- **WHEN** the person types "Move to Tuesday next week" as their answer to the second item
- **THEN** the page says before they send it that the item stays open, the agent gets "2. Move to Tuesday next week", and the item goes under that Tuesday

#### Scenario: Back to the old day
- **WHEN** the person presses Undo beside it
- **THEN** the item has its old day again, and stays open

#### Scenario: Another day since then
- **WHEN** the person presses Undo beside a day, and later words have given the item another one by then
- **THEN** the newer day stays, and the page says that nothing was moved back

#### Scenario: Without a plan
- **WHEN** no plan can read, and the person writes "1. Move to Tuesday next week."
- **THEN** the item stays open under its old day, and nothing closes it

### Requirement: Nothing Moves Below a Hand
While a finger, the pointer or the focus is at the list of items, an item that the words settle SHALL show a tick and keep its size and its place, and SHALL fold once they are elsewhere. An item that later words open again SHALL stay folded there and say that it is open again, and SHALL open once they are elsewhere, or when the person presses it. An item that the words move to another day SHALL show that day once they are elsewhere. A pointer that only rests there while the person types SHALL NOT hold it back, but while they type in the field of an item, no item of the list SHALL change its size.

A card that the words closed SHALL stay in the window where the person is still busy with it: while something typed or chosen there was not sent, while something that they wrote to it is being read, while they speak to it, and while one of its menus is open. Done, Snooze, Hide and Priority SHALL let it go. What the person types or chooses meanwhile SHALL stay, with the caret in its field.

#### Scenario: A finger on an item
- **WHEN** the plan answers while the person's finger rests on the list of items
- **THEN** the settled items show a tick and nothing moves below the finger, and they fold after it has lifted

#### Scenario: A question back below the pointer
- **WHEN** the person asks something back about an item that their words had settled, and the pointer is at the list when the plan has read it
- **THEN** nothing below the pointer moves and the item says "Open again", and it opens after the pointer has left, or at a press

#### Scenario: An answer in a field below
- **WHEN** the plan answers while the person types their own answer for the second item, and their words settled the first
- **THEN** the first one shows a tick and keeps its size, so the field stays below the caret, and it folds after they have left the field

#### Scenario: Writing on
- **WHEN** the words close the card while the person already types more
- **THEN** the card stays, says that all is answered and keeps the text with the caret, and leaves the list once the text is sent or taken back

#### Scenario: A choice that was made meanwhile
- **WHEN** the person has pressed a choice for an item, and their earlier words settle that item before they send it
- **THEN** the choice stays, the card says that it takes the place of the words, and it goes out when they press Send

#### Scenario: A question back on a card that just closed
- **WHEN** the words close the card while the person types on, and what they send then asks something back
- **THEN** the card stays, says that the answer is being read, and the item that they ask about opens again on it

### Requirement: A Repeated Ask Stays Closed
When the agent repeats a settled item in a message that it wrote before it had read the person's answer, that item SHALL stay closed. What it asks for the first time in that message SHALL be open, whatever the person had written before: words settle nothing that is newer than they are. An ask is there once its message is finished. Words that the person changes while they wait in T3's queue are from when they changed them.

A settled item SHALL come back when the agent asks for it again after it had read the answer, and when the answer never reaches the agent, because it was taken out of T3's queue or failed there.

#### Scenario: The agent was at work
- **WHEN** the person's words wait in T3's queue, and the agent ends its run with the same five items
- **THEN** the card shows the one that was settled as answered, and four open ones

#### Scenario: One thing more
- **WHEN** the person's "yes to everything" waits in T3's queue, and the agent ends its run with the same items and a new one
- **THEN** the card shows the new one open and the others as answered

#### Scenario: Asked again after a second thought
- **WHEN** a question of the person has opened an item again, and the agent then asks for that item once more
- **THEN** the list shows it once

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
A reading SHALL send nothing and press nothing. The plan SHALL get no tools, only the words of this one ask, of the answer and of what the person wrote about the same ask before. Links, keys, codes and what the person names as a password SHALL stay out of it, and a word that may be a password SHALL settle nothing. It SHALL happen only while the person has agreed that the plan they picked reads what comes in for them. The words that anybody agrees to from now on SHALL name their answers. Nobody who agreed before SHALL be asked again: these are their own words, and they go to the plan they picked.

What the agent wrote SHALL NOT decide what the person's words settle, and what the agent only quotes SHALL NOT go to the plan.

#### Scenario: The agreement is taken back
- **WHEN** the person turns tidying off while an answer is being read
- **THEN** the reading stops, and nothing closes because of it

#### Scenario: Agreed before
- **WHEN** the person agreed to tidying before its words named their answers
- **THEN** the plan reads their answers too, and the card about tidying does not come up again

#### Scenario: A password in the answer
- **WHEN** a card has several items, and the person writes "the password is" and a word
- **THEN** the plan does not get that word, and the item that asks for it stays open until the person or the agent says more
