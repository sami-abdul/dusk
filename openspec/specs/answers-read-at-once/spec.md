# answers-read-at-once Specification

## Purpose
What the person's own words settle on a card, who reads that, and when it comes back.

## Requirements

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
An answer from a card SHALL count for the ask of that card alone, and for the same ask once more. The ID of its message in T3 SHALL name that ask, so that Dusk on every other computer knows it too, whatever the words say and whatever stands above them. What the person types in T3 itself SHALL count for the last question the agent stopped for, in closing lines or in plain words. When an ordinary plain question and a plain question from a turn another agent started both wait, a message in T3 SHALL answer both. What the agent asked without stopping for it SHALL be that only for lines with its numbers, as long as a question that it stopped for waits. Numbers in the words SHALL be the numbers of that ask.

A message that has the line of a card above it and names no ask in its ID, as an older Dusk and the `t3` command send it, SHALL settle nothing. Neither SHALL an answer to an ask that is not known here. When such words move something, each ask that may be meant SHALL stay.

An answer that an older Dusk had sent, without hearing whether T3 has it, SHALL go out under the same ID after an update, so that T3 has it once.

#### Scenario: Dusk on another computer
- **GIVEN** an ask that waits for the day it was moved to, and a newer ask of the same agent that has two of its items too and nothing else
- **WHEN** the person answers these two items of the older one in Dusk on another computer
- **THEN** they are settled in the older ask, and the newer ask stays open here with both

#### Scenario: Asked once more meanwhile
- **WHEN** the person answers an ask in Dusk on another computer while the agent asks the same once more
- **THEN** the ask closes here, whichever of the two messages that Dusk had on its card

#### Scenario: An ask that is not known here
- **GIVEN** an ask that the person closed by hand here, or that is far back in the thread
- **WHEN** they answer it in Dusk on another computer
- **THEN** a newer ask with the same item stays as it is

#### Scenario: An older Dusk on another computer
- **WHEN** Dusk on another computer is not updated yet, and the person answers one of two asks there
- **THEN** both stay open here with all their items, until the agent goes on or the person answers here

#### Scenario: A question in plain words
- **WHEN** the agent asks two things in plain words after an ask, and the person answers them with "1. Yes" and "2. Fish" in T3
- **THEN** the lines settle nothing in the ask before it

### Requirement: An Item Moved to Another Day
When the person's words put an item off to a day that they name, the item SHALL stay open under that day, with a time only when they named one. Its card SHALL stand in the list where that day puts it, and SHALL NOT look pressing because of what the item was before. An item that was settled, by earlier words or by a button, SHALL open again under the day. The item SHALL say "Moved to" and the day, show the words and offer Undo, which gives it its old day back. It SHALL keep its buttons and count as open, and a press on all defaults SHALL leave it out.

Such words are no answer when the person types them on the item itself either: the item SHALL stay open, and the agent SHALL get them behind the number of the item.

Of several days for one item the one that was written last SHALL count. An answer to the item SHALL take the day away, `Not now` SHALL leave it as it is, and "later" without a day SHALL leave the day as it is and keep the item for the person's own next words. Neither the agent's closing words nor the word rules SHALL close a moved item, also when the agent is done before the plan has read the words. A newer request for all the open items SHALL take its place, except that a reminder leaves it in place and a repeat before the agent reads the reply keeps the day.

A day SHALL count only when the calendar has it, when it is no earlier than the words and no more than a year after them, and when the words that move the item stand in the message and name that day: by its date, its weekday, or its distance, as in "tomorrow" or "in two weeks". Words in letters that Dusk cannot check SHALL count as the plan reads them. When the words name no day or another one, the item SHALL stay open without a new day. Without a plan an exact date in a line with the item's number SHALL count, and any other wording SHALL leave the item open as it was. Words that never reach the agent SHALL move nothing.

#### Scenario: Next week
- **WHEN** the person writes "1. Move to Tuesday next week." on a card with three items, and answers the other two
- **THEN** these two close, and the first stays open and says "Moved to" with that Tuesday and the words

#### Scenario: In the field of the item
- **WHEN** the person types "Move to Tuesday next week" as their answer to the second item
- **THEN** the page says before they send it that the item stays open, the agent gets "2. Move to Tuesday next week", and the item goes under that Tuesday

#### Scenario: A day that nobody named
- **WHEN** the person writes "2. later", and the plan gives the item tomorrow
- **THEN** the item stays open without a new day, and the card says that these words keep it open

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

When the agent repeats every open point before reading a partial answer or a change of day, Dusk SHALL match the points by their words, even in a different order or without an answered point. On this computer and on a linked machine, the open list SHALL keep each answer and day with its point. Only a new point SHALL trigger another alert, once. A separate plain question from a turn another agent started SHALL keep its own card.

#### Scenario: The agent changes the order
- **WHEN** the person answers the first of three points and moves the second to Tuesday, and before reading that reply the agent lists them in reverse order
- **THEN** one list shows the first point as answered in its new position and the second under Tuesday, without another alert, also after a restart
- **AND** if the repeat adds a fourth point, only that point brings a new alert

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
A reading SHALL send nothing and press nothing. The plan SHALL get no tools, only the words of this one ask, of the answer and of what the person wrote about the same ask before. Links, keys, codes and what the person names as a password SHALL stay out of it, and a word that may be a password SHALL settle nothing. Neither SHALL anything in the same sentence settle an item that asks for a password, PIN, code, token, secret or key itself, nor SHALL what hangs on that word (including conditional clauses), nor a bare yes, no or assent phrase beside it. An explicit choice or instruction in a part of the sentence that says nothing of the password SHALL count for another item. It SHALL happen only while the person has agreed that the plan they picked reads what comes in for them. The words that anybody agrees to from now on SHALL name their answers. Nobody who agreed before SHALL be asked again: these are their own words, and they go to the plan they picked.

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

#### Scenario: Choice beside a password
- **WHEN** a card asks for a colour and a password, and the person writes "take the blue one, the password is lost"
- **THEN** the plan does not get the last word, the colour item is settled with "take the blue one", and the password item stays open

#### Scenario: Assent or condition beside a password
- **WHEN** the person writes "Of course, the password is gone", "yes, the password is" and a word, or "publish it on one condition - the password is gone"
- **THEN** nothing settles

### Requirement: Words That Move Something Beside a Button
A button that the person presses SHALL count and SHALL go to the agent, whatever they type beside it. The one exception stays a line with the number of the same item, which counts more than its button.

The item of the button SHALL stay open when the words beside it surely move it: when it goes on `Not now` or waits for the person to do something first, and when the card has only this item and the words say no more than "Move it to Tuesday". Any other words that move something SHALL be read for each item of the card, those with an answer too, and the card SHALL stay until they are read. When they move an item, it SHALL be open under its new day. When no day can be taken from them, the answer of a button SHALL stand, and the card SHALL stay and say which words keep it. When they move nothing on the card, the card SHALL close as the buttons said, with Undo.

When nobody can read them, a card with one item SHALL close by its button, and a card with several SHALL stay open. When Dusk stops while they are read, the card SHALL stay and say which words keep it. On a linked computer they SHALL be read after the next start, and the card SHALL go by that.

Words that the person typed after a press SHALL be able to move its item, and a press that they made after the words SHALL stand, also when both waited for a connection.

Of what the person types on an item itself, the first line SHALL be about that item. When only a later line moves something else, the item SHALL be answered, and the words SHALL be read as above.

Beside Send the page SHALL say what the words do: that the card stays open, or that it closes unless they move something.

#### Scenario: A move without a day
- **WHEN** the person presses `Done` on the only item, types "Move the review to Friday." beside it, and the plan gives it another day
- **THEN** the item keeps its answer, the card stays open and shows these words, and Undo closes it

#### Scenario: Something else moves too
- **WHEN** the person presses "Yes" on a card with one item and types "Move the standup to Friday too." beside it
- **THEN** the agent gets the yes with these words, and the card closes when the plan finds nothing in them for it, or at once when no plan can read

#### Scenario: The others
- **WHEN** the person presses `Done` on the first of three items, types "Move the others to Tuesday next week." and sends both
- **THEN** the first closes, the other two stay open under that Tuesday, and the agent gets "1. Done." with the words below it

#### Scenario: One that was answered before
- **WHEN** the person presses `Done` on the last open item and types "Move the first one to Tuesday after all."
- **THEN** the card stays, and the first item is open again under that Tuesday

#### Scenario: The only item
- **WHEN** the person presses `Done` on a card with one item and types "Move it to Tuesday."
- **THEN** the page says that the card stays open, and it does

#### Scenario: An answer and a move in one field
- **WHEN** the person types "The blue one." on an item, and "Move the standup to Friday." in a new line below it
- **THEN** the item is answered, the agent gets both lines, and the card goes by what the plan reads in them

### Requirement: Words That Keep a Card Open
A card that stays open only because the person's words move something, when nobody could read what or to which day, SHALL say so, show these words and offer Undo. It SHALL say nothing of the kind while it says that the words are being read, which is for ten seconds at most, and nothing for an item that shows its new day.

Undo SHALL mean that the words move nothing, and SHALL send nothing. What they left open SHALL stay open, and the card SHALL then go as it would have without them. An item that the same words gave a day SHALL keep it, with an Undo of its own. When nothing is open, the card SHALL close, with Undo. So SHALL a card with a single open item that nobody could read the words for, when they say more than a move and ask nothing: they were the answer to it. Words beside a button for another item, or beside one that put the item off, SHALL NOT be taken for its answer, but a line with the number of the item SHALL. A card for a sign-in SHALL stay open. Undo beside words that no longer keep the card open SHALL change nothing, and the page SHALL say so.

#### Scenario: No plan, several items
- **WHEN** no plan can read, the person presses `Done` on the last open item of a card with several, and types "Move the first one to Tuesday after all."
- **THEN** the card stays with all of its answers and says "Kept open, because you moved something" with these words, and Undo closes it

#### Scenario: An answer that looks like a move
- **WHEN** no plan can read, and the person writes "Move the file to tomorrow's folder." to a card with one item
- **THEN** the card stays and shows these words, and Undo takes them for the answer and closes it

#### Scenario: Put off without a day
- **WHEN** the person writes "Not now, I will come back to it." to a card, and the agent answers "Fine, nothing is needed until then."
- **THEN** the card stays, says "Kept open, because you put it off" with these words, and their own next words settle it

#### Scenario: A move without a day that can be read
- **WHEN** no plan can read, and the person writes "Move it to Tuesday next week." to a card with one item
- **THEN** the card says "Kept open, because you moved it", and after Undo it is as it was before the words

### Requirement: Questions Keep Their Place in a List
While the pointer, a finger or the keyboard is in the list of Needs you or in the short list of questions beside a workstream, a question whose day changes SHALL keep its place there. It SHALL go to its new place once nobody is in the list, or after two minutes without a sign of anybody. The press of a finger that has just lifted SHALL land first.

#### Scenario: The next question
- **WHEN** the person has moved a question to another day in their own words, and points at the next one in the list as these are read
- **THEN** nothing in the list changes its order, and the press opens the question below the pointer

### Requirement: An Ask With a Draft Among Its Items
An ask that has a message to somebody among several items SHALL be answered like any other ask, on every computer: a line with the number of an item settles that item alone, with or without a plan, and any other words are read by a plan where one can. An ask that has nothing but a draft SHALL keep the button that says it went out, and a plan SHALL read what the person writes to it only when the words move it to another day.

#### Scenario: One of two
- **GIVEN** an ask with "1. Send the email to the client" and "2. Pick a colour" on two computers
- **WHEN** the person answers the first item on one of them
- **THEN** the second item stays open on both

#### Scenario: A draft that waits for its day
- **WHEN** the person writes "Move to Tuesday next week" to an ask that has nothing but a draft
- **THEN** it stays open under that day, also when the agent says that it is done

### Requirement: A Note About a Draft Is for Its Ask
The note that a draft went out SHALL name in its ID the ask with that draft when nothing else on its card waits for the person. The wish for another text SHALL name it only when the ask has nothing but that draft. Otherwise a note SHALL say that it is for no ask that is known. On every computer, also the one whose own T3 holds the thread, the note that a draft went out SHALL close the ask that it names, with or without a plan, and no note SHALL close one that it does not name. A note that was sent before an update, without an answer from T3, SHALL go out under the same ID after it.

#### Scenario: A newer question
- **GIVEN** a draft on a card, and a question that the agent asked after it
- **WHEN** the person says on one computer that the draft went out
- **THEN** the draft leaves the other computer too, and the question stays open there

#### Scenario: A draft beside a question
- **GIVEN** an ask with a draft and a question
- **WHEN** the person says in Comms on one computer that the draft went out
- **THEN** the question stays open on the other computer

#### Scenario: The draft was the last to be dealt with
- **GIVEN** an ask with a draft and a question, and the question is answered
- **WHEN** the person says in Comms on one computer that the draft went out
- **THEN** the card closes on both computers

#### Scenario: Two drafts for one item
- **GIVEN** an ask "Send both" with two drafts
- **WHEN** the person says that the first one went out
- **THEN** the card stays on both computers until the second one went out too

#### Scenario: A question about one more draft
- **GIVEN** an ask with "1. Send both drafts" and "2. Shall I draft one for Kim too?"
- **WHEN** the person says that both drafts went out
- **THEN** the second item stays open on both computers

#### Scenario: The next draft has the same row
- **GIVEN** an ask "Send it" with a draft for one person, and a later ask "Send it" with a draft for another person
- **WHEN** the person says that the first draft went out
- **THEN** the later ask stays open on every computer

### Requirement: An Answer for the Ask Before
An answer whose ID names an ask SHALL close no other ask that the agent finished after it was sent, also when no plan can read it.

#### Scenario: A yes while the agent writes
- **GIVEN** a question, and an agent that is at work and asks another one at the end of its run
- **WHEN** the person sends "Yes" from the card of the first question before the agent is done
- **THEN** the second question stays open on every computer

### Requirement: An Answer to a Question That Was Moved
A plain answer or a press on the card of a question with one item SHALL close it on every computer, also after the person had moved it to another day, with or without a plan. A press is only what a button writes, word for word. A plan that can read SHALL judge all other words. The wish for another text of a draft SHALL leave it open. An answer from before the move SHALL NOT close it. What the person types in T3 itself SHALL leave such a question open while no plan can read it.

#### Scenario: Answered on another computer
- **GIVEN** a question that the person moved to Tuesday, and no plan that can read
- **WHEN** they answer "Yes, publish it." or press its default on its card on another computer
- **THEN** it closes here too

#### Scenario: Thanks in T3
- **WHEN** they write "Great, thanks." in T3 after they moved it, and no plan can read
- **THEN** it stays open under its day

#### Scenario: A draft that waited for its day
- **GIVEN** a draft that the person moved to Tuesday
- **WHEN** they say on one computer that it went out
- **THEN** it leaves the list of every other computer

### Requirement: What the Agent of a Card Asks
What an agent asks in the card that it works on, such as a card of due tasks, SHALL be read, stay and go like a card of its own, including when it belongs to a hidden group or falls behind 60 newer closed cards. While the person is still busy with the card, a question that a plan has closed SHALL stay in it, and any older open question of the same thread that already stood in Open SHALL stay visible under its own card without surfacing hidden-group questions. After that it SHALL go with a notice (showing the person's words, or a neutral notice when a reading closed a held question without personal words), and the card SHALL stay. Unheld reading closures SHALL NOT emit a notice or take over Undo. Undo SHALL open whichever card displays the question again.

When the agent asks something newer meanwhile, that SHALL take its place at once. Done, Snooze, Hide and Priority SHALL act on the card, whether the question stays or not.

#### Scenario: Writing on
- **WHEN** the agent of a card of due tasks asks two things, the person's words settle both, and the person already types more
- **THEN** both stay in the card with what is typed, and go once that is sent or taken back

#### Scenario: Taken back
- **WHEN** the question has gone, and the person presses Undo in the notice "Your answer settled this question"
- **THEN** it stands in the same card again, open

#### Scenario: Done with the card
- **WHEN** the person presses Done on the card while the question only stays for them
- **THEN** the card goes to Closed
