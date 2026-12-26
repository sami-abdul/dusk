# draft-later-activity-question Specification

## Purpose
When Dusk sends a draft that a person confirmed, when it refuses, and when it asks first because something came after the draft.

## Requirements

### Requirement: A Draft Is Refused Only On Facts
Right before a draft is confirmed or sent back for a change, the server SHALL read its source message and thread from T3 by ID, and SHALL refuse with 409 only when the draft is no longer pending, the source message is missing, deleted, cancelled or rolled back, the thread is archived or deleted, or the source no longer holds this text. When T3 cannot be read the server SHALL answer 503. Nothing SHALL be sent in either case.

#### Scenario: Source rolled back
- **WHEN** the run that posted the draft is rolled back
- **THEN** the confirm is refused and nothing is sent

#### Scenario: T3 unreadable
- **WHEN** the read of T3 fails
- **THEN** the answer is 503 and nothing is sent

### Requirement: The Server Asks When Something Came After The Draft
When a live message the server did not send, a live later draft for the same person and channel, or a live later DONE from the agent follows the draft, the server SHALL answer 409 with code `later_activity`, the reason, the newest such message's ID, a short excerpt and its time, and SHALL send nothing. A message the server cannot prove it sent SHALL count as the operator's.

#### Scenario: Scoped question then DONE
- **WHEN** the operator asked "Any updates?" after the draft and the agent then posted DONE
- **THEN** the confirm asks about the DONE and nothing is sent

#### Scenario: A separate draft mentions updated hours
- **WHEN** a later Email draft for the same person mentions "updated venue hours"
- **THEN** the confirm asks once, and I sent this one confirms it

#### Scenario: Contact name outside ASCII
- **WHEN** a newer Email draft names the person with letters outside ASCII in another case
- **THEN** the confirm asks about it

#### Scenario: More later drafts than one read holds
- **WHEN** more than 100 later drafts follow and none is for this person and channel
- **THEN** the confirm asks and nothing is sent

#### Scenario: Rolled-back later message
- **WHEN** the only later message belongs to a rolled-back run, linked only through its turn item
- **THEN** the draft sends

### Requirement: The Server Sends When Nothing Came After
When the source holds the draft and nothing live came after it, the server SHALL send.

#### Scenario: Other channel confirmed first
- **WHEN** the WhatsApp draft for a person was confirmed from the Inbox and the Email draft is confirmed next
- **THEN** the Email draft sends

#### Scenario: Default taken on another card
- **WHEN** a default was taken on another card in the same thread after the draft
- **THEN** the draft sends

### Requirement: Send Anyway Names What The Operator Saw
A request with `sendAnyway` SHALL send only when it names the newest later message by ID. When a newer one arrived, the server SHALL ask again about it. The answer SHALL NOT be stored.

#### Scenario: An answer is used once
- **WHEN** a queued reply that carried an answer fails and is retried by hand, also after a reload
- **THEN** the retry goes without the answer, so the server asks again if something still came after the draft

#### Scenario: Something newer arrived
- **WHEN** the operator chooses I sent this one after another later message arrived
- **THEN** the server asks again about the newer message and nothing is sent

### Requirement: Every Draft Path Asks The Same Question
The Comms confirm, the Comms revision, the Inbox confirm and an Inbox reply on a draft card SHALL use the same check. The screen SHALL show the question inline with "I sent this one", or "Ask for the change anyway" for a revision, and "Go back", which closes it and leaves the draft as it was. Enter alone SHALL NOT choose either answer that goes to T3.

#### Scenario: Confirmed from the Inbox
- **WHEN** something came after the draft and the operator slides to confirm in the Inbox
- **THEN** the card shows the question and nothing goes to T3 until I sent this one

#### Scenario: Go back, then a newer draft
- **WHEN** the operator presses Go back on a queued reply, the composer was empty, and a sync then moves the card to a newer draft
- **THEN** the reply's text stays in the composer under the newer draft, once, and is not sent until the operator sends it

#### Scenario: Revision box emptied while the question is open
- **WHEN** the operator clears the Comms revision box while the question is open and the question did not come from Retry revision
- **THEN** Ask for the change anyway is disabled and nothing is posted
