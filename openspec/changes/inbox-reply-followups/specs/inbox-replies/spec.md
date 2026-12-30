## ADDED Requirements

### Requirement: Typed Text Lives In One Place
Text a person typed for an Inbox card SHALL be either in that card's reply box or in one message under its conversation. Send SHALL move it into a message, Edit SHALL move it back into the box, and Remove SHALL delete it. Nothing else SHALL delete it: not a newer ask or draft, a closed card, a reload, another card, another window or a failed send. The text SHALL be kept in the browser, and every open window of that browser SHALL show the same text, messages and lines.

#### Scenario: A newer ask arrives while messages wait
- **WHEN** a person sent two messages on a card, the second still waits, and a newer ask arrives
- **THEN** the second message stays under the conversation with the reason, Edit and Remove, and is not sent to the newer ask

#### Scenario: A send times out while its card is not on screen
- **WHEN** a person sends a reply, opens another card, the ask moves and the send gets no answer
- **THEN** the reply is still there when the card is opened again

#### Scenario: Reload in the middle of a send
- **WHEN** the page is reloaded while a message is being sent
- **THEN** the message is still there after the reload and arrives in T3 once

#### Scenario: Two windows on one card
- **WHEN** the same card is open in two windows and the person types or sends in one
- **THEN** the other shows the same text in the box and the same messages with the same lines

#### Scenario: A phone puts Dusk away
- **WHEN** a person types half an answer, the phone closes Dusk, and they open it again
- **THEN** the card has the half answer in its box

#### Scenario: Two windows that know different asks
- **WHEN** one window shows a newer ask of a card than another, and the person types in it
- **THEN** the other shows that text with the line that the ask changed, and writes over none of it

#### Scenario: Edit of a message with others behind it
- **WHEN** three messages for one ask wait, and the person presses Edit on the second
- **THEN** the words of the second and the third are in the box in that order, next to what was typed there since, and only the first goes out by itself

#### Scenario: Dusk is updated while a message waits
- **WHEN** a page from before this change holds a message that did not go out, and is loaded again after the update
- **THEN** the message is under the conversation, says that Dusk was updated, and goes out only after the person edited it

#### Scenario: Two messages of the same moment
- **WHEN** T3 has taken a message that the conversation does not show yet, and the person's next one carries the same time
- **THEN** the next one stands below it

#### Scenario: A clock that was set back
- **WHEN** the clock of the computer is set back between two messages
- **THEN** the second one stands below the first, and Dusk says how long it has waited since the person pressed Send

#### Scenario: Remove by mistake
- **WHEN** a person removes a message that waits and presses Undo
- **THEN** it is back in its place, or right below one that took the same time meanwhile, and goes out as before

### Requirement: One Send Is One Message In T3
A message SHALL get its ID when the person presses Send and SHALL keep it in T3. Sending it again, by the person, by the browser on its own, after a reload or from a second window, SHALL NOT make a second message or a second turn. A message SHALL count as sent when T3 holds its ID, and only then leave the browser. While T3 or Dusk cannot be reached or gives no answer, the browser SHALL say so at the message and SHALL send it again on its own with the same ID, and at once when the machine or Dusk is back. A message Dusk sent SHALL be recognised in T3 by its ID, and text typed by hand in T3 SHALL NOT be taken for it, whatever its words.

#### Scenario: T3 took the message but its answer was lost
- **WHEN** T3 stores a message and the connection breaks before Dusk gets the answer
- **THEN** the next try finds the message by its ID, reports it as sent and posts nothing

#### Scenario: T3 answers slowly
- **WHEN** T3 takes longer to answer than Dusk waits
- **THEN** the message says that T3 has not answered yet, is sent again on its own, and arrives once

#### Scenario: The machine is back
- **WHEN** an answer waits for a machine that was away for an hour, and Dusk reaches that machine again
- **THEN** the answer goes out then, and not only after the time between two tries

#### Scenario: The ask moves while T3 is slow
- **WHEN** a try got no answer, T3 does not show the message, and the ask moves before it can go out again
- **THEN** the message stops, and says that it may have arrived and to check the thread

#### Scenario: The same words typed in T3
- **WHEN** a person types in T3 the words of a message that Dusk sent without an answer
- **THEN** Dusk does not mark the typed message as its own

#### Scenario: The connection drops for a moment
- **WHEN** the connection to T3 drops while a reply is under way and T3 answers again
- **THEN** the reply is looked for and sent again over that connection only, and T3 has it once

#### Scenario: Sent through the `t3` command without an answer
- **WHEN** this device has no connection to its own T3 for more than a minute and the `t3` command gives no answer
- **THEN** the message, or the default, says that it may have arrived and to check the thread, and is sent again only when the person says so

#### Scenario: No answer again after the person looked
- **WHEN** the person sends such a message again, and T3 gives no answer once more
- **THEN** the message stops again and says to check the thread, because the look counted for that try alone

#### Scenario: One message stops in front of others
- **WHEN** T3 refuses a message, and behind it wait one for the same ask and one for a newer ask of that card
- **THEN** the one for the newer ask goes out, and the other says that it waits for the one above

#### Scenario: Dusk stops while a default is under way
- **WHEN** Dusk is stopped after a person took a default and before it went to T3, and the person takes it again
- **THEN** T3 has it once

### Requirement: A Reply Belongs To The Ask It Was Sent For
A message SHALL carry the ask that was on the card when the person pressed Send, and SHALL reach T3 only while the thread still waits on that ask, in the words the person read. When the ask moved, changed or was answered first, the message SHALL stop, say so and offer Edit and Remove, and it SHALL leave only once what was typed in it is back in the box. Text, files and lane in the reply box SHALL stay when the ask changes, with a line that says so until the person edits, sends or clears the text or the files. Choices made for the older ask SHALL be dropped, and an answer typed into one of its questions SHALL move to the box with the number of its question when there were several.

#### Scenario: Answered on the phone first
- **WHEN** a person answers a card on a phone while a message for the same ask waits on the computer
- **THEN** the computer's message is not sent, says that the ask is answered, and keeps its text

#### Scenario: An answer typed for one question of an older ask
- **WHEN** a person typed an answer for the second of three questions, and the agent asks something newer on that card
- **THEN** the box holds `2.` and the typed answer, with the line that the ask changed

#### Scenario: The agent changes the question itself
- **WHEN** a person read a question, and the agent changes the words or the proposed default of that same message before the answer goes out
- **THEN** nothing is sent, the card shows the question as it is now, and the answer waits for another look

#### Scenario: A page that missed the change
- **WHEN** the agent changed the text around its question, Dusk knows it, and a page that still shows the old text sends an answer
- **THEN** nothing is sent, however often that page tries, and the page shows the text as it is now with the answer still in the box

#### Scenario: An answer is refused
- **WHEN** an answer to one of several questions is refused, because the ask changed, the card closed or another window answered that question
- **THEN** the answer waits under the conversation and says why, also after a reload, and Edit puts its words in the box with the number of their question

#### Scenario: Files for a changed ask
- **WHEN** a person attached a file, and the agent asks something newer on that card
- **THEN** the file is still attached, with a line that says to check it before it goes out

#### Scenario: A change to a draft that something came after
- **WHEN** a person asks for a change to a draft, and something was said in its thread after that draft
- **THEN** nothing is sent, the card shows what was said, and the person either asks for the change anyway or has their words back in the box

#### Scenario: A question back in the person's own words
- **WHEN** a person answers "Not sure. What do you recommend?" to the one question of a card
- **THEN** T3 has the words, and the card stays open, whichever version of the page sent them

#### Scenario: One reply to several questions
- **WHEN** a person defers the first of two questions and then sends "Use staging" in their own words, both while Dusk is away
- **THEN** both messages reach T3 once Dusk is back, and the card stays open with its two questions

#### Scenario: The question left beside a confirmed draft
- **WHEN** a card asks to send a draft and to pick a menu, the person confirms the draft in Comms, and then sends "The second menu." on the card
- **THEN** T3 has the words, and the card closes

#### Scenario: Edit of a message whose files do not fit
- **WHEN** a message with five files waits, the box holds five others, and the person presses Edit
- **THEN** the message stays where it is, and a notice says that up to eight files go out at once

#### Scenario: Undo after the agent asked again
- **WHEN** a person hides a card, the agent asks the same again, and the person presses Undo
- **THEN** the card is back with the ask that T3 waits on now

#### Scenario: Edit after the ask changed
- **WHEN** the person presses Edit on a message whose ask changed
- **THEN** its text is in the box with the line that the ask changed, and nothing is sent until the person sends it

#### Scenario: Edit of a message that may have arrived
- **WHEN** a message stopped after a try that got no answer, and the person presses Edit
- **THEN** its words and choices are in the box with the line that they may have reached the agent already, also after a reload

#### Scenario: The ask changes under a press
- **WHEN** the open card shows another ask, and the person presses Send within a second and a half
- **THEN** nothing is sent, and the text stays with the line that the ask changed

#### Scenario: An answer that is on its way
- **WHEN** a person answered one of three questions, and T3 does not have the answer yet
- **THEN** that question shows the answer as given and offers no other, also after a reload, and the other two can be answered

#### Scenario: Words of the person's own that are on their way
- **WHEN** a person typed "Which one is cheaper?" to the one question of a card, and T3 does not have it yet
- **THEN** the message waits under the conversation, and the question still offers its choices

### Requirement: Text Of A Closed Card Is Kept
When a card closes because the agent asked something newer in its thread, what waits on it SHALL go to the card of that newer ask: the text joins what stands in its box, with the line that the ask changed, and files, the lane and messages that stopped go with it. A separate question that leaves the first card open SHALL take none of its text or files. When the first card closes for a replacement, the page SHALL follow it to the new card, where a person who is typing goes on typing. Without such an ask, what still waits on a closed card SHALL show in the Inbox under "Not sent", with the thread's title, Copy, and Delete with Undo, also when Dusk no longer has the card. The requirement "Not Sent Lists Only What Still Waits" says what that is. When something came in there while the list was not on screen, the list SHALL come back at its top. A card on screen whose text has nowhere to go SHALL stay there when it closes, and say that it is closed and that the text was not sent, unless the person put the card away. Send SHALL do nothing for a second and a half on a card that came on screen because the one before it closed by itself. Done, Snooze and Hide SHALL leave a card open while a message is on its way to it, and say so.

#### Scenario: The ask is answered elsewhere while the person types
- **WHEN** a person is typing on a card and the ask is answered in T3
- **THEN** the card stays on screen with the text, the line that the ask is closed and Copy, and no key press reaches another card

#### Scenario: The agent asks something newer while the person types
- **WHEN** a person is typing on a card, on a computer or a phone, and a newer ask replaces that card
- **THEN** the page shows the newer ask with the text in its box, the line that the ask changed and the caret where it was, and the next letters go there

#### Scenario: Text in both boxes
- **WHEN** a card closes for a newer ask whose box already holds text, in one window or in two at once
- **THEN** that box holds its own text with the other below it, once

#### Scenario: A refused answer on a card that closed
- **WHEN** a message waits for a machine, a new ask there replaces the old one, and the machine refuses the message
- **THEN** it stands under the conversation of the newer ask with Edit and Remove, and does not go out by itself

#### Scenario: The card closes while the person speaks
- **WHEN** a person dictates on a card and a newer ask replaces it
- **THEN** the card stays on screen until the words are written down, and then all of the text goes to the newer ask

#### Scenario: Done with text in the box
- **WHEN** a person typed something on a card and presses Done without sending it
- **THEN** the next card opens, a notice says that the text is kept, and it stands under "Not sent" with a way to the closed card

#### Scenario: Back to a list that was scrolled down
- **WHEN** a person opened a card far down the list, sent a message there that stopped, and goes back to the list after the card closed
- **THEN** the list is at its top with "Not sent" in sight, and after that it stands again where the person leaves it

#### Scenario: A card that Dusk no longer has
- **WHEN** a message that stopped waits on a closed card, and that card is deleted because it is a month old
- **THEN** the message stands under "Not sent" with the title that the card had

#### Scenario: Delete by mistake
- **WHEN** a person presses Delete under "Not sent" and then Undo
- **THEN** the text, the files and the messages that stopped are back

#### Scenario: Send as another card takes the place
- **WHEN** the open card is answered in T3 in the moment before a person presses Send, and the next card is on screen with text in its box
- **THEN** nothing is sent, and a notice says that this is another card now

#### Scenario: Done while a message waits for its machine
- **WHEN** the person presses Done on a card whose answer waits for a machine that is away
- **THEN** the card stays open with a notice that the reply is on its way, and closes by itself once T3 there has the answer

### Requirement: Cards Of Linked Machines Use The Same Reply Box
A card of a linked machine SHALL have the same reply box, decisions, messages and lines as a card of this device, and its text SHALL survive a change of card and a reload. The card SHALL name the machine that the answer goes to. It SHALL offer no plan, model or lane, which are set in the T3 of that machine, and it SHALL take files only for an agent on this device. Its replies, choices and defaults SHALL go through the same routes, over that machine's link alone, and SHALL reach T3 there once. Before each send the thread SHALL be read on that machine, and nothing SHALL go out when a person answered the ask there, the agent replaced that ask, or T3 waits on a question or an approval of its own. An ask older than the messages T3 returns SHALL still take an answer in the person's own words, which quotes it, while nothing later answers it. It SHALL take no approval and no default, because the agent may wait for something else by then.

#### Scenario: Three questions of a linked machine
- **WHEN** the card of a linked machine asks three things, two of them with a default
- **THEN** each has a row of its own with its default, and one press sends all answers as one message

#### Scenario: A file for another computer
- **WHEN** a person pastes or drops a file on the card of another computer
- **THEN** nothing is attached, the page says that files stay on this computer, and the typed text stays

#### Scenario: A plan or a lane for a linked thread
- **WHEN** a page asks to change the plan, the model or the lane of a linked thread
- **THEN** nothing changes, and the answer says that they are set in T3, on the computer that runs the thread

#### Scenario: The link becomes read-only while the person types
- **WHEN** a machine takes no more answers from here, and the box of one of its cards holds typed text
- **THEN** the text stays in reach on that card until it is sent or cleared

#### Scenario: Machine offline
- **WHEN** a person sends a reply on a card of a machine that is offline
- **THEN** the message says which machine is offline, stays, and is sent when the machine is back while its ask is still open

#### Scenario: Answered there while the machine was offline
- **WHEN** a reply waits for a machine, and a person answered the ask on that machine before it is back
- **THEN** the reply is not sent, and says that the ask was answered there

#### Scenario: An ask that a long run followed
- **WHEN** the agent wrote so much after an ask that T3 no longer returns the message with it, and nobody answered
- **THEN** the card stays and takes an answer in the person's own words, and that answer goes out once, with a quote of the ask unless the words name the ask themselves

#### Scenario: The agent works for somebody else and says nothing
- **WHEN** an ask still waits, another agent sent the message that began the next run, and in that run the agent has only used tools, so many that T3 no longer returns the ask
- **THEN** an answer in the person's own words goes out once, with a quote of the ask, also while more messages wait for that run to end

#### Scenario: An approval of an ask that T3 no longer returns
- **WHEN** the agent wrote so much after an ask that T3 no longer returns the message with it, and a person approves it or takes its default
- **THEN** nothing is sent, and the card says to look in T3 or to answer in own words

#### Scenario: The link breaks in the middle of a send
- **WHEN** the link breaks after the other T3 took the reply and before it said so
- **THEN** the next try finds the message there by its ID, the card closes, and that T3 has the message once

#### Scenario: One of three items answered
- **WHEN** a person answers one item of a card of a linked machine, or asks something back
- **THEN** the card stays open with what is left, also after T3 sent the message back

#### Scenario: A question back that arrives late
- **WHEN** a question back reaches T3 only after the agent asked something newer
- **THEN** the card of the newer ask stays open

#### Scenario: The same default in two windows
- **WHEN** two windows take the default of the same ask
- **THEN** T3 has one message

#### Scenario: The same question back in two windows
- **WHEN** two windows send the same words for one ask of a linked machine, and the agent has written nothing to the first one yet, also when that one waits behind a run that goes on
- **THEN** T3 has one message, and the same words sent later, for the next ask, or after something else was said on this one, are another one

#### Scenario: A draft confirmed in two windows
- **WHEN** two windows confirm that the draft on a card of a linked machine was sent
- **THEN** T3 there has one message, which names the draft

#### Scenario: A draft that Comms keeps too
- **WHEN** a person confirms such a draft on a card that this device's own link keeps
- **THEN** it is confirmed the way Comms does it, by the record that both share

#### Scenario: A page from before the update
- **WHEN** a page that was opened before the update sends a reply to the address it still knows
- **THEN** nothing is sent, and the page says to reload it and to send the reply again

#### Scenario: A link that may only read
- **WHEN** a person answers a card of a machine whose link may only read
- **THEN** nothing is sent, and the card says that replies are not allowed there and where to allow them

### Requirement: An Ask Counts From When The Agent Finished It
An agent can ask for something and go on in the same run. An ask of a linked machine SHALL count from when the agent finished writing it, whatever time T3 gives it as the run ends: from when the agent began its next message at the latest. A message the person writes in T3 after that SHALL answer the ask. An answer in Dusk SHALL count for its own card and leave a separate plain question open. What they sent before that, what another agent sends, and what Dusk sent without closing the ask SHALL NOT. A message that was sent before the ask and waits for its run to end SHALL NOT close the ask either, also when T3 no longer returns the ask itself. A failure that T3 reports SHALL count from when its run ended, whatever the agent and a person wrote to each other before that.

#### Scenario: Asked and answered before Dusk was connected
- **WHEN** a person answered an ask in T3 while the agent went on, its run has ended since, and Dusk sees the thread for the first time
- **THEN** no card opens for it, and no alert goes out

#### Scenario: Still waiting after its run
- **WHEN** nobody answered such an ask, or all that was sent went out before the agent had finished asking
- **THEN** its card stays open, also after the run has ended and Dusk started again

#### Scenario: Answered in T3 a moment ago
- **WHEN** a person answers a card whose ask was answered in T3 in the middle of its run, and Dusk has not heard of it yet
- **THEN** nothing is sent, and the card says that it was answered there

#### Scenario: A message that waits for the run
- **WHEN** a run goes on so long after its ask that T3 no longer returns the ask, and T3 still returns messages that were sent before it and wait for that run to end
- **THEN** the card stays open, and an answer goes out once

#### Scenario: A run that fails after a person wrote to it
- **WHEN** the agent reports a failure or asks for something, a person writes to it while the run goes on, and then T3 calls that run failed
- **THEN** a card tells of the failure until somebody deals with it after that, and an answer goes out once, also while T3 holds what the person wrote

#### Scenario: A card from before the update
- **WHEN** an earlier version kept such a card open although a person had answered in the middle of the run
- **THEN** it closes the next time a read of the thread holds the ask

### Requirement: The Agent Has Finished Only When It Says So
The question before a draft is sent SHALL name a later DONE only for a message that holds DONE alone on a line, as a closing block writes it. A message that only mentions the word SHALL NOT count, however many there are. When more than a hundred later messages hold such a line and none of the newest hundred closes with it, the question SHALL name the newest of them.

#### Scenario: The word is only mentioned
- **WHEN** more than a hundred later messages mention DONE and none has a closing block that says it
- **THEN** the draft is sent without the question

#### Scenario: One closing block among many mentions
- **WHEN** a closing block says DONE and more than a hundred later messages only mention the word
- **THEN** the question names the message with the closing block

### Requirement: A Request Listed Again Keeps Its Snooze
When T3 drops a pending request and lists the same request again, its card SHALL return to the state it had: open, snoozed until the same time, or hidden by the person. Whether a rule hides it SHALL follow the rules as they are now. A different request SHALL open as a new one. A request whose thread was archived and brought back SHALL NOT stay in Done.

#### Scenario: Snoozed until tomorrow
- **WHEN** a request card is snoozed until tomorrow and T3 drops and lists its request again within the hour
- **THEN** the card is snoozed until the same time

### Requirement: A Removed Card Stays Removed
A card that a person's action removed from Needs You SHALL NOT show again unless something new happened at its source.

#### Scenario: An older read finishes after the action
- **WHEN** a read of the source began before the action and ends after it
- **THEN** the card does not come back
