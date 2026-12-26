# ask-stands-alone Specification

## Purpose
How the card shows what an agent asks, one thing at a time, and what a press does.

## Requirements

### Requirement: A Question Needs Nothing Else
A card SHALL show each thing that an agent asks in a box of its own: what is asked, what it is about, until when, what happens without an answer, what it points at, and its own answers. The number that the agent gave it SHALL stand there, and none where the agent gave none. A time SHALL be on the clock of the person, with the agent's own time and place beside it where the two differ. A text for somebody SHALL stand there whole and word for word, with who gets it and where, with Copy, and with a way to that conversation where Dusk has it. Where the sentence of the plan shares no word with what the agent wrote, the agent's words SHALL stand beside it.

#### Scenario: Two things in one message
- **WHEN** an agent asks where the reviews go, with "browser" or "email" to say, and asks the person to send Nora a text by 18:30 in Istanbul
- **THEN** the card has two boxes
- **AND** the first one offers "Browser" and "Email", and the second one shows the text for Nora with Copy, and 20:30 with "18:30 in Istanbul" beside it for a person in Karachi

#### Scenario: The agent did not give the text
- **WHEN** an agent asks the person to send Nora the text, and no message holds one
- **THEN** the box says that the agent did not give it, and one press asks the agent for it. The question stays open

#### Scenario: A changed text
- **WHEN** the person changes the text for Nora, sends it by hand and presses "Done"
- **THEN** the agent reads the text that went out
- **AND** the change is still in its place when that answer could not go out

#### Scenario: Another answer while the text is open
- **WHEN** the person changes the text and then picks "Not now" or another answer, also with a key
- **THEN** the text closes and that answer shows as chosen
- **AND** what was changed is there again once the text is opened

#### Scenario: A changed text and "Not now"
- **WHEN** the person has changed the text and puts the question off to Monday
- **THEN** the question says "On its way" until the agent has that answer
- **AND** then the changed text stands in the box of the question, closed, as what "Done" will tell the agent, and "Change the text" opens it as the person left it

### Requirement: One Press for the Only Question
With one question in view a press on an answer SHALL send it, and its button SHALL say where the answer stands when it did not go out. It SHALL only choose the answer when the reply box holds text, a file or a lane, while the person dictates something for that box, and when it is a yes to a question that no plan has read. Send SHALL wait until dictated words are text, and SHALL say so. With several questions a press SHALL choose, and one Send SHALL take all chosen answers along in one message. The words for the agent SHALL stand on the card before they go out, unless the button says all of them. While a pointer, a finger or the focus is at the questions, no press SHALL turn from choosing into sending.

#### Scenario: One question
- **WHEN** a card asks one thing and the person presses "Browser"
- **THEN** the answer goes out at that press

#### Scenario: Something stands in the reply box
- **WHEN** the person has written a note and presses "Browser"
- **THEN** the answer is chosen, and Send shows what goes out with it

#### Scenario: A recording still runs
- **WHEN** the person dictates a note and presses "Browser" before its words are in the reply box
- **THEN** the answer is chosen, and Send sends nothing until the words are there or the recording is discarded
- **AND** then both go out in one message

#### Scenario: Several questions
- **WHEN** a card asks three things and the person presses an answer in two of them
- **THEN** nothing goes out before Send, and the line beside it says that one question stays open
- **AND** Enter in the empty reply box sends them as well

#### Scenario: A typed line asks why
- **WHEN** three questions are open, the person chooses the default for question 2 and types "1. Why?"
- **THEN** Send SHALL give no exact count of the questions that stay open while the line still needs reading

#### Scenario: A question is answered while somebody is there
- **WHEN** the person's own words settle one of two questions while the pointer is at the other one
- **THEN** a press on that one still chooses, until the pointer has left the questions
- **AND** the same holds when a button answered that question, on this card or on another device

### Requirement: A Second Press Where It Cannot Be Taken Back
An answer that reaches a person, money or an access, that cannot be taken back, or that nobody could judge SHALL open a strip under its question with the agent's own words and the words that go out, and SHALL go out only with the press there. Two things SHALL count: what a plan says that an answer sets off, and what the rules know by the words of the question, of its default and of the answer. No plan SHALL take away a press that the rules ask for. For the rules a merge can be taken back, unless the question, what it is about or its default names anything live, such as production, a release, a deploy or customers. They SHALL also know what a question asks for behind "Shall I" and "OK to". Whatever the rules know of the question, three answers that were read SHALL go out with one press unless the plan says that they set something off: the report that a text was sent, a bare "Done", and a bare "No" where the question holds nothing back. For "Done" the rules SHALL judge what the agent does after the step of the person. The strip SHALL say why it asks, and so SHALL the row that sends while the list of questions is folded.

#### Scenario: A later step in a default deletes files
- **WHEN** the default says "Archive the logs and, after verification, delete them" and the person presses "Approve default"
- **THEN** the rules SHALL ask once more, wherever the word appears in the default
- **AND** the same rule SHALL cover delete, remove, erase, wipe, purge, drop, destroy, discard, revoke, overwrite, publish, deploy, charge and refund as whole words, including their forms ending in s, d, ed or ing

#### Scenario: Texts go live
- **WHEN** the person presses "Accept all" for texts that customers will see
- **THEN** a strip says that this reaches people outside, with the words of the agent and "accept all", and nothing went out yet

#### Scenario: A merge that goes live
- **WHEN** no plan has read "Merge the pull request that changes the production database?" and the person presses "Approve default"
- **THEN** a strip asks once more, and nothing went out yet

#### Scenario: The plan calls that merge harmless
- **WHEN** a plan has read the same question as work that can be taken back, and the person presses "Approve default" or "Yes"
- **THEN** a strip asks once more, and the server refuses the answer without that press

#### Scenario: It goes live by itself
- **WHEN** no plan has read "Merge PR 41 into main? The site deploys from there by itself." or "Shall I publish the page?", and the default is to do it
- **THEN** a press on "Approve default" opens the strip

#### Scenario: An answer that only points
- **WHEN** an agent writes "Option A: archive the old backups. Option B: delete the old backups. Reply "use option A" or "use option B"." and a plan calls both harmless
- **THEN** a press on "use option B" opens the strip

#### Scenario: Done, and then it goes live
- **WHEN** an agent writes "Read the page and tell me. Then I publish it.", and the person presses "Done"
- **THEN** a strip asks once more
- **AND** after "Publish the page in the store and tell me." the same press sends "Done."

#### Scenario: Done after a sign-in
- **WHEN** no plan has read "Sign in. Then I deploy to production." and the person presses "Done"
- **THEN** the strip SHALL ask once more and the server SHALL refuse "Done" without that press

#### Scenario: A subscription even when the agent leaves out "paid"
- **WHEN** the agent proposes to renew, extend or upgrade a subscription, licence, membership, domain, hosting, seat, tier or plan
- **THEN** the rules SHALL ask once more even when a plan calls the default harmless
- **AND** renewing a token, certificate or session or extending a deadline or branch alone SHALL need no extra press

#### Scenario: No lets the agent deploy
- **WHEN** the agent asks "Should I defer deploying to production?" and the person presses "No"
- **THEN** the strip SHALL ask once more even if a plan says the answer does nothing

#### Scenario: Back
- **WHEN** the person presses Back in the strip
- **THEN** nothing is chosen, and the keyboard is on the button that opened it

### Requirement: Not Now Asks Until When
"Not now" SHALL ask until when, in a menu with tomorrow, Monday, a day to pick and "Without a day", and SHALL say there what it does. On a Sunday the menu SHALL name that Monday once, as tomorrow. The menu SHALL offer only days after today and within a year. A press that waited for a computer SHALL still go out on its day, and SHALL be refused once that day is over. The question SHALL stay open, stand under that day in Needs you, and show the day with Undo, which gives it its old day back. The agent SHALL get the day in words, and that it is not to act on this yet. No DONE of the agent SHALL close such a question before the person has answered it or the agent asks the same anew. "Without a day" SHALL take an earlier day off. Where the message with that day never got to the agent, the day SHALL go with it. An offer that nothing waits for has nothing to put off. Where the agent's own answer is "not now", this button SHALL stand for it, and there SHALL be no second one.

#### Scenario: Until Tuesday
- **WHEN** the person presses "Not now" on Friday, picks 29 December, and one question is in view
- **THEN** the agent reads "Not now, I come back to this on Tuesday 29 December. Do not act on this yet."
- **AND** the question says "Moved to Tue 29 Dec" with Undo, and its card stands under that day

#### Scenario: The agent asks "now or not now"
- **WHEN** a message says "Reply “now” or “not now”"
- **THEN** the question has the button "now" and one "Not now", which asks until when and leaves the question open

#### Scenario: Chosen among several
- **WHEN** a card asks three things and the person puts one of them off to Monday
- **THEN** its button says "Not now · Mon 28 Dec", nothing went out, and the menu has a line that takes the answer back

#### Scenario: Undo
- **WHEN** the person presses Undo on that day
- **THEN** the question has the day that the agent gave it, and says when the person said "Not now"

#### Scenario: Dusk on another computer
- **WHEN** another Dusk reads that thread
- **THEN** the question stands under the same day there

#### Scenario: The person adds a note to the only question
- **WHEN** the person types "1. blue" or "On “Which colour?”: blue" beside "Not now" for tomorrow on "Which colour?"
- **THEN** the agent SHALL get both the day and the note as the preview shows them
- **AND** the question SHALL stay open under tomorrow

#### Scenario: The day followed by thanks
- **WHEN** the person adds "Thanks" after a dated "Not now" on the only question
- **THEN** another computer SHALL find the day on its own line without a plan

#### Scenario: The message never got there
- **WHEN** the person takes the message with "Not now" out of the queue of T3 before the agent has it
- **THEN** the question has the day that the agent gave it, and no longer says that the person moved it

#### Scenario: Chosen some days ago
- **WHEN** a day was chosen and not sent, and it is over
- **THEN** nothing goes out before the person has picked a later one

### Requirement: The Place of the Answers Is Quiet While a Plan Reads
While a plan reads what a message asks, one quiet line SHALL stand where the answers will be, for as long as the server says at most. After that the card SHALL offer what the rules know. A person who is answering already SHALL NOT wait, and nobody who is at the answers when the plan begins SHALL lose them. A reading that comes later SHALL show only once the pointer, a finger, the keyboard and an open menu have left the questions, or with the next answer on the card. The focus that a press leaves on a button SHALL NOT count.

#### Scenario: A message that just came
- **WHEN** the person opens a card two seconds after the agent asked
- **THEN** the question is there with "Reading what it asks. The answers come in a moment.", and the answers come into that place

#### Scenario: A late reading
- **WHEN** the reading comes while the pointer is on "Approve default"
- **THEN** that button stays as it is, and the new answers show once the pointer has left the questions
- **AND** a press in the first second and a half after that sends nothing and says that the ask changed, however long the server has had the reading

#### Scenario: A quick reading under somebody who types
- **WHEN** the person types an answer, and the plan has read the message two seconds later
- **THEN** the field keeps its place and the caret, and the new answers show once that answer is sent or taken back

### Requirement: What Was Asked Before Is One Line
What only an earlier message of the conversation asks for SHALL fold into one line, "Asked before", with how many are open. It SHALL NOT count for the only question, for the count in the head or for "Approve all defaults". It SHALL stand open when nothing else is left, and while the person works on something in it, also with a line in the reply box.

#### Scenario: One new question and two old ones
- **WHEN** the newest message asks one thing, and two from before are still open
- **THEN** the card shows that one, a press on its answer sends it, and "Asked before" says "2 open"

### Requirement: A Numbered Line in the Reply Box Is an Answer
On a card with several questions a line in the reply box that begins with the number of an open question SHALL show on that question at once, and SHALL let go of a button that was chosen there. The buttons of that question SHALL take no press while the line stands. Without the line the button SHALL NOT come back by itself. A line SHALL go by the number that stands on the question, and SHALL NOT go by the place of a question that shows none. A number elsewhere in a line, a number that two questions share, and any number on a card with one question SHALL be plain text. Where Dusk writes an answer to a question that has no number of its own, the agent's words SHALL name it, and Dusk on another computer SHALL count that line for the same question.

#### Scenario: Typed instead of pressed
- **WHEN** "Approve default" is chosen on question 2 and the person writes "2. the matt one"
- **THEN** question 2 says "In your message: “the matt one”", and nothing is chosen there
- **AND** after the person deletes the line, nothing is chosen there either

#### Scenario: The agent counts on
- **WHEN** a card shows the questions 4 and 5, and the person writes "5. blue"
- **THEN** question 5 says "In your message: “blue”"
- **AND** "2. blue" is plain text, although the card has a second question

#### Scenario: Questions without numbers on another computer
- **WHEN** a plan has read that an agent asks two things without numbers, and the person answers both at one Send
- **THEN** each line begins with the words of the agent, such as "On “Which colour for the door?”: the blue one"
- **AND** Dusk on another computer closes both questions with those lines

### Requirement: What the Agent Settled Is Told in Its Name
A question that later words of the agent settle SHALL fold, SHALL show those words as the agent's own, and SHALL say "Settled" and not "Answered", because the person answered nothing. The person SHALL still be able to answer it.

#### Scenario: The agent did it meanwhile
- **WHEN** an agent asks "Shall I book the van?" and writes later "The van is booked, nothing to decide any more"
- **THEN** the question folds with "The agent wrote" and those words, and with "Answer"
- **AND** after "Answer" the person sees the question with its answers again, and "Leave it settled" folds it

### Requirement: A Question Says Where Its Answer Stands
Where an answer does not go out by itself, its question SHALL say so beside its answers until that is over: "Waiting" while it waits for a machine, "Not sent" when it was refused, and "Not confirmed" when nobody knows whether it arrived. That SHALL also hold when the refusal comes long after the press. Where nothing is left to send again, "Not sent" SHALL go away after a few seconds. The next answer to that question SHALL take the place of the one that did not go out, at one press, in the strip and with Send. Where the earlier message may have arrived, or holds words, files or an answer to another question that still waits, nothing SHALL go out, and a notice SHALL say why.

#### Scenario: Refused later
- **WHEN** an answer waited for Studio, and T3 there refuses it an hour later
- **THEN** the question says "Not sent" on the open card, and its answers can be pressed again

#### Scenario: A typed answer did not go out
- **WHEN** a message with a typed answer and no note did not go out and the person picks "Not now" on that question
- **THEN** the card SHALL keep the earlier message for Edit or retry and send nothing

#### Scenario: Pressed again after a refusal
- **WHEN** an answer that asks twice was refused, and the person presses it and "Send this answer" again
- **THEN** that press goes out in place of the refused one, and the question does not say "Waiting"

### Requirement: An Approval Names the Default It Saw
An approval of a default SHALL carry the words of that default as the card showed them, also for a step of the person and for a default that says to wait. Where the agent plans something else by now, nothing SHALL go out, and the card SHALL show the new default.

#### Scenario: Another plan by now
- **WHEN** the card shows "Default: wait for the sign-in", the agent writes "Default: skip the import" at that moment, and the person presses "Approve default" on what the card still shows
- **THEN** the agent gets no approval, and the card shows "skip the import"
