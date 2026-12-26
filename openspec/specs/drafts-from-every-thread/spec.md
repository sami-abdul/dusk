# drafts-from-every-thread Specification

## Purpose
Drafts from the threads of every machine, in Comms and in the Inbox, read one way and answered in their own thread.

## Requirements

### Requirement: Drafts of every machine show in Comms
Dusk SHALL file every draft that an agent addressed to a person in a finished message as a draft of that person in Comms, whichever machine the thread runs on, and also on a computer without a history reader. It SHALL make an Inbox card for it when, and only when, the message ends by asking the person for something.

#### Scenario: A draft in a thread of a linked machine
- **WHEN** an agent on a linked machine writes a message with a draft for Dana Reyes on WhatsApp and asks nothing
- **THEN** Comms shows the draft under Dana Reyes on WhatsApp, and the Inbox has no card for it

#### Scenario: A draft that asks to be sent
- **WHEN** the message with the draft ends with NEEDS YOU and a question
- **THEN** the Inbox has one card for it, and Comms shows the draft as part of "Needs you"

#### Scenario: A computer without a history reader
- **WHEN** this computer has no history reader and is paired with its own T3
- **THEN** a draft in one of its own threads shows the same way

#### Scenario: A thread that an agent opened
- **WHEN** an agent or a scheduled task opens a thread and writes a draft there, also while T3 waits in it for a person's approval
- **THEN** Comms does not show the draft, whichever way Dusk read the thread
- **AND** once the person writes there, Comms shows the drafts from their first word on, and none from before

#### Scenario: Half a message
- **WHEN** the agent is still writing the message
- **THEN** nothing is filed until the message is finished

### Requirement: A draft waits as long as its thread does
Both ways of reading SHALL decide alike which drafts still wait. A draft that the person's own message in the thread already followed SHALL NOT be filed anew, also when that message has no words, such as a picture alone. A draft SHALL leave the list once the agent says DONE after it, unless a question in its message is still open, and once a newer one from a later message for the same person and channel takes its place: one that asks for the same, one that the agent says to use instead, the first one after the person's own message, or the answer to a change the person asked for. Its card SHALL close with the last draft of its message when the newer ones ask nothing, unless the card asks for something else, alone or as well. Other drafts for the same person SHALL stay side by side. All of this SHALL hold also for a draft from before the part of the thread that was read. A draft that waits SHALL stay while its message, or a part of it, was not read, whatever the reason. A message of a run that was rolled back SHALL NOT count, and a draft that was filed from it before SHALL NOT be confirmed any more. That one SHALL stay until the agent writes the next draft for the same person or is done, or the person puts it away.

#### Scenario: The agent finishes
- **WHEN** the agent writes DONE after the draft
- **THEN** the draft leaves Comms on a linked machine as it does on this computer

#### Scenario: The agent finishes something else
- **WHEN** the agent asks whether to send a draft, and then says DONE about other work, which leaves the question open
- **THEN** the draft stays in Comms and its card in the Inbox

#### Scenario: The answer to a requested change
- **WHEN** a person asks for a change of a draft and the agent writes a newer one for the same person and channel
- **THEN** Comms shows the newer one alone, and the question about the older one is gone from the Inbox

#### Scenario: A request that T3 never got
- **WHEN** a request for a change did not reach T3, and hundreds of messages later the agent writes a newer draft for the same person
- **THEN** Comms shows both

#### Scenario: A question about something else
- **WHEN** the message with the older draft asks which photo to use, and the newer draft comes without a question
- **THEN** Comms shows the newer one alone, and the question about the photo stays in the Inbox

#### Scenario: A question in plain words
- **WHEN** an agent asks "Shall I send this one?" without closing lines, and writes a draft below it
- **THEN** the draft is on the card of that question, and the two end together as with closing lines
- **AND** what the draft asks the one it is for makes no card

#### Scenario: A question about two drafts
- **WHEN** a message with drafts for two people asks whether both can go out, and newer messages without a question take the place of one after the other
- **THEN** the question stays in the Inbox until the second one is replaced, and is gone then

#### Scenario: Two drafts for one person
- **WHEN** the agent writes a draft about a photo and another about a price for the same person, and nobody asked for a change
- **THEN** Comms shows both

#### Scenario: A long thread
- **WHEN** a draft about a photo waits, the agent writes hundreds of messages, and then a draft about a price for the same person
- **THEN** Comms shows both

#### Scenario: The agent writes on in the same message
- **WHEN** a draft waits, the agent writes on in its message, and a later message has a draft about something else for the same person
- **THEN** Comms shows both

#### Scenario: A thread from before T3 kept steps
- **WHEN** a draft waits in a message that T3 has no step for, and the agent writes another one about something else for the same person in a message that has one
- **THEN** Comms shows both

#### Scenario: A person goes back over a draft
- **WHEN** a person goes back in T3 to before a draft that waits, and the agent writes another one for the same person
- **THEN** the first one cannot be marked as sent meanwhile, and the second one takes its place

#### Scenario: A message that cannot be read
- **WHEN** a draft waits, a later message of its thread cannot be read, and the agent says DONE after that
- **THEN** the draft stays in Comms, on a linked machine as on this computer, until every message can be read

#### Scenario: An old thread
- **WHEN** a linked machine is paired and one of its threads was last used a month ago
- **THEN** a draft in that thread is not filed

### Requirement: Each draft of a message shows by itself
A message can hold several drafts, also for the same person on the same channel. Dusk SHALL file each of them, and SHALL show each on the card of their message with its own way to copy, change and confirm it. That card SHALL stay until none of them waits, and a reply on it in other words SHALL count for all of them.

#### Scenario: Two ways to say it
- **WHEN** an agent writes two drafts for Dana Reyes in one message and asks which one to send
- **THEN** Comms shows both under Dana Reyes, and the one card in the Inbox shows both in the order they were written

#### Scenario: One of two is sent
- **WHEN** the person confirms one of them
- **THEN** the other stays in Comms, and the card stays with it

#### Scenario: A reply to the card is on its way
- **WHEN** the person replied on the card and the agent does not have it yet
- **THEN** no draft can be confirmed on that card until the agent has it, because that can close the card, and a closed card takes no reply

### Requirement: A draft has its own words and all of them
Dusk SHALL read the drafts of a message from all of its words, also when it shows only the start and the end of that message. It SHALL never show words from somewhere else as part of a draft: a draft ends where the next one begins, and a name with no words below it is no draft. A draft of which a part is missing SHALL end there and say so. It SHALL lead to its thread in T3, and Dusk SHALL let the person put it away but not copy it, change it or confirm it, until all of it is read. When drafts of a very long message could not be read, Health and the Inbox SHALL say so, and Dusk SHALL try again.

#### Scenario: Many drafts in one long message
- **WHEN** an agent writes drafts for twenty people in one message of 60,000 characters
- **THEN** Comms shows all twenty, each whole and with its own words only, whichever way Dusk read the message

#### Scenario: Drafts in a list
- **WHEN** an agent writes a numbered list of drafts for three people, and leaves out the words below the first name
- **THEN** Comms shows the other two, each with its own words, and nothing for the first

#### Scenario: Only a part of a long message can be read
- **WHEN** the history reader brings the start and the end of such a message and cannot read the rest
- **THEN** a draft that goes on into the missing part shows as cut off, without a way to copy or confirm it, and Health says that drafts may be missing

#### Scenario: Dusk starts again meanwhile
- **WHEN** a draft from the middle of a very long message waits, Dusk starts again, and the history reader cannot read the rest of that message
- **THEN** the draft stays, also beside another one for the same person in the part that can be read

#### Scenario: The rest comes later
- **WHEN** the whole message can be read again
- **THEN** the same draft shows with all of its words on the same card, and the drafts from the middle show too

### Requirement: Long threads are read in bounded time
Dusk SHALL read a message or a thread of any length without holding up everything else it does. Over a machine's connection it SHALL read the drafts of a thread from the newest 400,000 characters of it, and a draft from before them SHALL wait until the agent is done. One look at a thread SHALL file at most its newest 500 drafts, and SHALL drop none that waits already.

#### Scenario: A thread with very long messages
- **WHEN** a draft waits in a thread of a linked machine, and the agent writes 400,000 more characters
- **THEN** the draft stays in Comms until the agent says DONE

#### Scenario: Hundreds of drafts in one thread
- **WHEN** a thread has 600 drafts for 600 people before Dusk first reads it
- **THEN** Comms shows the newest 500 of them

#### Scenario: Hundreds of drafts, one after the other
- **WHEN** an agent writes 600 drafts for 600 people while Dusk reads along, and then one more for the first of them about something else
- **THEN** Comms shows all 601 until the agent says DONE

### Requirement: One draft counts once
Dusk SHALL keep one row for one draft, also when the history reader and the link both bring it, one after the other or in turns, and also when one of them shows parts of it masked. Words without a mask SHALL NOT be replaced by masked ones.

#### Scenario: The reader stops and comes back
- **WHEN** the reader filed a draft with a masked link, then stops, and the link reads the same thread
- **THEN** Comms shows one draft, with its real link, and still one after the reader reads again

#### Scenario: An answer while the reader masks a link
- **WHEN** a draft was read with its real link, the reader then reads it with the link masked, and a person answers what else the message asks
- **THEN** the answer goes to the thread

#### Scenario: A draft with its card
- **WHEN** a linked card shows a draft
- **THEN** the draft is not counted again under "Drafts" in Comms

### Requirement: An answer to a draft reaches its own thread
Confirming a draft or asking for a change SHALL write one note into the thread of the draft on the machine where it runs, under an ID of its own, and never through this computer's `t3` command for another machine. Before that, Dusk SHALL make the same checks as for a draft on this computer. A second press SHALL NOT write a second note.

#### Scenario: Confirming a draft of a linked machine
- **WHEN** a person marks a draft of a linked machine as sent
- **THEN** the note is in that machine's thread once, and in no other thread

#### Scenario: Something came after the draft
- **WHEN** the person wrote in the thread after the draft
- **THEN** Dusk asks before it confirms, and says what came later

#### Scenario: The agent went on working for long
- **WHEN** T3 no longer sends the message with the draft, because the agent used many tools since
- **THEN** the draft still stands and can be confirmed

#### Scenario: The draft is not there any more
- **WHEN** the message with the draft was rolled back, or no longer holds the draft
- **THEN** Dusk refuses and writes nothing

#### Scenario: T3 waits for something else
- **WHEN** the thread waits on a question or an approval of T3's own
- **THEN** Dusk refuses, says so and writes nothing

#### Scenario: The machine is away
- **WHEN** the machine cannot be reached
- **THEN** nothing is sent, the draft stays, and Dusk says that the machine cannot be reached

### Requirement: Drafts follow their machine
When a person takes a machine out of Connections or turns it off there, its waiting drafts SHALL leave Comms. They SHALL come back as they were once the machine is turned on or paired again, also when their thread is old by then. Drafts the person confirmed or put away SHALL NOT come back, and Dusk SHALL forget the others once their machine was away for 90 days. A machine that is only offline SHALL keep its drafts, and this computer's SHALL stay while its history reader reads them.

#### Scenario: A machine is turned off and on
- **WHEN** a person turns a machine off in Connections and later on again
- **THEN** its waiting drafts are gone in between and are back afterwards, each once and in the group it stood in

#### Scenario: A machine is turned off while a note goes out
- **WHEN** a person marks a draft as sent, turns its machine off meanwhile, and Dusk still hears that T3 has the note
- **THEN** the draft counts as sent, also once the machine is turned on again

#### Scenario: A machine was off for a month
- **WHEN** a person turns a machine on again after a month, and nobody used its threads since
- **THEN** its waiting drafts are back, although Dusk files no new draft from a thread so old

#### Scenario: A machine sleeps
- **WHEN** a linked machine goes offline
- **THEN** its drafts stay in Comms

### Requirement: A note leaves the question open
A note about a draft SHALL leave the question of its thread open until the agent answers. A confirmed draft SHALL close its own card.

#### Scenario: Asking for a change on a linked machine
- **WHEN** a person asks for a change to a draft whose card is open
- **THEN** the card stays until the agent answers, and the agent's newer draft takes its place

#### Scenario: Another draft in the thread
- **WHEN** a thread has drafts for two people, a person confirms one of them, and the agent says that it is done
- **THEN** the other draft stays in Comms, and its card stays in the Inbox
