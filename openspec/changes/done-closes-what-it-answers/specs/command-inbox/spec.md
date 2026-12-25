## MODIFIED Requirements

### Requirement: Signal-Filtered Triage Queue
The collector SHALL suppress clause-bounded no-op closing lines (`None`, `None right now`, `No action needed`) while retaining real asks starting with those words and explicit conditional operator asks, SHALL resolve an ask across the fetched thread window only when it was answered or the agent's own later word settled it, never because the agent finished something else, and SHALL classify outbound messaging asks or extracted draft blocks as `outbound_draft` so they never bypass human confirmation.

#### Scenario: Long-running HQ thread completes a prior cycle with DONE
- **WHEN** asks wait in a thread, the operator types "What's left?" in T3, the agent answers DONE, and a later turn opens a new ask
- **THEN** the cards from before that DONE auto-resolve as `answered_in_t3`
- **AND** the ask from after it remains visible until resolved

#### Scenario: Single-card reply dispatched from Command Inbox preserves sibling asks
- **WHEN** a thread has two open cards, such as a question and a draft that waits, and the operator replies to one of them from Command Inbox
- **THEN** only the replied card marks done and the sibling ask remains open across subsequent syncs, while direct T3 replies with the same text outside the dispatch window remain recognized

## ADDED Requirements

### Requirement: A DONE Closes Only What It Answers
A DONE from the agent SHALL leave open every question that nobody answered, however many answers and DONEs came before it, also after a restart of the server. A DONE SHALL still close all questions of its thread when all it answers is a question the operator typed in T3 about how things stand. It SHALL close a question of its own run after which nobody wrote. It SHALL close a question whose default was due, and a failure that asked for nothing, when no message of the operator led to it. While T3 does not show what led to it, that closes nothing. It SHALL close the question under which the operator typed words in T3 that name none of several open questions, when it is the DONE to these words or a later one. What a DONE answers SHALL be read from the run T3 names on it, and from the order of the messages where T3 names none. A question a DONE left open SHALL close only by an answer on its card, by words that name it or by the very words it asks for, unless the DONE answered a question back. What was written before the first start with this rule SHALL be read as before, so that no card comes back with an update. The draft of an open question SHALL wait as long as the question. A card that asks for more than the drafts of its message SHALL stay open when these are confirmed or sent back in Comms, and when the agent is done with that.

#### Scenario: Two of three answered
- **WHEN** an agent asks three things in one message, the operator answers two of them on the card, one after the other, and the agent says DONE to each
- **THEN** the card is still open with the third

#### Scenario: A restart between the two
- **WHEN** the server restarts between these two DONEs
- **THEN** the card is still open with the third

#### Scenario: One DONE for two answers
- **WHEN** the operator answers two of these three things and the agent says DONE once for both
- **THEN** the card is still open with the third, also after a later DONE for something else

#### Scenario: An answer typed in T3
- **WHEN** a draft waits in a thread, the agent then asks something, the operator types an answer in T3 that names neither, and the agent says DONE
- **THEN** the question closes and the draft still waits

#### Scenario: Words that wait behind an answer
- **WHEN** a draft waits and the agent asks something after it, the operator answers the draft on its card and at once types in T3 "Make it short, please"
- **THEN** the agent's DONE to the draft leaves the question open, and its DONE to these words closes it

#### Scenario: A question back
- **WHEN** the operator asks something back about one of three things that a card asks, on the card or in T3, and the agent answers DONE
- **THEN** the card is still open with all three

#### Scenario: A note about a draft
- **WHEN** a draft and a question wait in one thread, the operator confirms the draft, and the agent says DONE
- **THEN** the draft is closed and the question's card is still open

#### Scenario: A card with a draft and a second question
- **WHEN** a card asks to send a draft and to pick a menu, the operator confirms the draft in Comms, and the agent says DONE
- **THEN** the card is still open and takes an answer about the menu

#### Scenario: The second question first
- **WHEN** the operator picks the menu on such a card and then confirms the draft in Comms
- **THEN** the card closes

#### Scenario: Another agent's message
- **WHEN** a question without a due default waits, another agent writes in the thread, and the agent says DONE
- **THEN** the card is still open

#### Scenario: The default was due
- **WHEN** a question's default was due, the agent goes on by itself and says DONE
- **THEN** its card closes

#### Scenario: Who wrote what cannot be read
- **WHEN** a question's default was due, the operator asks something back in T3, and the agent says DONE while T3's data on its runs cannot be read
- **THEN** the card is still open, also once that can be read again

#### Scenario: A new task after the DONE
- **WHEN** a DONE left a question open and the operator types a new task in T3 that does not name it
- **THEN** the card is still open

#### Scenario: An answer to the older question
- **WHEN** a question about a menu took the place of one about a label, the operator opened the older one again, and types in T3 "Red for the label, and look at the logs"
- **THEN** both cards are still open

#### Scenario: A yes after long work
- **WHEN** the agent asks one question, writes 70 more messages, the operator types "Yes, please" while the server is off, and the agent says DONE
- **THEN** the card closes

#### Scenario: The update
- **WHEN** the server first starts with this rule on an inbox with closed cards and threads whose questions a DONE closed
- **THEN** no card comes back

#### Scenario: Away for a while
- **WHEN** the agent asks something while the server is off, and more than 60 messages and a DONE for something else follow
- **THEN** the question has a card after the next start, also when the first read of the older messages failed

### Requirement: A Card Opened Again By Hand Stays Open
A card that the operator opened again, alone, in a batch or with Undo, SHALL stay open until it is answered or something newer settles it: a DONE, the same question asked again, or a settled thread. What was written before it was opened again SHALL NOT close it, and neither SHALL a rule, a merged pull request, a duplicate, a newer question about something else, or a sync that was reading at that time, also when the agent asked the same again since. It SHALL take an answer like any other card, also in a thread that was settled before. An answer typed in T3 after that SHALL close it. A health alert, a tracker card, an item of a linked service and a request of T3 SHALL follow their source as before.

#### Scenario: Opened again after a DONE
- **WHEN** a DONE closed a card, the operator opens it again, and syncs follow
- **THEN** the card is open, and an answer on it goes out

#### Scenario: Undo
- **WHEN** the operator marks a card done, the agent says DONE to something else, and the operator presses Undo
- **THEN** the card is open after the next syncs

#### Scenario: A rule that hides it
- **WHEN** a rule hides a card and the operator opens it again
- **THEN** the card is open after the next syncs

#### Scenario: Answered in T3 later
- **WHEN** the operator opens a card again and then types yes in T3
- **THEN** the card closes

#### Scenario: Its thread was settled
- **WHEN** the operator opens a card of a settled thread again
- **THEN** the card stays open and takes an answer, and it closes when the thread is settled once more
