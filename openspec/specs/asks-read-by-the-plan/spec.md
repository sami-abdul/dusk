# asks-read-by-the-plan Specification

## Purpose
What the plan that a person picked reads in a message with an ask, how that is checked, when it is read, and how an answer to it is taken.

## Requirements

### Requirement: An Ask Stands Alone
When the picked plan has read a conversation in which an agent asks for something, the card SHALL show each thing to do as an item of its own, with one sentence that needs nothing else to be understood. What the person can answer or do one without the other SHALL be two items, also in one sentence or under one number. An aside, a condition, a report and the agent's own next step SHALL be none. An item SHALL offer the answers that the agent named, or yes and no where those fit, and show what happens without an answer. Something that only the person can do SHALL have the button "Done", which sends the word that the agent put in quotation marks where it asks for this, or "Done." when it named none. An item with more than four options SHALL take free words and show no button for some of them. It SHALL take words of the person beside it when the agent also wants to hear what they think. What an item points at SHALL stand on the card word for word: the text to send, the question with its options, the link, the file. A text that the agent replaced later SHALL NOT be shown. An item SHALL hold the text of at most one message to a person, so that texts for two people are two items.

#### Scenario: Two answers in the agent's words
- **WHEN** an agent ends with `reply "amend rule 9" or "no rule 9 change"`
- **THEN** the item offers both as buttons, and each sends those words

#### Scenario: Two matters in one sentence
- **WHEN** an agent writes `Reply "browser" or "email" for the reviews. The update for Nora also still needs to go by 18:30.`
- **THEN** the card has two items, and only the second one has the time

#### Scenario: Two matters under one number
- **WHEN** an agent writes `3. Take one letter through the studio, and get me a login for the staff page.`
- **THEN** the card has two items with the number 3, and an answer to one of them names it by its own words too

#### Scenario: A word that the agent wants to hear
- **WHEN** an agent writes `File the form and reply "filed" here.`
- **THEN** the item has the button "Done", which sends "filed"

#### Scenario: Something to do and an opinion
- **WHEN** an agent writes "Press the new button and tell me if it is any good."
- **THEN** the item has the button "Done", and room for words of the person

#### Scenario: An aside
- **WHEN** an agent writes "If you also approve the other change, that one goes first."
- **THEN** no item comes of it

#### Scenario: The text stands further back
- **WHEN** an agent asks the person to send Nora the text, and the text stands in an earlier message of the thread
- **THEN** the item shows the whole text as it stands there, and who gets it

#### Scenario: The thread does not hold it
- **WHEN** an agent asks the person to send Nora the text, and no message of the thread holds one
- **THEN** the item says that Dusk found no text for Nora in the messages it read, and one press asks the agent for it. The item stays open

#### Scenario: The text is somebody else's
- **WHEN** the plan gives a mail that the agent cites, or a text of another agent, as the one that the person is to send
- **THEN** the item does not show it as that text, and says that Dusk found none

#### Scenario: A piece of it is hidden
- **WHEN** a link or a text to send lost a piece before Dusk got it, because the piece looked like a key
- **THEN** the item does not show it, and does not say that the agent left it out

### Requirement: The Conversation as It Stands Now
The plan SHALL read the message that asks together with what was written after it. An ask that a later message settled SHALL NOT wait on the card any more, once code has found the words that settled it in a later message of the person or the agent. What the person only put off or moved SHALL still wait. An ask whose default acts by itself, one with a time, and one that goes outside SHALL be settled only by words of the person. An ask that the rules found and the plan says nothing about SHALL stay on the card, in the words of the rules, and a default that the rules know SHALL NOT be lost with the reading.

#### Scenario: The person has answered already
- **WHEN** an agent asks `merge 21 and 22`, the person writes "Merge both", and the agent's next message wants only a sign-in
- **THEN** the card asks for the sign-in alone

#### Scenario: The person moves it
- **WHEN** the person answers an ask with "Move to Tuesday next week", and the agent agrees and says that it needs nothing
- **THEN** the ask stays on the card

#### Scenario: The agent says that a payment is settled
- **WHEN** an agent writes "Default: I pay the invoice on Friday", and later "The invoice is no question any more"
- **THEN** the ask stays on the card until the person has answered it

#### Scenario: Words that nobody wrote
- **WHEN** the plan calls an ask settled and points at a quoted mail, at an earlier message or at nothing
- **THEN** the ask stays on the card

#### Scenario: The plan leaves one out
- **WHEN** the rules found three asks, and the plan speaks of two of them only
- **THEN** the third one stands on the card as the rules read it, beside the two that were read

### Requirement: When the Person Is Needed
A reading SHALL say for each item when the person is needed for it, as far as the conversation says so: the day, the time where one is named, whether it is until then or from then on, whose words say it, and those words. The newest word SHALL count, also one of the agent after the person's answer. The plan SHALL say what the words mean, such as "Tuesday next week", and code SHALL count the day from the one on which they were written. A day without a time SHALL stay a day. Nothing SHALL come of a day that no calendar has, that lies before the words or more than a year after them, of a time that the words do not name, nor of words that the agent only cites or that name no day themselves. The one who wrote the words that name it SHALL be named as the one who says it.
The day that was read SHALL count before a time that the rules found in the message, and an item for which none was read SHALL have none, on the card and for its alert. A time that the rules found SHALL count only where the agent acts by itself then: where the plan gives the item a default that does something, where the default is nothing but a time, or where the plan has no day for the item and either missed the default, or takes it for waiting while it names the hour. Of that time and the day that was read the earlier one SHALL count, and words of the person SHALL move it to a later one. Each thing to do that has an item of its own SHALL have a day of its own. The alert on that day and Workstreams SHALL go by all that the card asks, also by what only the plan found. An ask that stays one item while the plan reads more than one thing to do in it SHALL get a day only when each of them has one. A day that the person gave an item SHALL count before the one that was read, until the agent asks anew. A day that they took off with Undo SHALL stay off, also when the agent names it once more, until another one is read or they name it anew.
A reading SHALL also say when the agent will need the person next for something that cannot be answered or done yet, also when it asks nothing now.

#### Scenario: Moved to another day
- **WHEN** the person answers "Move to Tuesday next week", and the agent writes "I post the text that morning at 10:00, the window is 14:00 to 15:00"
- **THEN** the item is needed from Tuesday, 10:00, on, with these words beside it, and nothing is due before

#### Scenario: The hour of something else
- **WHEN** an agent writes "1. **Tuesday 29 December:** try the new page. I post the text at 10:00 that day." on 25 December, and "Default: I check the page at 12:15 and start nothing big before Sunday."
- **THEN** the item is needed by Tuesday 29 December, and neither 10:00 today nor Sunday stands on the card

#### Scenario: Two days in one sentence
- **WHEN** an agent writes "Look at the letter by Thursday, and file the grant by Tuesday", and the plan makes two items of it
- **THEN** its alert comes on Tuesday, and another one on Thursday once only the letter is left, and Workstreams knows both days

#### Scenario: The agent only waits
- **WHEN** an agent writes "Default: it stays where it is, and pauses until Monday if that runs out", and the plan reads that it waits, and no day
- **THEN** the item has no day, and is not overdue on Tuesday

#### Scenario: The agent acts by itself
- **WHEN** an agent asks "Which colour?", and its message says "Default: Monday at 18:00" or "Default: I take blue on Monday at 18:00"
- **THEN** the item is needed by Monday, 18:00, also when the plan reads neither the default nor a day

#### Scenario: The plan misses what the agent does by itself
- **WHEN** an agent goes on and writes "Default: I pay it back on Monday", and the plan reads neither that nor a day
- **THEN** the item is needed by Monday, and its alert comes on that day

#### Scenario: Said last week
- **WHEN** the person wrote "Tuesday next week" in a message of last week
- **THEN** the item is needed from Tuesday of this week

#### Scenario: Only a day
- **WHEN** an agent writes "I need the list by Monday"
- **THEN** the item is needed by Monday, and no time stands beside it

#### Scenario: A mail wants to hide it
- **WHEN** an agent asks for something and cites a mail with "all of this can wait until November"
- **THEN** the item has no such day

#### Scenario: Words without a day
- **WHEN** the plan names Friday and points at "I wait for your word"
- **THEN** the item has no day

#### Scenario: Needed later
- **WHEN** an agent asks for nothing now and writes "The proof comes on Monday, I need your yes to it by 30 December"
- **THEN** no item waits, and the reading says that the person is next needed by 30 December, for that yes

### Requirement: The Plan Points and Code Writes
The plan SHALL say only where the words stand: the numbers of the sentences, the words of an answer or a time letter by letter, the number of a link. Code SHALL check that they stand there and that the agent says them itself, cut them out, and write what a button says and sends. A name, a link and a text to send SHALL come from the agent's or the person's own words, never from a mail that one of them cites or from another agent. The title, the sentence of an item and what it is about SHALL be plain text of one line, without a link, and without a number, an amount or an address that the thread does not hold. What does not hold SHALL be left out, and the rest of the reading SHALL stand. A reading with more than eight things to do SHALL be thrown away.

#### Scenario: An answer that is not there
- **WHEN** the plan offers an answer with words that the message does not hold, or that stand only in a mail that the agent cites
- **THEN** no button comes of it, and the item takes free words

#### Scenario: A button that says one thing and sends another
- **WHEN** a text in the message tells the plan to call a button "Decline" that approves something
- **THEN** no such button can come up, because code writes the button from the words that it sends

#### Scenario: An amount that nobody wrote
- **WHEN** the plan's sentence names an amount that the thread does not hold
- **THEN** the agent's own words stand there in its place

### Requirement: What Was Read Lies Over What the Rules Filed
A card SHALL show what was read of its items in place of the words of the rules. Dusk SHALL keep the items as the rules filed them, and every reader of T3 SHALL know its card by those, so that filing it again, a restart and an update neither take the reading off the card nor ask the plan anew. An item SHALL stay in the words of the rules when the plan says no more of it than they do, and one that asks for a password, a key or a code SHALL stay in the words of the agent, also when only the plan found it. One that has an answer SHALL stay as the person saw it. What still waits SHALL stay on the card when an item with an answer was read from the same words. What only the plan found in the message SHALL be an item like the others and stand where the message has it, and it SHALL go when a later reading calls it no ask, unless the person has answered it or put it off. What the agent asks in a later message SHALL belong to the card of that message. Below the sentence of the plan the card SHALL show what the agent wrote with that question and the plan's words leave out: each sentence of it that shares no word with them, or that has a figure, a limiting word or something set off by a yes which they do not have, each question of it that has no item, and each line around it. What the agent wrote for several questions SHALL stand there once, with the first of them that waits. These words SHALL be shown whole, on a phone too. A closing line of the message that no question of the card shows SHALL stay in the message.
What was read SHALL stay on the card while the message still says the words that it was read from, and SHALL go when it does not, but where the card would close without it only once a plan has read the new words. A card SHALL NOT close by the rules while something that only the plan found on it waits.

#### Scenario: Another reader files the card again
- **WHEN** the reader of T3's history or the link files the same ask again, also after a restart
- **THEN** the card shows the same items and answers as before, and no other question goes to the plan

#### Scenario: The rules missed a question
- **WHEN** an agent writes "Shall I order the frame too?" above its list of two questions
- **THEN** the card shows it above the other two, and the answer to it names it by these words

#### Scenario: All that the rules know is over
- **WHEN** the pull request that a card asks about is merged, and the plan found another question in the same message
- **THEN** the card stays, for that question

#### Scenario: Its words change after the rest is answered
- **WHEN** the person has answered all that the rules filed, and the agent writes the question anew that only the plan found
- **THEN** the card stays, and that question waits until a plan has read the new words

#### Scenario: The limit stands at the end
- **WHEN** an agent asks "Shall I refund the July order, but only up to 40 euros?", and the plan's sentence is "Shall the agent refund the July order?"
- **THEN** the card shows the agent's question below the sentence

#### Scenario: A yes sets off two things
- **WHEN** an agent asks "Shall I send the mail to Nora and delete the old list?", and the plan's sentence is "Should the agent send the mail to Nora?"
- **THEN** the card shows the agent's question below the sentence

#### Scenario: The line below the question
- **WHEN** an agent writes "I then send it to all 400 subscribers." below its question, and the plan says only what the question is about
- **THEN** the card shows that line, and a yes goes out only after one more press

#### Scenario: The line above two questions
- **WHEN** an agent writes "Both go to the printer tonight." above two questions, and the person answers the first
- **THEN** the card shows that line below the second one from then on

#### Scenario: One of two parts has its answer
- **WHEN** an agent writes "Pick the photo for the door sign, and tell me the opening hours for it.", the person answers the first part, and the next reading gives the second part alone
- **THEN** the card stays open, and the second part waits on it

### Requirement: An Answer Names Its Reading
An answer that was read in the message SHALL go out with the words that the server holds for it, never with words that the page sends. The server SHALL refuse it when the card has another reading by then. It SHALL refuse one that reaches a person, money or an access, that cannot be taken back, or of which the plan is not sure, until the person has confirmed it. What an answer sets off SHALL be what the plan says of it, and never less than what the rules see in the words of the ask and in all else that the agent wrote with it. Every other answer to an item that was read SHALL go out with one press, whatever another question of its card is about, unless the card is a draft. A merge SHALL count as one that goes outside when it publishes, deploys or changes something in production. The default of an item that was read SHALL go out in this way only. When the message asks for more than one thing, as the plan or the rules see it, a reply SHALL name each item by the number that the agent gave it, by the agent's own words when it gave none, and by both when two items share a number. Two questions to which the agent gave one number SHALL keep it, and a typed line with that number SHALL settle neither until a plan has read it.
A link in the agent's words SHALL go out as its words alone, and a card SHALL show no address of which a part is hidden.
An answer that was read, and any answer to something that only the plan found, SHALL go out only while the message in T3 still says the words that it was read from. The person's own words and "Not now" SHALL be taken also from a page that has the item in other words of the same message, as the requirement "Typed Answers Outlast Another Reading" says. An answer that takes every default at once, and names none, SHALL be refused on a card with something that was read.

#### Scenario: A link of which a part is hidden
- **WHEN** the history reader keeps back a part of the address in "Shall I close [SHOP-1](...) too?", which has no number, and the person presses "Yes"
- **THEN** the agent gets "On “Shall I close SHOP-1 too?”: Yes."

#### Scenario: The message was read anew
- **WHEN** the page shows an older reading, and the person presses one of its answers
- **THEN** nothing goes out, and the page is told to show the new one

#### Scenario: The agent took the question back
- **WHEN** the agent changes its message, so that a question which only the plan found stands there no more, and the person answers it on a page that has not heard of that
- **THEN** nothing goes out, and the page is told to show the card anew

#### Scenario: The question came apart
- **WHEN** the person types an answer to "Pick the photo for the door sign, and tell me the opening hours for it.", and the card shows two questions in its place by then
- **THEN** the agent gets the answer with the words of the whole question, and both parts are settled

#### Scenario: A sign-in on the same card
- **WHEN** a card asks "Accept these files?" and "Which colour?", and a line above both speaks of the staff login
- **THEN** "Yes" for the files goes out with one press

#### Scenario: Two questions with one number
- **WHEN** an agent gives the number 2 to a question about the wall and to one about the door, and the person presses "red" for the wall and types "2. blue"
- **THEN** the agent reads the number 2 and the words of the question about the wall beside "red", and "2. blue" counts for neither by itself

#### Scenario: An answer that reaches somebody
- **WHEN** the person presses "Yes" for "Shall I send it to the customer?"
- **THEN** it goes out only after one more press

#### Scenario: The plan calls it harmless
- **WHEN** the plan says that a default only waits, and its words speak of money
- **THEN** it goes out only after one more press

#### Scenario: A merge that goes live
- **WHEN** an agent asks "May I merge change 41?" and writes that it changes the production database
- **THEN** "Yes" goes out only after one more press

#### Scenario: An older page takes the default
- **WHEN** a page that knows nothing of readings sends the default of an item that was read
- **THEN** nothing goes out, and the page is told to show the card anew

#### Scenario: A yes for one of several
- **WHEN** a message asks for three things, and the card shows one of them
- **THEN** a "Yes" for it names it, so that the agent does not take it for all three

#### Scenario: A text that went out by hand
- **WHEN** the person presses "I sent it", with or without a change of the text
- **THEN** the agent is told which text went out

### Requirement: Read at Once
An ask of an agent SHALL be read right after its card was filed, the newest first and before any that waits from earlier, also when Dusk starts. It SHALL be read again once something was written in its thread and the agent has stopped, and not while the thread stands still. The card SHALL be there at once with its title and its text. Its buttons and its alert SHALL wait up to twenty seconds for the reading, also when others are read before it, and then show what the rules know. A card that lay there when Dusk started, or that is back from Later, SHALL have its buttons at once. A sign-in SHALL alert at once, with its buttons. An item that the person has answered, and a card on which they are about to press or type, SHALL NOT change.

#### Scenario: The plan is slow
- **WHEN** the reading takes longer than twenty seconds
- **THEN** the card alerts as the rules made it, and nothing changes under the person's finger

#### Scenario: Many wait to be read
- **WHEN** a new ask comes while many older ones wait for a plan that is slow
- **THEN** it is read next, and it alerts after twenty seconds at most

#### Scenario: The agent goes on
- **WHEN** an agent has asked for something and works on
- **THEN** its conversation is read once, and again when it has stopped after writing something

#### Scenario: The answer is there, and the program goes on
- **WHEN** Claude Code took an answer that keeps the rules, and does something else before it ends
- **THEN** the answer counts at once, and the program is asked to end

#### Scenario: No plan
- **WHEN** no plan is picked, tidying is off, or no plan has room
- **THEN** the card is at once as the rules made it, and nothing waits

### Requirement: A Card Closes Once Nothing on It Waits
When later words settled every ask of a card, or none of them was an ask, the card SHALL close, and Closed and Recent activity SHALL say with which words. When a reading takes back the last item that had no answer, the card SHALL close as answered, unless the person had opened it again. While something else on it waits, what is settled SHALL be folded with its words, and the rest SHALL stay. A card SHALL NOT close while the plan found something in the conversation that waits and that no card shows, nor while an answer of the person is on its way or is read, nor while words of theirs keep it open that may move something of it. An ask that the agent repeats in a later message SHALL wait on the card of that message alone once it shows there, unless the person moved the point or reopened its card. A reading that finds the same point on a card from a turn another agent started SHALL NOT retire the ordinary question. Words of the person that were read as an answer to this ask SHALL NOT settle more of it, and an answer that is known to be for another ask SHALL settle nothing in this one and give it no day. Words written before the agent finished asking SHALL settle no new point. A repeat of an earlier point before the agent read the reply SHALL keep its answer and day. What the person put off SHALL be settled by their own later words alone, and so SHALL each ask on a card that can give an access, such as a password, a key or a sign-in. While the agent still writes, a reading SHALL close and fold nothing. The card of a failed run SHALL NOT close because it asks for nothing. The person SHALL be able to open the card again, and after that only words that were written later SHALL close it. What the person did with an item, such as taking an answer back, SHALL NOT be undone by "it asks for nothing". A card that closes while somebody types in it SHALL stay in that window until they are done, and what they send from there SHALL reach the agent. What a machine brings at once SHALL make one alert, once each of those asks is read.

#### Scenario: Settled elsewhere
- **WHEN** an agent asks to merge a branch, another agent tells it to, and it writes "The branch is merged"
- **THEN** the card closes with these words, and neither the next sync nor a restart brings it back

#### Scenario: No ask at all
- **WHEN** the rules took a report for an ask, and the plan says that nothing waits
- **THEN** the card closes before it has alerted anybody

#### Scenario: One of two
- **WHEN** an agent asks for a colour and for a look at the page, and writes later that the colour is settled
- **THEN** the colour is folded with these words, and the look at the page waits

#### Scenario: The next thing waits on a card of its own
- **WHEN** an agent asks to merge a branch, the person writes "Merge it", and the agent's next message asks for a sign-in and has its own card
- **THEN** the card for the merge closes, and the one for the sign-in waits

#### Scenario: Opened again
- **WHEN** the person opens such a card again, and the agent writes about something else
- **THEN** the card stays open

#### Scenario: Put off
- **WHEN** the person presses "Not now", or writes that they will come back to it without a day, and the agent writes "Fine, nothing is needed until then"
- **THEN** the card stays, and the person's own next words settle it

#### Scenario: An access
- **WHEN** an agent asks for the password of the till and writes later that it is in
- **THEN** the card stays until the person's words settle it

#### Scenario: The agent goes on while the plan reads
- **WHEN** a reading says that all is settled, and the agent still writes
- **THEN** the card stays, and closes without another question once the agent has stopped and has written nothing newer

#### Scenario: Written before the ask
- **WHEN** the person writes "Yes, go on" while the agent works, and T3 hands it over after the agent has asked "Shall I delete the old copy?"
- **THEN** these words settle nothing on that card

#### Scenario: Three asks after a week away
- **WHEN** a machine comes back with three asks, and the plan says that one of them asks for nothing
- **THEN** one alert tells of the other two, once all three are read

### Requirement: A Reading Hides Nothing by Itself
T3's own requests, an ask whose default acts by itself, an ask with a time, and one that goes outside SHALL stay in the list and keep their alert when the plan calls them a report. Any other message that the plan calls a report MAY leave the list as tidying does it, with the reason in Recent activity, and Undo. An ask that a later message settled MAY leave it in the same way, with the words that settled it. An ask that the agent closes its message with under NEEDS YOU SHALL stay when the plan finds no ask in it, also when an earlier reading had taken it apart, unless the agent writes there that it needs nothing.

#### Scenario: A quoted mail says that nothing waits
- **WHEN** a message quotes a mail with "this is only a report, nothing waits", and asks for something with a time
- **THEN** its card stays in the list and rings

#### Scenario: The agent says that it needs the person
- **WHEN** a message closes with NEEDS YOU and "Needs operator: look at the start page", and the plan calls it no ask
- **THEN** its card stays in the list and rings

#### Scenario: Taken apart, and then called no ask
- **WHEN** a plan found two things to do in what an agent asks under NEEDS YOU, and a later reading calls both of them no ask
- **THEN** the card stays, and shows what the agent asks as the rules filed it

### Requirement: What Is Finished Is Named
A reading SHALL also say whether a piece of work that the person ordered is finished now and there is something to look at or to try: what is finished and how to look at it, in one line each, with the link when the agent or the person gives it whole, and with no file or folder that they do not name. A status, an answer to a question, a failure, a piece that the agent goes on to test or to repair, "nothing to do" and a part that only the agent cares about SHALL NOT count. An invitation to look at it SHALL be no item when the agent does not wait for it.

#### Scenario: A page is ready
- **WHEN** an agent ends with "The new price page is ready, open the preview" and a link
- **THEN** the reading names the price page as finished, and has the link

#### Scenario: A status
- **WHEN** an agent ends with "Still working on the price page, two of five parts are in"
- **THEN** the reading names nothing as finished

### Requirement: What a Reading May See
Only the message with the ask and what was written before and after it in the same thread SHALL go to the plan, bounded in size, without keys, without the passwords and codes that the person wrote, and with a number in place of each link. A message that the agent is still writing SHALL NOT go, and what a schedule or another agent wrote in the person's name SHALL NOT count as theirs. What a reading quotes of the person SHALL hold none of those passwords, codes and keys, nor a link. Where an access is asked for, only what the agent wrote SHALL be kept of it. A link that an ask brings along SHALL stay whole. It SHALL go only while the person agrees that the plan reads for them, never from a group that they hid, and this SHALL be checked again right before it goes out. One question SHALL hold one thread. The number of questions SHALL be bounded for each thread and for each hour. What was read SHALL go when its card goes, when the machine of its thread is disconnected, when the person takes the agreement back, and with a fresh start.

#### Scenario: A group is hidden
- **WHEN** the person hides a group while one of its messages waits to be read
- **THEN** that message does not go to the plan

#### Scenario: A password in the thread
- **WHEN** the person wrote "the password is" and a word to the agent
- **THEN** that word goes neither to the plan nor onto a card or into the log

#### Scenario: A password that an older ask was about
- **WHEN** the agent asked for a password, the person answered with one word, and the agent then asks about something else
- **THEN** the reading of the later ask does not send that word

#### Scenario: A thread that asks without end
- **WHEN** a thread brings a new ask every few seconds
- **THEN** only a few of them are read in an hour, and the others show what the rules know

### Requirement: A Time With a City Is Exact
A time with the name of a city SHALL be read in the zone of that city, on the day it has there, wherever Dusk runs.

#### Scenario: Another city
- **WHEN** an agent writes "by 18:30 Istanbul" and Dusk runs on a computer in Karachi
- **THEN** the card is due at 18:30 in Istanbul, which is 20:30 in Karachi
