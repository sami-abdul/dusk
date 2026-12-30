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
- **THEN** the box says that Dusk found no text for Nora in the messages it read, and one press asks the agent for it. The question stays open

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

#### Scenario: Questions to pass on
- **WHEN** earlier lines say what to ask somebody but give no draft
- **THEN** the card quotes the lines and asks the agent for text ready to copy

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
An approval of a default SHALL carry the words of that default as the card showed them, also for a step of the person, and from a page of before that still has a button for a default that says to wait. Where the agent plans something else by now, nothing SHALL go out, and the card SHALL show the new default.

#### Scenario: Another plan by now
- **WHEN** the card shows "Default: use the old list", the agent writes "Default: skip the import" at that moment, and the person presses "Approve default" on what the card still shows
- **THEN** the agent gets no approval, and the card shows "skip the import"

### Requirement: Each answer stays with its part
A new reading SHALL keep answered rows settled. The plan SHALL see each row by its own words with the answer and time, or just the fact of an answer for access requests. Within 20,000 characters Dusk SHALL prefer the ask, replies with their run endings, then related messages and recent endings over progress. After the ask only related program messages may appear, at most 80 characters each. Before the ask the existing limits apply. The next three replies after a request for a secret SHALL stay out. A card about access alone SHALL keep ordinary replies. After the third reply, and when earlier messages are unavailable, only likely secrets SHALL be masked.

#### Scenario: A later reading after many scheduled checks
- **WHEN** an older open card gets its first reading after the update and the evidence lies between scheduled checks
- **THEN** settled rows fold with the words that settled them, and once all rows are settled the card closes with the reason in activity and Undo

#### Scenario: Whose words count
- **WHEN** the plan cites the agent for a binding action
- **THEN** Dusk asks once more about those pairs together and accepts only an explicit verdict of over for each row
- **AND** a refused pair stays refused, a missing answer leaves the row open, and the question counts towards the sixty an hour but no thread turn
- **AND** only the person can settle an access request or an action the agent takes by default, even after its deadline

#### Scenario: The cited line has a qualification
- **WHEN** Dusk checks the agent’s evidence
- **THEN** it includes up to 300 characters on each side of the line in that message, masking links and keys before cutting the text
- **AND** those words can invalidate the evidence but cannot prove completion. A change to them lets the plan reconsider an earlier refusal

#### Scenario: The agent mentions the subject without confirming it
- **WHEN** a later sentence asks about the same payment, sets a condition or says it has yet to happen
- **THEN** the row stays open

#### Scenario: A quote shows only the first sentence
- **WHEN** the plan reads a long question again and leaves it out
- **THEN** Dusk matches the original question and keeps its answer, buttons and text to copy

#### Scenario: A cut in a long message
- **WHEN** a reading cites words that settled a row
- **THEN** only a whole sentence of the original can count, and the card and activity show the same evidence
- **AND** for a binding decision the sentence must fit in 1,500 characters and no cut may split a sentence on its line

#### Scenario: A new question
- **WHEN** a reading finds a new request in a later agent message and no card waits for it or shows it
- **THEN** the earlier card stays intact until the person writes again, the check finds nothing in those exact words or the request gets a card. An offer holds nothing
- **AND** with consent to check missed questions, Dusk checks at most two messages per reading, newest first. Only the ending check can supply a verified quote. Readings of the same ending share the check and its cost. Only a request the plan hands over by message ID can add a card through this check. A plain question from a turn another agent began can stand beside the earlier card without a reading. Both can stay open through a restart
- **AND** without consent the earlier card stays and no retry runs. A scheduled run changes nothing

#### Scenario: The check cannot answer
- **WHEN** the check has no room, fails or returns an unusable answer for the first time
- **THEN** Dusk saves the reading and shows its buttons, dates and texts. It keeps the card open, saves no verdict and retries after the usual pause

#### Scenario: A question too long to send or two unusable answers
- **WHEN** the question exceeds 24,000 characters or the ending check twice gives no usable answer about a message
- **THEN** the old card stays open with its buttons, no new card appears and checking stops for that version of the message, even across a restart
- **AND** only an explicit empty quote means the check found nothing

### Requirement: One Default for Several Questions Stands Once
When several open questions of one list on a card have the same default, it SHALL stand once, whole, above the first of them, and those questions SHALL show no default and no button for it. In front of it SHALL stand which questions it is for: "both", "all" with their number, or the numbers that the questions show, and the first words of a question that no number names. Two defaults SHALL be the same only when the agent wrote them with the same letters, and they have the same time, the same press and the same second press. Where anything differs or cannot be known, each question SHALL keep its own default and its own button.

One press on that default SHALL do what a press on "Approve default" of each of these questions does, and the agent SHALL get the same words for each of them as without this rule. It SHALL NOT answer a question that has another answer, or for which the person has typed something, here or in the reply box. "Approve all defaults" SHALL leave out such a question too. A default that asks for a second press SHALL ask once for all of them.

When a plan has named all the words of a default for some of the questions that the message gives it to, the others SHALL NOT have it, also after these are answered and the plan reads the message again. Where it named less than all of them, every one of these questions SHALL have the whole default. A default that the agent wrote more than once SHALL stay with each of its questions. A question whose default goes SHALL keep its answer, and SHALL lose its time only when that stands in the default alone. A question that has a piece of a default SHALL keep the time of the whole.

#### Scenario: Two dates and a text
- **WHEN** an agent writes "1. New dates for the poster and for the flyer. 2. Send Dana the questions." and "Default: both dates stay as they are, and I review the page next.", and the plan makes two questions of the first point and names that default for these two
- **THEN** the card says "Default for question 1:" with the whole sentence and one "Approve default" above the first date
- **AND** the question about Dana shows no default, and stays open after that press

#### Scenario: The plan names it for none
- **WHEN** the plan reads the same message and names a default for no question
- **THEN** every question has the default

#### Scenario: No plan
- **WHEN** no plan has read a message with three points and one default
- **THEN** the card says "Default for all 3:" once, and one press chooses it for the three

#### Scenario: One is answered by hand
- **WHEN** the person types an answer to one of three questions and then presses "Approve default"
- **THEN** only the other two take the default, and the typed words stay

#### Scenario: It sends something
- **WHEN** the shared default is "I send both offers to the client"
- **THEN** one strip asks once more for all of these questions, and nothing went out yet

#### Scenario: What the agent reads
- **WHEN** the person takes "I keep the blue one" for the questions 1 and 2
- **THEN** the agent reads "1. Default: I keep the blue one" and "2. Default: I keep the blue one", as after a press on each

#### Scenario: Two files
- **WHEN** the default of question 1 is "I delete `logs/.log`" and that of question 2 is "I delete `logs/*.log`"
- **THEN** each stands with its question and has its own button

#### Scenario: A part of a default
- **WHEN** the default is "I take blue. I delete the old files." and the plan names only the first sentence, for one question or for both
- **THEN** both questions have both sentences, and a press asks once more

#### Scenario: Both dates are answered by hand
- **WHEN** the default is for the two dates, the person answers both, the agent writes once more, and the plan reads the message again and names the two dates or leaves them out
- **THEN** the question about Dana still has no default

#### Scenario: One sentence for each question
- **WHEN** the default is "Without an answer by 18:00 I take blue. I delete the old door files." and the plan names the first sentence for the colour and the second for the door
- **THEN** both questions are due at 18:00, and the door still is when the colour is answered

### Requirement: What Only Waits Is No Choice
A default by which the agent only waits or leaves things as they are until it has an answer SHALL have no button, whether a plan or the rules say so. The line below the question SHALL say "Until you answer:" and the agent's own words. "Approve all defaults" SHALL leave such a question out, and it SHALL stay open then. Where several questions share such a default, the line SHALL stand once above them and say which ones it is for. A default that names a time at which the agent goes on, or a step that it takes, SHALL keep its button, and so SHALL one that goes on with something, such as "keep on paying", or whose "until" or "before" names no word of the person. In doubt it keeps its button.

#### Scenario: The default is the opposite of the recommendation
- **WHEN** an agent writes "My recommendation: Move this to tomorrow and set aside an hour for the remaining photos.", "Needs operator: Approve the recommendation or override it." and "Default: Keep due today until you decide."
- **THEN** the card has no "Approve default", and says "Until you answer: Keep due today until you decide."

#### Scenario: One for two questions
- **WHEN** two questions share the default "Neither is built until you say so."
- **THEN** "Until you answer, for both:" and those words stand once, without a button

#### Scenario: All defaults together
- **WHEN** two of three questions have a default that does something, and the third one's only waits
- **THEN** "Approve all defaults" chooses those two, and the third question stays open

#### Scenario: It does something later
- **WHEN** the default says "wait until 18:00, then use the small plan", or "keep on paying for the ads until you decide"
- **THEN** "Approve default" stays

### Requirement: What the Agent Recommends Comes First
The answer that the agent recommends SHALL stand first, as the strong button, with the word "Recommended". A plan SHALL name that answer and the sentence in which the agent says so. It counts only when the agent says that sentence itself, in the message that asks or in a later one, and when it is more than the question or the default. The newest word of the agent SHALL count, and in doubt no answer is recommended. Without a plan only a mark in so many words counts: "(recommended)" behind an answer, or a sentence that itself tells the person to approve "the recommendation". That sentence is no question and names nobody else's. A sentence that a plan names SHALL recommend something in its words, or stand below a heading that does, and one with "not", "never" or "against" there recommends nothing. Where the agent recommends what its default does, "Approve default" SHALL carry the word, and there SHALL be no second button for it. Where it recommends something else, that answer SHALL come first and the default behind it. What goes out SHALL name the recommendation, never the default.

#### Scenario: A yes to the recommendation
- **WHEN** a plan has read the message about the photos
- **THEN** the first button is "Yes" with "Recommended", then "No", "Something else" and "Not now"
- **AND** a press on it tells the agent "Yes, as you recommend."

#### Scenario: Another default
- **WHEN** an agent recommends "blue" and writes "Default: I take green at 18:00."
- **THEN** "Blue" stands first with "Recommended", and "Approve default" stands behind it with those words and that time

#### Scenario: No sentence says it
- **WHEN** the plan names an answer and no sentence of the agent, or the words of a mail that the agent cites
- **THEN** no button says "Recommended"

### Requirement: A Quoted Word Is a Button
A word in quotation marks that the agent asks the person to say SHALL be a button, also before a plan has read the message and without one. The button SHALL have the word with a capital, and the agent SHALL get the word as it stands there. "Something else" and "Not now" SHALL stand beside it. A quoted word that is the name of something, somebody else's, or meant for somebody else SHALL be none, and neither SHALL the word that tells of a step the person has done: "Done" says that one. Without a plan the press SHALL ask once more unless all that stands behind the word is one piece of the agent's own work: a further clause, an amount or a receiver there makes it ask.

#### Scenario: Fix it
- **WHEN** no plan has read `Say "fix it" to have the repair built.`
- **THEN** the question has "Fix it", "Something else" and "Not now", and one press sends `fix it`

#### Scenario: Nobody knows what it sets off
- **WHEN** no plan has read `Say "go" to start the trial.`
- **THEN** a press on "Go" opens the strip, and nothing went out yet

#### Scenario: More stands behind the word
- **WHEN** no plan has read `Say "fix it" to have the repair built: the page is sent to all buyers.` or `Say "go" to have the roof repaired for 400 euros.`
- **THEN** a press asks once more

#### Scenario: No answer
- **WHEN** an agent writes 'The button "Send" is broken, say when I may look at it' or 'Reply with the text "See you at ten" to Robin'
- **THEN** no button has those words

#### Scenario: The reading comes after the press
- **WHEN** the person has chosen "Fix it" among several questions, and the reading that comes then has that word too
- **THEN** the answer stays chosen, and goes out as `fix it`

### Requirement: Done reports a step
Without a plan reading, the list, open card and keyboard SHALL omit "Done" when the first step asks only for words, a choice or a yes. A choice SHALL require words. A simple request for a yes or a go SHALL offer "Yes" when safe and the server SHALL accept it. Real steps and unclear cases SHALL keep their existing buttons and sensitive items SHALL keep their extra checks.

#### Scenario: A value and a real step
- **WHEN** one item says "A day for the test." and the next says "Set the date on the server to UTC"
- **THEN** only the second offers "Done"

#### Scenario: Permission or a choice
- **WHEN** the agent asks for "Your yes to the wording." or "Confirm 9 am or 9 pm for the call."
- **THEN** only the first offers "Yes" and neither offers "Done"

#### Scenario: The answer goes elsewhere
- **WHEN** a person must answer somebody else, set a date in a calendar or confirm a booking with a hotel
- **THEN** the item retains "Done", even if it mentions a value or an alternative

#### Scenario: Permission and a second question
- **WHEN** an agent asks for the go-ahead and also asks which option to use
- **THEN** the item asks for words without offering "Yes"

#### Scenario: A task link with a hidden address
- **WHEN** the page shows the task number and "your yes to the wording" without the hidden address
- **THEN** the server checks the same words for permission and still checks the original item for changes
