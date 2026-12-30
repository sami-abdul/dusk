## ADDED Requirements

### Requirement: One Card for Every Machine
An ask from a paired machine SHALL be a card in the same store, worded by the same builder and shown by the same page as an ask the local history reader found. The card SHALL carry the same title, choices, default, deadline, kind, priority and draft lines for the same text. Only the machine's name SHALL tell a person where the card came from.

#### Scenario: Same text on two machines
- **WHEN** a thread on this computer and a thread on another machine end with the same closing block
- **THEN** both cards show the same choices, default, deadline, kind and priority

#### Scenario: Computer without the history reader
- **WHEN** Dusk runs on a computer without the history reader and its own T3 is paired
- **THEN** the cards of this computer offer the same choices and buttons as with the reader

#### Scenario: Ask closed in T3
- **WHEN** a person answers in T3, or a later closing block replaces the ask
- **THEN** the card closes and appears in Closed with the reason

#### Scenario: Machine reached by two routes
- **WHEN** one machine is reached by a second route, or paired again after it was removed
- **THEN** there is one card for each ask

#### Scenario: Removed machine
- **WHEN** a person removes a machine that has open and snoozed cards
- **THEN** the cards leave the list and Closed says that the machine was removed

### Requirement: The History Reader May Come and Go
An ask of this computer SHALL stay one card while the history reader stops, comes back and stops again. Done, Snooze, Hide, priority and typed text SHALL stay with it, and it SHALL NOT alert a second time.

#### Scenario: Reader stops for an hour
- **WHEN** this computer is paired, its history reader stops, and T3 still lists the ask
- **THEN** the card stays with the same ID, a finished one stays in Closed, and no alert goes out

#### Scenario: Reader comes back
- **WHEN** a card was filed over the link and the history reader then files the same ask
- **THEN** there is one card with the same ID and what the person did to it

#### Scenario: Answer while the reader is away
- **WHEN** this computer is paired, its history reader has failed for a while, and a person answers a card that the reader filed
- **THEN** the answer goes out over the link, and a reply that was half typed before is still in the box

### Requirement: The Conversation of Every Card
A card SHALL open with the conversation of its thread and with its ask marked, whatever machine it came from. The conversation SHALL be the same whichever way Dusk reads it: the same messages, in the same order, back to the first one. It SHALL follow the thread while the card is open. The card SHALL say what it cannot reach or show.

#### Scenario: Linked card is opened
- **WHEN** a person opens a card of a paired machine
- **THEN** it shows the conversation with the ask marked, with its tables, code and links, and it has the buttons of every other card

#### Scenario: Long conversation
- **WHEN** a person goes back through a conversation that T3 gives in many parts
- **THEN** every message of the thread shows once and in order, up to the first one

#### Scenario: Earlier part does not come
- **WHEN** T3 gives the newest messages of a thread but not the ones before them
- **THEN** the card shows the newest ones and offers to load the earlier ones again

#### Scenario: Conversation that is too long to read back whole
- **WHEN** a person goes back so far that more was said since than Dusk reads of one conversation
- **THEN** the card says that the conversation is too long to show from its beginning and that T3 has all of it
- **AND** new messages go on showing, without the oldest ones on the card when Dusk no longer reads back to those

#### Scenario: Question changed in its place
- **WHEN** the agent changes the words of a question while its card is open
- **THEN** the card shows the question in the words that an answer is for, and never in the words it had before
- **AND** a change in the middle of a very long question counts like any other: a reviewed answer is reviewed again, and one to the words before is not sent

#### Scenario: Very long question
- **WHEN** a question is too long to come whole with its card
- **THEN** the card asks for all of it and shows that when these are the words an answer is for, and otherwise says that the middle could not be loaded and offers to try again

#### Scenario: Message that waits for its turn
- **WHEN** a person writes while the agent works, and much is said before the agent begins with that message
- **THEN** the card shows that it waits, misses nothing that was said, and shows the message where the agent began with it afterwards
- **AND** so does a card of this computer whose conversation the history reader gives

#### Scenario: Message that waited and was sent into the work
- **WHEN** a person has T3 send a waiting message to the agent before its work is over
- **THEN** the conversation shows the message where it was sent, and not where it was typed

#### Scenario: Message taken back
- **WHEN** a person takes back a message in T3 before the agent began with it
- **THEN** the conversation does not show it

#### Scenario: Agent writes while the card is open
- **WHEN** the agent of an open card works or writes
- **THEN** the card shows that without a reload, and what the person has typed stays

#### Scenario: Machine asleep
- **WHEN** the machine of an open card cannot be reached
- **THEN** the card keeps the ask and the messages it has, says that this machine cannot be reached, and goes on by itself once it is back

#### Scenario: Token in a message
- **WHEN** a message or the title of a thread holds a token or a key in the form its service gives it
- **THEN** the card, the conversation and the list say that a token is hidden there

#### Scenario: File on another machine
- **WHEN** an agent of another machine names a picture or a file by its path
- **THEN** the card shows the path and the machine that has it, and no file of this computer

### Requirement: What a Person Does to a Card Stays
Done, Snooze, Later, Hide, Priority and Undo SHALL work on every card, alone and with Select, whatever machine it came from and whether that machine can be reached. News from the machine about the same ask SHALL NOT undo them. A new ask on the thread SHALL show. A plain question from a turn another agent began SHALL stand beside an ordinary question, even with the same words, unless the report identifies it as a reminder of the waiting question. A reminder SHALL keep the waiting card and send no second alert.

#### Scenario: Done on a linked card
- **WHEN** a person marks a linked card done and the machine sends the same ask again, also after a restart
- **THEN** the card stays in Closed

#### Scenario: Undo
- **WHEN** a person marks linked cards done with Select and presses Undo
- **THEN** each card is back as it was

#### Scenario: Snoozed card and a repeated question
- **WHEN** a person snoozes a linked card and the agent repeats the same request in closing lines
- **THEN** there is one card, still snoozed

#### Scenario: Hidden card and a repeated question
- **WHEN** a person hides a linked card, the agent repeats the same request in closing lines, and the person presses Undo or Reopen
- **THEN** the card is back, stays on the list, and its answer goes to the question that is open now

#### Scenario: New question
- **WHEN** a person marks a linked card done and the thread later asks something else
- **THEN** a card for the new ask shows and alerts once

### Requirement: An Answer Reaches Its Ask Once
An answer given in Dusk SHALL go to the thread and the ask the card shows, over that machine's own way. It SHALL be sent once, also when the browser asks a second time, and SHALL be refused with the reason when the ask changed, was answered or closed in T3 meanwhile. Text a person typed SHALL stay until the answer is sent.

#### Scenario: Second try of the same answer
- **WHEN** the connection drops while an answer is on its way
- **THEN** the card says that it is not known yet whether the answer arrived and offers to send it again, and after that T3 holds the message once and the card says it was sent

#### Scenario: Second press while an answer is on its way
- **WHEN** an answer to a card is on its way, the history reader comes back or stops, and the person sends again from the card that shows then
- **THEN** the second press is refused because an answer is on its way, and T3 holds one message

#### Scenario: Same question again before the answer is written down
- **WHEN** the agent reads the answer and asks the same question again before Dusk has written the answer down
- **THEN** the card opens again with the new question, on every machine

#### Scenario: Ask changed meanwhile
- **WHEN** a newer ask replaced the one on the card before the answer left
- **THEN** nothing is sent, the card says that the ask changed, and the typed text stays

#### Scenario: Another question alongside the first
- **WHEN** a turn another agent started adds a different plain question before the answer leaves
- **THEN** the answer can still go to the first question and leaves the second open

#### Scenario: Machine asleep
- **WHEN** a person answers a card whose machine cannot be reached
- **THEN** the card says that the machine cannot be reached and that the answer was not sent, the answer stays there to edit or remove, and it goes out once the machine is back if the same ask is still open

#### Scenario: Ask older than the messages T3 lists
- **WHEN** a thread has gone on so long that T3 no longer lists the message with the open ask
- **THEN** the card can still be answered

#### Scenario: Link that may only read
- **WHEN** the link to the machine may read but not write
- **THEN** the card says so before a person types, and names where to change it

### Requirement: Questions and Approvals Are Answered in Dusk
A question or an approval that T3 waits on SHALL show what is asked in the agent's words with the choices T3 offers, and SHALL be answered in Dusk over a paired link, on this computer too. The card SHALL NOT call the thread working while it waits for the person. An answer SHALL go only to the request and the words the person saw. The card SHALL close only when the request is over, and SHALL say how it ended. When Dusk cannot read what is asked or cannot answer, the card SHALL say so and open the thread in T3.

#### Scenario: Question with choices
- **WHEN** an agent on a paired machine asks a question with choices
- **THEN** the card shows the question and each choice with its explanation, and the chosen answer reaches the agent as T3's own page would send it

#### Scenario: Several questions at once
- **WHEN** an agent asks several questions in one request, some with one choice, some with more than one and some with room for an own answer
- **THEN** the card shows all of them, one press sends all answers together, and it is off until every question that needs an answer has one

#### Scenario: What was answered
- **WHEN** an answer was sent
- **THEN** the closed card shows each question with the answer that T3 got

#### Scenario: Answered in T3 first
- **WHEN** the request was answered in T3 before the person pressed a choice
- **THEN** nothing is sent and the card closes with that reason

#### Scenario: Request is over without an answer
- **WHEN** the run was stopped, or the request ran out or was taken back
- **THEN** the card closes and says which of these it was, and nothing on the page calls it done

#### Scenario: Approval that nobody gave
- **WHEN** T3 takes an approval back, for example because it restarted, and the command never ran
- **THEN** the card closes with the reason, and nothing on the page calls it done

#### Scenario: Question changed on the way
- **WHEN** what T3 asks is no longer what the card showed when the person pressed
- **THEN** nothing is sent, and the card shows what is asked now

#### Scenario: Fate of an answer not known
- **WHEN** the connection breaks while an answer is on its way, or T3 breaks off without a reason and cannot be asked again
- **THEN** the card says on every page that it is not known yet whether the answer arrived, offers only the same answer again, and T3 takes it once

#### Scenario: Asked anew after an answer whose fate is not known
- **WHEN** the fate of an answer is not known, and T3 then waits for an answer to other words
- **THEN** the card shows these words and takes an answer to them

#### Scenario: Asked the same again after an answer whose fate is not known
- **WHEN** T3 took an answer, Dusk did not hear so, and T3 then asks the same again
- **THEN** a second try of that answer does not close the card, the card says that T3 asks the same again, and the next press answers that

#### Scenario: This computer without a link
- **WHEN** this computer is not connected with itself, and T3's own tool takes no answer for the thread
- **THEN** nothing is sent, and the card stays open and says to answer in T3 or to connect this computer

#### Scenario: This computer connected only to read
- **WHEN** this computer is connected with itself only to read, and T3's own tool takes no answer for the thread
- **THEN** nothing is sent, and the card says to answer in T3 or to allow answers in Connections

#### Scenario: T3 on this computer does not answer
- **WHEN** an answer goes through T3's own tool, and T3 is off or slow or does not accept the sign-in
- **THEN** nothing is sent, and the card says which of these it is and stays open

#### Scenario: Still listed after the answer
- **WHEN** T3 took an answer and still lists the question
- **THEN** the card stays open, says that T3 took the answer, offers only that one again, and closes once T3 is done with the question

#### Scenario: Token in an own answer
- **WHEN** an own answer still holds the mark that the card shows in place of a token
- **THEN** nothing is sent, and the card says that the mark stands for something hidden

#### Scenario: What a person typed for an answer
- **WHEN** T3 is done with the question, or its thread is archived or gone, also after the person closed the card
- **THEN** Dusk keeps no copy of the typed words, and hides every token in what it tells of the answer

#### Scenario: Page from before an update
- **WHEN** a page that was open before an update sends a text as the answer to a question of T3
- **THEN** nothing reaches the agent, and the page says to load it again

#### Scenario: Link that may only read, or a machine that is asleep
- **WHEN** the link may read but not answer, or the machine cannot be reached
- **THEN** the card shows the question, says why it cannot be answered from here, keeps what was chosen, and sends nothing by itself later

#### Scenario: Words that cannot be read
- **WHEN** T3 waits on a question and Dusk cannot read its words
- **THEN** the card says that the agent asks something in T3 and opens the thread there

#### Scenario: Alert of a question
- **WHEN** a question alerts
- **THEN** the alert names the thread and the question, and it goes out once its words are known

### Requirement: An Approval Is Shown Whole and Given by a Press Alone
When an agent waits for leave to do something, the card SHALL show all that T3 says of it, letter by letter: what the agent wants to do, why, in which folder and on which machine. It SHALL offer those of these three that T3 offers: to allow it once, to allow it for the rest of the agent's session, and to decline it. Only a press on the open card SHALL give one of these answers, and only after the start and the end of the words were in sight. The answer SHALL go only to the request that this very page showed, to its words and to that time of asking. Dusk SHALL store none of these words, and the list, the title and the alert SHALL name only the thread and the kind of thing the agent wants.

#### Scenario: Allowed once
- **WHEN** a person presses "Allow once" on the approval of an agent on this computer or a linked machine
- **THEN** T3 gets that answer once, the agent goes on, and the card closes and says that it was allowed here

#### Scenario: Allowed for the session
- **WHEN** T3 offers leave for the rest of the agent's session
- **THEN** the card has that as a choice of its own, which says what the agent can then do without asking

#### Scenario: What T3 does not offer
- **WHEN** T3 does not offer one of the three, or also offers leave that lasts for good
- **THEN** the card has no button for it

#### Scenario: Declined with a reason
- **WHEN** the agent takes a reason and a person writes one
- **THEN** only "Decline" can be pressed until the reason is cleared, and the agent gets it with the no

#### Scenario: More than one screen
- **WHEN** what the agent wants is longer than the screen
- **THEN** all of it stands on the card, with a number before each line, and no button takes a press before the person came to its end

#### Scenario: Words are only words
- **WHEN** the agent wrote formatting, links, or letters that do not show
- **THEN** the text stands there as it was written, in a frame that nothing else on a card has, with a mark for each letter that does not show and one line that says what these marks are

#### Scenario: Press for the card before
- **WHEN** an approval opens in the place of a card that a person just answered
- **THEN** its buttons take no press before they were in sight for a second

#### Scenario: Nothing gives it by itself
- **WHEN** a person takes the defaults of cards, marks many of them done or uses a key in the list, or a time passes, a rule applies or tidying runs
- **THEN** T3 gets no answer to an approval

#### Scenario: Changed meanwhile
- **WHEN** the agent wants something else by now than the page showed when the person pressed
- **THEN** nothing is sent, and the card shows the new words, says that they changed, and takes a press once they were read

#### Scenario: Asked again meanwhile in the same words
- **WHEN** somebody answered what the page shows, and the agent asks for the very same again before the person presses
- **THEN** nothing is sent, and the card says that the agent asks this again and takes a press for that

#### Scenario: Between two steps
- **WHEN** T3 already waits for the next step of an approval and still has the words of the one before
- **THEN** the card shows no words and offers no answer, and says to try again in a moment

#### Scenario: Next step under the same request
- **WHEN** an agent asks for leave again under the request that was just answered, in other words or the same
- **THEN** the card opens again with the words of now, and alerts again

#### Scenario: Next step after the card was closed by hand
- **WHEN** a person closed the card of an approval without an answer, and the agent then asks for leave to something else under the same request
- **THEN** the card opens again with the new words, and alerts again
- **AND** it stays closed while T3 only says once more that it waits for the one before

#### Scenario: Not all of it can be shown
- **WHEN** T3 has not all of the words, or says something of the approval that Dusk does not know
- **THEN** the card says so, offers no answer, and opens the thread in T3

#### Scenario: T3 on this computer is away
- **WHEN** T3 on this computer does not answer, and its history can be read
- **THEN** the card shows what the agent wants, says that it can be answered once T3 is back, and offers no answer until then

#### Scenario: Session of the agent has ended
- **WHEN** T3 still lists the approval, and the session of the agent has ended
- **THEN** the card says that the agent takes no answer any more, and opens the thread in T3

#### Scenario: Who answered
- **WHEN** an approval was allowed, declined or cancelled
- **THEN** the closed card says which of these it was and whether that was here or in T3, and still shows what was asked while T3 has it

#### Scenario: Locked phone
- **WHEN** an approval alerts, or its card is stored
- **THEN** the alert and the store have the thread and the kind, and no word of the agent's

### Requirement: A Sign-In Is Shown Whole and Kept Nowhere
When an agent asks for a sign-in, a key or a password through T3's own card, the card SHALL show all that T3 shows of it, on this computer with and without the history reader and on a linked machine. The same SHALL hold for a machine that T3 asks to connect, wherever a link to that T3 says so. The title and the alert SHALL name what it is for, without any link or code. Dusk SHALL store none of its other words. The card SHALL close only once T3 is done with the request, and SHALL say how it ended.

#### Scenario: Sign-in page with a code
- **WHEN** an agent asks the person to open a page and enter a code there
- **THEN** the card shows why, with the line breaks and the formatting of the agent, a button that names the host of the page, and the code with a button that copies it

#### Scenario: Several values
- **WHEN** the request asks for more than one value
- **THEN** the card names each of them, and says which one may stay empty

#### Scenario: Link under another name
- **WHEN** the words of the agent hold a link whose text is not its address
- **THEN** the host it leads to stands right after it, in whatever direction the words around them are read

#### Scenario: Page that is not encrypted
- **WHEN** a link leads to a page over plain http
- **THEN** its button and its name in the text say `http://` before the host

#### Scenario: Words are only words
- **WHEN** the reason holds a web page, a table, a picture or the path of a file
- **THEN** the card shows the text of the page or the table, a link to the picture and the path, and opens or loads none of them

#### Scenario: Locked phone
- **WHEN** the request alerts, or its card is stored
- **THEN** the alert and the store have its name and neither the link, the code nor the reason

#### Scenario: Link or code in the name
- **WHEN** the agent wrote a link or a code into the name of the request
- **THEN** the list, the alert and the store have the name without it, and the open card has all of it

#### Scenario: Saved, declined or over
- **WHEN** a person saves or declines it in T3, or T3 stops asking because the time is up, somebody wrote to the agent, or the agent was stopped
- **THEN** the card closes, says that it was saved, that it was declined or that T3 stopped asking, and "Done" only where a person did it

#### Scenario: Machine away
- **WHEN** the T3 that asks cannot be reached, on this computer or another, also after Dusk was started again
- **THEN** the card stays open with its name, says that this T3 cannot be reached, and shows the rest again once it is back

#### Scenario: Words that cannot be shown
- **WHEN** a link is no web page, parts of the request are hidden or cut, or a part of it cannot be read
- **THEN** the card shows the rest, says that T3 has more, and opens the thread there

#### Scenario: Machine to connect
- **WHEN** T3 on a linked computer asks whether another machine may be connected
- **THEN** the card says which one and why, that T3 has more where the agent named the access it wants, and opens the thread in T3 for the answer

### Requirement: What a Person Gives for a Sign-In Goes to T3 Alone
While T3 waits for a sign-in, a key or a password, its card SHALL take what T3 asks for, with "Save securely" and "Decline", wherever a link to that T3 may answer. What a person types SHALL go from the field over Dusk's own server to that T3 and nowhere else. It SHALL NOT be in the database, a log, an error, a draft, a list of sent answers, the browser's storage, an alert, the search or anything the server says. It SHALL leave only for the very request that the card shows, and only while T3 still waits for that one.

#### Scenario: Saved
- **WHEN** a person fills in what T3 needs and presses "Save securely", or Enter in the last field
- **THEN** the T3 that asked gets it once, the fields are empty from that press on, and the card closes when T3 says that it has it

#### Scenario: Declined
- **WHEN** a person presses "Decline"
- **THEN** T3 tells the agent so, and the card closes and says that it was declined here

#### Scenario: Hidden field
- **WHEN** T3 does not say of a field that its text may be seen
- **THEN** the text is hidden, and a button beside it shows it until the next press, or until the page is out of sight

#### Scenario: What was typed is looked for afterwards
- **WHEN** an answer was saved, refused, lost on its way or never sent
- **THEN** no file of Dusk, no line of its log, no answer of its server and no storage of the browser holds what the person typed

#### Scenario: Request changed meanwhile
- **WHEN** T3 asks for something else by now than the card showed
- **THEN** nothing is sent, and the card shows the new request with empty fields and says that it changed

#### Scenario: Request over meanwhile
- **WHEN** it was saved or declined in T3, T3 stopped asking or knows of no such request, before the answer left or as T3 refuses it
- **THEN** the card closes and says how the request ended, and what the person typed does not come back into the fields

#### Scenario: Agent gone
- **WHEN** T3 refuses the answer because the agent that asked has stopped
- **THEN** the card says so, and what the person typed does not come back into the fields

#### Scenario: T3 refuses it
- **WHEN** T3 does not take the answer, or it never left, and T3 still waits
- **THEN** the card stays open and says so in words that repeat nothing of it, and what the person typed is back in the fields if they are still there

#### Scenario: Fate of it not known
- **WHEN** the link breaks after the answer left, or T3 breaks off without a reason and nobody can say whether it has this answer
- **THEN** the card says that nobody knows yet whether it arrived, the fields stay empty, and what T3 says of the request closes the card

#### Scenario: Person goes away
- **WHEN** the page is out of sight for five minutes, or the person opens another card
- **THEN** what they typed is gone, and a card that is still open says so

#### Scenario: T3 away
- **WHEN** the T3 that asks cannot be reached, on this computer or another
- **THEN** the card says so, and nothing can be sent or is kept for later

#### Scenario: Link that may not answer
- **WHEN** this computer is not connected to its own T3, or a link may only read
- **THEN** the card has no field and no button for an answer, says what to connect or to allow, and opens the thread in T3

#### Scenario: Card that is put off
- **WHEN** a person snoozed the card of a sign-in or a question of T3
- **THEN** it has no field for a message, because the agent would get what is typed there as one

### Requirement: A Failed Run Says So
A run that failed SHALL make one card that says that the run stopped and the reason T3 gives, on every machine, and its alert SHALL say the same. Words that were said before in the thread, such as its task, SHALL NOT stand for the reason. What only a person can do, such as a sign-in or a message to somebody, SHALL need more than one press on this card too.

#### Scenario: Failure with a reason
- **WHEN** a run on a paired machine fails and T3 gives a reason
- **THEN** the card and its alert say from the first moment that the run stopped and why, and the open card says it after what was said last

#### Scenario: Failure without a reason
- **WHEN** T3 calls a run failed and gives no reason, also when a step of that run went wrong before
- **THEN** the card says that the run stopped and that T3 does not say why

#### Scenario: Another reason
- **WHEN** T3 tries a failed run again, or a person has the agent go on, and that fails for another reason
- **THEN** the card says that reason, and never the one of the run before

#### Scenario: Limit of a plan
- **WHEN** a run stops because a plan is used up
- **THEN** the card says when that limit ends
- **AND** when T3 has the agent go on by itself then, the card says so and is not urgent
- **AND** the card needs the person again when the agent did not go on soon after that time

#### Scenario: What a reply does
- **WHEN** the card of a run that stopped asks for nothing
- **THEN** its box says that a reply starts the agent again, as long as no limit would stop that run too

#### Scenario: This computer with the history reader
- **WHEN** a run fails on this computer while the history reader reads its threads
- **THEN** its card says why too, whether the reader filed that card for a report or a question of the agent, or the link did because the agent left no word

#### Scenario: Failure without words in a renamed thread
- **WHEN** an agent ends with a closing block that says FAILED and nothing else, and its thread gets another name
- **THEN** its card stays the one card, with what the person did to it

#### Scenario: Failed closing block
- **WHEN** an agent on a paired machine ends with a closing block whose state is FAILED, whether T3 calls its run failed or says that it ended well
- **THEN** the thread has one card that says what failed, the same as on a computer with the history reader, and it alerts once

#### Scenario: Failure that is over
- **WHEN** T3 called a run failed, and a later run of the same thread ends well without a closing block
- **THEN** the card of the failure closes and does not come back

#### Scenario: Newer run that fails in the same words
- **WHEN** a card says that a run failed, and a newer run of the same thread fails in the same words, over the link or with the history reader
- **THEN** there is one card, with the time of the newer run, and it alerts again
- **AND** one that is snoozed or hidden stays as the person left it
- **AND** one that the person opened again although a rule hides it stays open, with its time and without an alert

#### Scenario: Failed run that ends with an ask
- **WHEN** a run fails and its last message asks the person for something
- **THEN** the turn has one card, with the ask, that also says that the run stopped after it and why

#### Scenario: Sign-in for a failed run
- **WHEN** the report of a failed run asks for a sign-in or for a message to somebody and names a default
- **THEN** the card does not offer that default with one press

### Requirement: Updating Keeps the Cards
The first start of a version with one store SHALL file each open ask of a paired machine once, under the ID its card had. It SHALL NOT file an ask that closed before, change a card of this computer, or alert again for an ask that alerted.

#### Scenario: Update with open and closed asks
- **WHEN** an install with open, answered and alerted asks of paired machines starts the new version and starts again
- **THEN** each open ask is one open card, no answered ask shows, and no alert goes out

#### Scenario: Reports that an earlier version left out
- **WHEN** an install starts the first version that shows a FAILED report of a run that ended well
- **THEN** each such report that nobody answered is one open card, and only one written after that start alerts
