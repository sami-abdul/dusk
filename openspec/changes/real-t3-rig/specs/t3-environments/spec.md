## ADDED Requirements

### Requirement: A Snooze in T3 Counts Whoever Filed the Card
A card of a thread that is snoozed in T3, or of a T3 that is turned off in Connections, SHALL be neither in the inbox nor in a count, SHALL NOT make its thread count as waiting on the person, and SHALL raise no alert. This SHALL hold for the cards the history reader of this computer files as it does for those that come over a paired link, after a restart and while T3 does not answer too. While the link to a T3 is away, a snooze it last heard of SHALL NOT hold back an ask from after that, because the person may have ended the snooze since.

#### Scenario: Thread of this computer snoozed in T3
- **WHEN** a thread of this computer waits on the person, is snoozed in T3, and the history reader files its card
- **THEN** the card is not in the inbox, its context counts no card for it, and no alert goes out

#### Scenario: The snooze ends
- **WHEN** the snooze ends and the thread still waits
- **THEN** its card is in the inbox, and it alerts if it never did

#### Scenario: T3 stopped while the thread is snoozed
- **WHEN** the server starts while T3 on this computer is stopped
- **THEN** the card of the snoozed thread stays out of the inbox

#### Scenario: Ask from after the link was lost
- **WHEN** T3 on this computer no longer takes the link's session, a person ends the snooze there, and the history reader finds a new ask of that thread
- **THEN** the new ask is in the inbox and alerts, also after a restart, while what the thread asked before stays out

#### Scenario: This computer's T3 turned off
- **WHEN** a person turns this computer's T3 off in Connections while the history reader still reads it
- **THEN** its cards leave the inbox, and a new ask of its threads raises no alert until it is turned on again

### Requirement: A Card Stays While Its Agent Works On
The card of an ask of a paired T3 SHALL stay, and take an answer, until somebody answers the ask, the agent ends a later message with a closing block, or the thread leaves T3's list. Whatever else the agent says and does SHALL close nothing, also when a read of the thread no longer holds the ask: T3 leaves messages out of a read and does not say so. When a person goes back in T3 to before the turn of an ask, its card SHALL close and take no answer.

#### Scenario: Long work after an ask
- **WHEN** an agent asks for something, says one more thing, uses 80 tools and ends its turn
- **THEN** the card is still there, also after a restart of the server, and an answer reaches the thread once, with the ask quoted in it

#### Scenario: An answer in the middle of that work
- **WHEN** a person answers such an ask while the agent still works on
- **THEN** the answer goes out with the ask quoted in it, and the agent has it after its turn

#### Scenario: Another turn after that
- **WHEN** another agent then writes to the thread, and its own agent answers that
- **THEN** the card is still there

#### Scenario: A person goes back
- **WHEN** a person goes back in T3 to before the turn of an ask, also when other turns followed that one
- **THEN** its card closes, and an answer from a page that still shows it is refused
