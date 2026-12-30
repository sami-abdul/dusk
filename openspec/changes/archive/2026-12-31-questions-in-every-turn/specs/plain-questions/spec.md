## MODIFIED Requirements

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
- **THEN** the question has a card and a later report leaves it open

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

### Requirement: A Question Stays Until It Is Dealt With
Dusk SHALL look separately at runs another agent began and at all other runs. The first group SHALL add at most one card beside the ordinary cards. A question in one group SHALL NOT replace a plain question in the other. Within each group, only the newest offer SHALL stand while no question waits. Dusk SHALL keep each stored question in its original group and count a new plain question whose turn has no visible start as a separate report while an ordinary question waits unanswered, including when checking a reply. When T3 names the starting message, a later report or helper notice SHALL NOT count as the start. Dusk SHALL treat the turn as the person's own if they wrote during it or if the missing starting message has a plain UUID or an ID that Dusk sent.

In each group the newest question that an agent asked since the person last wrote in its thread SHALL stay on the list, whatever the agent does after it. A message of the person SHALL close it, and a newer question in that group SHALL take its place. Closing lines that ask for something under any word but `DONE` SHALL replace both. An offer SHALL NOT take the place of a question. A question that the person asks back in the Inbox SHALL NOT close it, neither SHALL what the agent replies to that, nor an answer in the Inbox to another card of the thread.

Neither `RUNNING` nor a `FAILED` that needs nothing from the person SHALL close it. A `DONE` SHALL close it only when the agent wrote both in one run with no message in between, as with a question that has closing lines, whether that `DONE` asks for something itself or not. A `DONE` from before the machine was connected for the first time, or from before the first start with this rule, SHALL close what was asked before it.

When closing lines under `RUNNING` or `DONE` take its place and ask the same, its card SHALL go on with them, with its snooze and without another alert.

What an agent, the system or a schedule puts into the thread SHALL NOT count as a message of the person, also when T3 names the person who made the schedule as its author.

#### Scenario: The agent wakes up by itself
- **WHEN** an agent asks and stops, and later a test in the background ends, a helper sends its result, a schedule starts or another agent writes, and the agent answers without asking anything
- **THEN** the card stays as it is the whole time, and no second alert is sent

#### Scenario: One more line in the same run
- **WHEN** an agent asks "Monday or Tuesday? Tell me which day you want.", goes on working and ends the run with "I noted the open point."
- **THEN** the question has a card

#### Scenario: A newer question
- **WHEN** the agent goes on by itself and asks something else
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
