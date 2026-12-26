# draft-confirm-followups Specification

## Purpose
Which draft a note to the agent is about, how often it is posted, and how a draft, its card and its question stay together.

## Requirements

### Requirement: A Note Names Its Draft
A confirm and a change request SHALL name the person, the channel and the draft's own words, whether they come from Comms or from the Inbox. When another draft in the thread for that person and channel has the same beginning, the quoted words SHALL differ from it. When the operator confirms a draft after being told of a newer one, the note SHALL say that it is not about the newest one. The answer to the request SHALL carry the exact words posted.

#### Scenario: Two drafts for one person
- **WHEN** a message holds a WhatsApp draft and an Email draft for one person and the operator confirms the Email one
- **THEN** the note says that a message was sent to that person and quotes the Email draft

#### Scenario: Confirmed from the Inbox
- **WHEN** the operator confirms the draft on an Inbox card
- **THEN** the agent gets the same words as from Comms

### Requirement: A Note Is Posted Once
The server SHALL record a note before it sends it, and SHALL give the message an ID in T3 made from that record, so that every try over the connection is the same message and T3 takes only one of them. Before a later try posts, the server SHALL look in T3 for the earlier one, by its ID or by its exact words since that try, and SHALL finish without posting when it is there. While T3 does not answer or cannot be read, the server SHALL NOT send a note another way than its earlier try, and SHALL say so. After a try over the connection, a second press SHALL need no other answer from the operator. After a try through the `t3` command that got no answer and that T3 does not have, the server SHALL ask the operator to look in the thread before it posts again, whichever page the second press comes from. A confirm from Comms and one from the Inbox SHALL share the record. After T3 has taken a note, the answer SHALL NOT say that the draft changed.

#### Scenario: The first try landed after all
- **WHEN** a change request ended in a timeout, T3 has the message, and the operator presses Retry
- **THEN** the answer is a success and nothing is posted

#### Scenario: Retry while T3 hangs
- **WHEN** a confirm got no answer because T3 hangs, the operator presses Retry, and T3 goes on
- **THEN** T3 has one message

#### Scenario: A plain second press
- **WHEN** a confirm over the connection got no answer, T3 does not have it, and the operator loads the page again and confirms
- **THEN** the note goes out without a question, as the same message

#### Scenario: From another page after the t3 command
- **WHEN** a change request through the `t3` command got no answer, T3 does not have it, and another page asks for the same change
- **THEN** nothing is posted until the operator looked in the thread and sends it again

#### Scenario: Dusk ends in the middle
- **WHEN** Dusk is ended after T3 took a confirm and before the answer, is started again, and the operator confirms again
- **THEN** the answer is a success and T3 has one message

#### Scenario: T3 hangs before anything goes out
- **WHEN** T3 does not answer and the operator confirms a draft
- **THEN** the answer says that T3 does not answer and that nothing was sent, and a press after T3 goes on sends it

#### Scenario: A settled thread
- **WHEN** the operator settled the thread in T3 and confirms its draft
- **THEN** the note arrives in that thread

#### Scenario: A sync archives the draft while the note goes out
- **WHEN** a sync archives the draft while T3 takes the confirm
- **THEN** the answer is a success and the draft is marked sent

#### Scenario: Confirmed in Comms, then on its card
- **WHEN** a draft was confirmed in Comms and its card is confirmed later
- **THEN** the card closes and nothing is posted

### Requirement: The Same Change Twice Is A Question
When the operator asks for a change that T3 already has for the same draft, the server SHALL ask with reason `user` and the earlier request, and SHALL post it again only when the operator says so. A different change SHALL go out without this question.

#### Scenario: From two pages
- **WHEN** the same change is asked for from two pages
- **THEN** the second page shows the earlier request and nothing is posted

### Requirement: A Question Can Be Answered
A draft the operator was asked about, whose note was not sent or got no answer, or whose answered card they opened again, SHALL stay as it is for 30 minutes, also when the agent finished or wrote a newer draft. Its Inbox card SHALL stay as well, unless the newer draft came with the same ask and took the card over. A note that goes through SHALL end this. The draft SHALL still close when its own message changes. A draft that was archived SHALL be confirmed or sent back through the same check as a pending one. Only a draft already confirmed SHALL be refused for its state.

#### Scenario: The agent finished just before the confirm
- **WHEN** the operator is asked because the agent wrote DONE, and a sync then runs
- **THEN** the draft and its card are still there, and I sent this one confirms the draft

#### Scenario: Archived before the answer
- **WHEN** an archived draft is confirmed and something came after it
- **THEN** the server asks, and the answer sends

### Requirement: A Draft And Its Card Move Together
When the operator archives a draft in Comms, the Inbox card that shows it SHALL close, unless another draft on it still waits or the card asks for something else as well. When the operator confirms it there, or the agent is done with a change they asked for, the card SHALL close unless another draft on it still waits or it asks for more than the drafts of its message. When the operator marks that card done or hides it, alone or in a batch, its drafts SHALL be archived. When the card is opened again or the action is undone, they SHALL come back. A confirmed draft SHALL stay confirmed. A newer draft SHALL show on an open card, also when it has the same ask and the agent wrote it before the operator answered the older one. When it was already confirmed or archived in Comms, it SHALL NOT open a card that was closed after it was written.

#### Scenario: Archived in Comms
- **WHEN** the operator archives a draft in Comms
- **THEN** its Inbox card is closed

#### Scenario: A card that asks for more
- **WHEN** the operator archives, confirms or sends back a draft in Comms and its card also asks to pick a menu
- **THEN** the card stays open

#### Scenario: A card with two drafts
- **WHEN** a message has two drafts and the operator confirms one of them in Comms
- **THEN** the card stays open for the other one, and closes once that is confirmed too

#### Scenario: Done and Undo
- **WHEN** the operator marks a draft's card done and presses Undo
- **THEN** the draft is archived and then waits again

#### Scenario: A newer draft the server had not read yet
- **WHEN** the agent writes a newer draft with the same ask, and the operator confirms or archives the older one before the next sync
- **THEN** the newer draft waits in Comms and on an open card

#### Scenario: Dealt with while the card was snoozed
- **WHEN** the card of an older version is snoozed, the operator confirms the newer one in Comms and then marks the card done
- **THEN** the card stays closed

### Requirement: Done Counts For The Draft It Answers
A DONE from the agent that answers a note about a draft SHALL leave open every draft of the thread that the operator has not answered, and its card. A note answers a draft, and so does a reply in other words that closed its Inbox card, for the drafts the card showed then and until the operator opens the card again. A reply that leaves the card open does not. The DONE SHALL close the answered drafts. A sync SHALL NOT file an older version that such a draft replaced, either with the same ask or because its message says to discard the earlier draft. An older version kept for a question SHALL close when its time is over. A DONE that answers a reply to one of several asks SHALL close the drafts that were answered on their cards, and nothing else. A DONE that answers any other message SHALL close the drafts that came without a question, and a draft with an open question SHALL wait as long as that question.

#### Scenario: One of two confirmed
- **WHEN** the operator confirms one of two drafts and the agent answers DONE
- **THEN** the other draft and its card still wait

#### Scenario: A sync was reading at the time
- **WHEN** a sync began before that confirm and reads the DONE
- **THEN** the other draft and its card still wait

#### Scenario: A long way to the DONE
- **WHEN** the operator confirms one of two drafts and the agent writes 70 messages before its DONE
- **THEN** the other draft and its card still wait

#### Scenario: Sent back, then confirmed
- **WHEN** the operator sends a draft back, confirms its new version, and the agent answers DONE
- **THEN** neither version waits in Comms or in the Inbox

#### Scenario: Answered in other words, then confirmed
- **WHEN** the operator answers the card of a draft with "Make it shorter", confirms the new version, which has another ask, and the agent answers DONE
- **THEN** neither version waits in Comms or in the Inbox

#### Scenario: The card shows another draft by then
- **WHEN** the operator answers the card of a draft in other words, the agent writes one for someone else with the same ask, the operator confirms that one, and the agent answers DONE
- **THEN** neither draft waits in Comms or in the Inbox

#### Scenario: Two of three answered in other words
- **WHEN** three drafts wait, the operator answers the cards of two in other words, and the agent answers DONE
- **THEN** these two close, and the third and its card still wait

#### Scenario: A question back
- **WHEN** the operator asks something back on the card of a draft, confirms another draft, and the agent answers DONE
- **THEN** the first draft and its card still wait

#### Scenario: Opened again after the answer
- **WHEN** the operator answers the card of a draft in other words, confirms another draft, the agent answers DONE, and the operator opens the card again, also while a sync is reading
- **THEN** the first draft and its card wait again

#### Scenario: An older draft with another ask
- **WHEN** two drafts with different asks wait for one person and channel, the operator confirms the newer one, and the agent answers DONE
- **THEN** the older one still waits, also when a sync can no longer read its message

#### Scenario: Written twice before a sync
- **WHEN** a sync reads a draft together with its newer version, the operator confirms the newer one, and the agent answers DONE
- **THEN** no version waits in Comms

#### Scenario: The older version was under question
- **WHEN** the operator was asked about the older of two versions, confirms the newer one, and the agent answers DONE
- **THEN** the older one closes when its 30 minutes are over

### Requirement: A Draft Ends Where The Agent Closes Its Message
The text of a draft SHALL end before the lines that close the agent's message: the state word NEEDS YOU, DONE, RUNNING or FAILED on its own line, the `Needs operator:` line, and what follows. The agent's message SHALL be shown whole. A state word among the draft's own words SHALL stay when more of the draft follows it. A draft stored with the closing lines SHALL lose them when the server starts, and SHALL keep its ID and its state.

#### Scenario: Still running
- **WHEN** a message holds a draft and then says RUNNING and `Needs operator: none`
- **THEN** the draft in Comms and on its card is the text for the person alone, and the message still shows those lines

#### Scenario: A list in the draft
- **WHEN** a draft lists tests under the headings PASSED and FAILED and the message closes with DONE
- **THEN** the draft holds the whole list

#### Scenario: After the update
- **WHEN** an archived draft was stored with the closing lines and the server starts
- **THEN** the draft stays archived and has lost them

### Requirement: Only Finished Drafts
The server SHALL take drafts from finished messages only. A message the operator wrote before the agent finished writing a draft SHALL NOT count as an answer to that draft.

#### Scenario: Written while the agent writes
- **WHEN** a sync runs while the agent writes a draft and the operator sends a message before it is finished
- **THEN** no half draft is filed, and the whole draft waits in Comms once it is finished

### Requirement: Drafts Without A Source Are Checked
For a stored draft without a source message, the server SHALL use the newest message of the thread that holds the draft word for word as its source. When there is none, the draft SHALL send as before.

#### Scenario: Old draft with a later DONE
- **WHEN** a draft without a source message is confirmed after the agent wrote DONE
- **THEN** the server asks about the DONE

### Requirement: The Check Can Be Asked Alone
`GET /api/comms/:id/later-activity` SHALL answer with a state and the later activity, and SHALL send nothing: `clear` when a confirm would send, `later` with the same activity a confirm would ask about, `gone` when T3 no longer holds the draft as written, `sent` when the agent was already told, and `unknown` when T3 cannot be read or nobody knows yet whether an earlier confirm arrived. An unknown ID SHALL answer 404, and a draft of an excluded thread 403. A look alone SHALL NOT keep a draft that the agent has finished. When the screen says that the question now stands in front of the operator, the draft SHALL stay as it does after a confirm asked.

#### Scenario: Before Copy
- **WHEN** the screen asks for a draft after which the agent wrote DONE
- **THEN** the state is `later` with reason `done`, and T3 has no new message

#### Scenario: Only open on a screen
- **WHEN** a draft is open on a screen, which looks again with every sync, and the agent writes DONE
- **THEN** the draft closes with the next sync

#### Scenario: The question before Copy
- **WHEN** the operator presses Copy, is asked about that DONE, and a sync then runs
- **THEN** the draft is still there and the question can be answered

### Requirement: Long IDs Fit
Every request field that carries a T3 ID SHALL accept IDs of up to 4096 characters.

#### Scenario: A long source ID
- **WHEN** a confirm names a source message of 574 characters
- **THEN** the request is read and checked
