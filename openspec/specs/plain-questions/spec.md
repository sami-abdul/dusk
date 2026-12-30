# plain-questions Specification

## Purpose
Which messages without closing lines ask the person for something, and what their cards do.

## Requirements

### Requirement: A Question in Plain Words Is a Card
When an agent has ended its run with a message that has no closing lines and asks the person for something, the Inbox SHALL show a card for it. A message asks when it puts a question to the person, asks for an answer without a question mark, names what the agent needs from the person before it can go on, or says that it goes on once the person has said or done something. It SHALL count wherever it stands in the message, also above a list of choices or above reasons. The question marks "?", "？" and "؟" count.

Words in code, quotes, links and tables SHALL NOT count. Neither SHALL what somebody else asked, such as the paragraph or the list right below "The customer wrote:" or "You asked:", a question that the message answers itself, a sentence about what an app asks or needs, one that says that nothing is needed, nor a closing courtesy such as "Let me know if you want pictures too" or "Feel free to ask".

A question to which only the person has the answer SHALL count whatever stands after it, such as a reason, a word on what happens after a yes or a no, or that there is no hurry. When something is still missing, not decided or not begun, the message asks. When it was missing and is there now, the message does not.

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

#### Scenario: Nothing is needed
- **WHEN** a message ends with "No action needed from you." or "This does not need your approval."
- **THEN** there is no card

#### Scenario: Nothing is needed but one thing
- **WHEN** a message ends with "I don't need anything else from you except the API key." or "There is no decision from you yet."
- **THEN** there is a card, because the agent waits for that

#### Scenario: A word about the question
- **WHEN** a message ends with "Should I delete the old table? It is still used by the nightly job."
- **THEN** there is a card, because only the person can say whether they want that

#### Scenario: What a yes or a no leads to
- **WHEN** a message ends with "Should I merge it? Yes: I do it today. No: I leave it."
- **THEN** there is a card

#### Scenario: A question about what the person said
- **WHEN** a message ends with "Should I use the address you mentioned? The old one still works."
- **THEN** there is a card

#### Scenario: A report in the words of its reader
- **WHEN** a message says "What do you need to do? Restart the app once." and asks nothing else
- **THEN** there is no card

#### Scenario: Still missing, or here by now
- **WHEN** a message ends with "I still don't have everything I need from you.", or with "I now have everything I need."
- **THEN** there is a card for the first one, and none for the second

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

### Requirement: A Question Stays Until It Is Dealt With
Dusk SHALL look separately at runs another agent began and at all other runs. The first group SHALL add its newest question beside the ordinary cards. An earlier card the person reopened or moved to another day can still wait alongside it. A question in one group SHALL NOT replace a plain question in the other. Within each group, only the newest offer SHALL stand while no question waits. Dusk SHALL keep each stored question in its original group and count a new plain question whose turn has no visible start as a separate report while an ordinary question waits unanswered, including when checking a reply. When T3 names the starting message, a later report or helper notice SHALL NOT count as the start. Dusk SHALL treat the turn as the person's own if they wrote during it or if the missing starting message has a plain UUID or an ID that Dusk sent.

In each group the newest question that an agent asked since the person last wrote in its thread SHALL stay on the list, whatever the agent does after it. A message the person writes in T3 SHALL close it. A newer question in that group SHALL take its place, subject to the rules for reopened cards, moved items and reminders. Closing lines that ask for something under any word but `DONE` SHALL replace both. An offer SHALL NOT take the place of a question. A question that the person asks back in the Inbox SHALL NOT close it, neither SHALL what the agent replies to that, nor an answer in the Inbox to another card of the thread.

Closing lines under `RUNNING` or `FAILED` that ask for nothing SHALL leave it open. A `DONE` SHALL close it only when the agent wrote both in one run with no message in between, as with a question that has closing lines, whether that `DONE` asks for something itself or not. A `DONE` from before the machine was connected for the first time, or from before the first start with this rule, SHALL close what was asked before it.

When closing lines under `RUNNING` or `DONE` take its place and ask the same, its card SHALL go on with them, with its snooze and without another alert.

What an agent, the system or a schedule puts into the thread SHALL NOT count as a message of the person, also when T3 names the person who made the schedule as its author.

#### Scenario: The agent wakes up by itself
- **WHEN** an agent asks and stops, and later a test in the background ends, a helper sends its result, a schedule starts or another agent writes, and the agent answers without asking anything
- **THEN** the card stays as it is the whole time, and no second alert is sent

#### Scenario: One more line in the same run
- **WHEN** an agent asks "Monday or Tuesday? Tell me which day you want.", goes on working and ends the run with "I noted the open point."
- **THEN** the question has a card

#### Scenario: A newer question
- **WHEN** the agent goes on in the same group and asks something else without an intervening reminder
- **THEN** the card shows the newer question, and it alerts

#### Scenario: The person answers in T3
- **WHEN** the person writes in that thread in T3
- **THEN** the card closes and Closed says that it was answered in T3

#### Scenario: The person asks back in the Inbox
- **WHEN** the person answers "Should I publish it?" with "What does it cost?", and the agent replies "Five euros a month."
- **THEN** the card stays without a second alert, until the person answers it or puts it away

#### Scenario: The reply asks something itself
- **WHEN** the agent replies "Five euros a month. Which plan do you want, the small or the large one?"
- **THEN** the card shows that question, and it alerts

#### Scenario: The agent is done with something else
- **WHEN** a schedule or another agent starts a run in that thread, and the agent ends it with `DONE`
- **THEN** the card stays, because nobody answered it

#### Scenario: The agent is done with the run that asked
- **WHEN** an agent asks "Monday or Tuesday? Tell me which day you want.", goes on in the same run and ends it with `DONE`
- **THEN** there is no card

#### Scenario: Closing lines that ask
- **WHEN** the agent goes on by itself and ends a message with `NEEDS YOU` and a question
- **THEN** that question has the card

#### Scenario: The agent goes on and asks the same
- **WHEN** the agent goes on by itself and ends a message with `RUNNING` and the question once more
- **THEN** the same card shows it in the newer words, stays snoozed if it was, and nothing alerts

#### Scenario: The agent goes on and asks something else
- **WHEN** the agent goes on by itself and ends a message with `RUNNING` and another question
- **THEN** that question has a card, and the one in plain words closes

#### Scenario: A schedule is done and has a wish
- **WHEN** a schedule starts a run in that thread, and the agent ends it with `DONE` and asks for something else
- **THEN** both have a card

#### Scenario: Opened again
- **WHEN** the person puts the card away and then opens it again, and the agent asks something else
- **THEN** both cards are open, until the person answers them

#### Scenario: T3 leaves the question out
- **WHEN** the agent works so long after its question that what T3 sends of the thread does not hold the question any more
- **THEN** the card stays

#### Scenario: The person goes back in T3
- **WHEN** the person goes back in T3 to before the run that asked
- **THEN** the card closes

### Requirement: Only Questions for the Person
A message SHALL count whole only when it ended a run that got through. When the agent went on after it in the same run, or the run failed or was stopped, it SHALL count only when its question speaks to the person or it says that the agent waits for them. In a thread that belongs to the person, a question SHALL count whoever began the run. In a thread an agent or schedule opened, the extra question from a run another agent began SHALL count only after the person's first message, form answer or feedback with an approval. Other questions SHALL keep their earlier limits. A thread the person or T3's command opened SHALL have no such limit. While a message of the person waits that the agent has not read, a question SHALL have no card.

#### Scenario: An agent talks to itself
- **WHEN** an agent writes "I need the log first." or "Is the build through?" and goes on in the same run
- **THEN** there is no card

#### Scenario: The list is faster than the message
- **WHEN** T3's list says that a run is over before its last message has reached Dusk
- **THEN** a question in the middle of that run makes no card and no alert, and an older question that had no card gets none either until that message is here

#### Scenario: The connection broke during a run
- **WHEN** the person wrote to an agent and the connection breaks while it works on that, and T3 does not name that run any more once the connection is back
- **THEN** the run counts as over, and what the agent asked at the end of a later run has a card

#### Scenario: The person answers in Dusk
- **WHEN** an agent opens a thread, the person answers a T3 form in Dusk and the agent ends that run with a plain question
- **THEN** the question has a card

#### Scenario: The person answers in T3
- **WHEN** the person answers the same form in T3 and the agent ends that run with a plain question
- **THEN** the question has a card

#### Scenario: Another agent asked something
- **WHEN** a report from another agent starts a run in the person's thread and the agent asks "Should I merge it?"
- **THEN** the question has a card and a later report that asks nothing leaves it open

#### Scenario: Only agents have written
- **WHEN** an agent opens a thread and its agent asks a plain question before the person has written there
- **THEN** the question has no card and stays closed after the person's first message

#### Scenario: The person wrote earlier
- **WHEN** the person has written in a thread that an agent opened and another agent starts a later run that ends in a plain question
- **THEN** the new question has a card

#### Scenario: The run was stopped
- **WHEN** a run is stopped right after "Should I publish it now, or wait until Monday?"
- **THEN** the question has a card

#### Scenario: First words with an approval
- **WHEN** the first thing the person writes in a thread an agent or schedule opened is feedback on an approval
- **THEN** an earlier question from a run another agent started stays closed and a question at the end of that same run has a card

#### Scenario: A report leads to a new question
- **WHEN** another agent starts a run that ends with a new question while a card still waits
- **THEN** both questions have a card and only the new one alerts

#### Scenario: A second report
- **WHEN** a second report starts another run with a new question
- **THEN** it takes the place of the question after the first report, Closed says why and only the new card alerts

#### Scenario: Two cards and an answer
- **WHEN** the person answers either question in Dusk
- **THEN** the other stays open, also after a restart, and a message in T3 answers both

### Requirement: One Card for One Stop
A plain question from a run another agent began SHALL stand beside these cards, including a pending form or approval. It SHALL NOT hold back another card. The rules below concern ordinary questions.

A question in plain words SHALL have no card while another card of its thread stands in front of it: that of something T3 itself asks, of closing lines that the agent stopped with, or of the run that asked it and then failed, whose card says both. What the agent asks under `RUNNING` or `DONE` SHALL NOT stand in front of it. Once that other card is closed, or the person has put it away, the question SHALL have its card, also when T3 no longer sends its message. A card that was there before SHALL come back as it was, without a second alert. In the same way, closing lines and a failed run SHALL wait behind what T3 itself asks, and SHALL have their card when the person puts that one away.

An answer in the Inbox to closing lines or to a failed run is a message of the person, so it SHALL count for the question behind that card too, and the question SHALL NOT come up while the answer is on its way to T3. An approval says nothing to a question. An answer to one of T3's own forms SHALL close what the agent asked in its text before that form. When the person gives that answer in the Inbox, the form SHALL count as in front until T3 says that it has it, and neither a question nor closing lines SHALL come up in between.

A run that fails after the question is a stop of its own, also when only its closing lines say that it failed. Its card SHALL stand next to that of the question and alert as always. An offer SHALL wait as long as that failure is the last word of the thread, also when the person puts the card of the failed run away. Which cards a thread has SHALL NOT depend on whether Dusk was running at the time, started since, or has just been connected.

#### Scenario: T3 asks for an approval
- **WHEN** T3 waits for an approval in a thread with such a question
- **THEN** only the approval has a card, and the question has one again once that is decided

#### Scenario: The card in front is put away
- **WHEN** closing lines or an approval have the only card of a thread whose agent has also asked something in plain words, and the person puts that card away
- **THEN** the question has a card at once, and it alerts unless an alert told of it before

#### Scenario: The card in front is answered
- **WHEN** the person answers the closing lines in the Inbox, and the agent has also asked something in plain words after them
- **THEN** no card comes up for that question, because T3 shows the answer below both

#### Scenario: The run that asked failed
- **WHEN** a run fails right after its agent asked something, and the person puts the card of the failed run away
- **THEN** the question has a card at once

#### Scenario: The agent asked something before without stopping for it
- **WHEN** an agent asked something under `RUNNING` and later stops with a question in plain words
- **THEN** both have a card, and "Yes, please." typed in T3 answers the question that it stopped for

#### Scenario: Closing lines behind an approval
- **WHEN** T3 waits for an approval in a thread with closing lines that nobody has answered, and the person puts the card of the approval away
- **THEN** the closing lines have a card at once

#### Scenario: A run fails later
- **WHEN** an agent asks and stops, and a run that a schedule began in its thread fails
- **THEN** the question and the failed run both have a card, also after Dusk started again, and both close when the person writes in that thread in T3

#### Scenario: The agent says that something failed
- **WHEN** an agent asks and stops, and later ends a run that a schedule began with `FAILED` and needs nothing from the person
- **THEN** both have a card, and the question stays when the agent gets over that failure by itself

#### Scenario: Only the failed run is answered
- **WHEN** the person answers the card of that failed run in the Inbox
- **THEN** that card closes, and the question stays

#### Scenario: T3 asks the same with its form
- **WHEN** an agent writes a question, asks it with T3's form in the same run, and goes on once the person has answered the form
- **THEN** the form was the only card, and none comes for the text

#### Scenario: A form is answered in the Inbox
- **WHEN** a question in plain words waits behind a form of T3, and the person answers that form in the Inbox
- **THEN** no card comes up for the question, neither while T3 takes the answer nor after that

### Requirement: No Old Questions
A question in plain words SHALL make a card only when it was written less than three days before its machine was connected for the first time, or later. After an update that brings this rule, the first start with it counts instead of an earlier connection.

A question that only becomes visible because another agent started its run SHALL follow the same three-day limit from the first start after this update. A question from before that start SHALL arrive without an alert. Other questions SHALL keep their earlier limits.

#### Scenario: Setup on a computer with old threads
- **WHEN** a person connects T3 with threads whose last message is a question from two weeks ago
- **THEN** none of those is a card, and a question from yesterday is one

#### Scenario: Connected again
- **WHEN** T3 had signed Dusk out for a week, and the person connects the machine again
- **THEN** what its agents asked in that week is on the list

#### Scenario: A computer already connected before the update
- **WHEN** the update finds two questions the earlier rule skipped, one from yesterday and one from four days ago
- **THEN** the first arrives quietly, the second stays out, and a new question after the update alerts as usual

#### Scenario: The update leaves an older card alone
- **WHEN** a question has waited six days and a turn another agent started four days ago ended with another question
- **THEN** the first card stays open by itself on the first and second starts, without an alert

### Requirement: One Alert for a Machine That Is Back
All cards that a machine brings as it connects SHALL make one alert, which says how many there are. It SHALL go out once every thread of the machine is read and the words of T3's own forms are here, and at the latest half a minute after the first of these cards. None of them SHALL alert by itself later, also when Dusk starts again before all of them are here. The alert SHALL reach every browser that was signed up when one of these cards was asked. While it cannot go out, such as in the quiet hours or while no browser can be reached, it SHALL wait as one alert, also over a restart, and then count the cards that are still open. Two machines with one name SHALL make two. What an agent asks after the machine sent its list SHALL alert by itself.

#### Scenario: A week away
- **WHEN** a machine comes back whose agents asked sixty questions meanwhile
- **THEN** all sixty are on the list, and one alert says "60 cards need you" with the name of the machine

#### Scenario: Dusk starts again in between
- **WHEN** a machine brings four questions, and Dusk starts again when three of them are here
- **THEN** one alert goes out, and says "4 cards need you"

#### Scenario: Back in the quiet hours
- **WHEN** a machine brings three questions in the quiet hours, and the person answers one of them before those end
- **THEN** one alert goes out at the end of the quiet hours, and says "2 cards need you"

### Requirement: Agents That Follow the Kit
On a computer where the kit is installed whose agents write closing lines, a question in plain words SHALL NOT make a card. When the kit has been gone for ten minutes, only what is asked after it was last seen SHALL count. A question that is on the list when the kit appears SHALL stay there, also when its agent asks something else later.

#### Scenario: The kit is installed
- **WHEN** the kit's folder exists on the computer Dusk runs on
- **THEN** only closing lines, failed runs and T3's own requests make cards, as before

#### Scenario: The kit's folder is moved
- **WHEN** the folder is gone for a minute during an update, or for good
- **THEN** no question from before that becomes a card

### Requirement: The Same Number in Setup
For every connected machine, the server SHALL be able to say how many of its cards wait on the person. The number SHALL come from the cards themselves.

#### Scenario: Setup counts what waits
- **WHEN** the import step asks for a machine's threads
- **THEN** it gets the number of cards that the Inbox then shows for that machine

### Requirement: Independent questions survive both readers
The ordinary question and the additional question from a turn another agent began SHALL remain separate when the history reader checks old cards, when Dusk checks for duplicates or when a plan finds the question on a later card. The additional question SHALL NOT close or take over the ordinary one.

#### Scenario: A report follows an unanswered question
- **WHEN** a report asks a different question, the readers check the thread again and another report asks a third question
- **THEN** the original and third questions remain, including after a restart

### Requirement: A repeated plain question waits once
When another agent starts a turn that repeats a waiting plain question and no earlier answer is still on its way or under review, Dusk SHALL keep one card and send no further alert. The waiting card SHALL keep its answers, day and Later setting. An ordinary question waiting behind another card SHALL keep its place. A repeat SHALL leave every other waiting question unchanged. A question the person moved to another day or opened again SHALL keep its original message. Other report questions SHALL follow their newest message. An answer or manual close SHALL cover every repeat Dusk has seen at that time.

For two plain questions to count as a reminder, they SHALL have the same words in the same order, apart from capitals, punctuation and a reminder such as "Still open". The report SHALL say that the question still waits in its own line or the sentence or heading immediately above it. Only “reminder”, “unanswered”, or “still” followed by “open”, “waiting”, “unanswered”, “undecided”, “pending” or “outstanding” with at most two words between SHALL signal a reminder. “I still need your approval” and “Same question as before” SHALL NOT suffice. A label such as “Waiting on you:” SHALL drop out of the comparison but SHALL NOT by itself signal a repeat. All text below the question SHALL match or be absent, including lists and separate paragraphs. A cut-off question or a report that asks for anything else SHALL count as a different question.

Once a report reminds the person about an ordinary question, a different question SHALL NOT replace it. The person can still answer or close it. When a later ordinary turn asks the same question in the same words and the text below matches or is absent, the newer question SHALL take the earlier one’s place and stay just as long. Closing lines and DONE in the question's own run SHALL still settle it as before. When a plan finds that a reply left a question unanswered, Dusk SHALL ignore remembered reminders when restoring questions and accepting replies.

The separate rule for a list repeated before the agent reads the reply applies even when the points change order.

#### Scenario: A schedule asks about a lamp after a reminder
- **WHEN** a report reminds the person about the redirect and a scheduled turn then asks which lamp to order
- **THEN** both questions and any separate report question stay open, even if Dusk reads the reminder and the schedule together after time offline. An answer on the card of either leaves the others open.

#### Scenario: A report repeats a question in Later
- **WHEN** a report asks the waiting question again
- **THEN** its one card stays in Later without an alert

#### Scenario: A report asks again after Close
- **WHEN** the person closes the waiting card and Dusk later sees another request for the same thing
- **THEN** Dusk shows a new card and alerts once, even if the person moved the original to another day or reopened it before closing it

#### Scenario: A short question depends on its subject
- **WHEN** the agent says the invoice is ready and asks whether to send it, after asking the same words about an offer
- **THEN** Dusk keeps both questions because the preceding sentence changes what “it” means

#### Scenario: A report names another thing
- **WHEN** a report asks the question about chairs again and adds a choice of lamp
- **THEN** the report gets its own card because the earlier question did not cover the lamp

#### Scenario: A report repeats a question moved to another day
- **WHEN** the person has said “Wait until Monday.” and another agent starts a turn that repeats the question
- **THEN** Dusk keeps the day on the card without another alert

#### Scenario: The agent says the question is still open
- **WHEN** a report says “The prices are here. Still open: should I remove the redirect?” while “Should I remove the redirect?” waits
- **THEN** Dusk keeps one card and sends no new alert

#### Scenario: The same words without a reminder
- **WHEN** two turns about different changes both end with the single message “Should I merge it?”
- **THEN** Dusk adds a second card and alerts because the agent did not say the question still waits

#### Scenario: A reminder follows another report
- **WHEN** the person has a question about a page and a report asks about chairs, then a later report reminds them about the page
- **THEN** both original cards stay open without another alert, even after a restart

#### Scenario: The person opened a report question again
- **WHEN** the person opens a closed question again, then a report reminds them about it and another asks something else
- **THEN** the reopened card and the new question both stay on the list

#### Scenario: A reminder arrives while Dusk reads an answer
- **WHEN** a report asks again while the person's earlier words are on their way or a plan is reading them
- **THEN** the report gets its own card and stays open when the earlier answer closes the original
