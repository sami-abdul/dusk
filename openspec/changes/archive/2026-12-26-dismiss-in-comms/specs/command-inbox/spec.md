## ADDED Requirements

### Requirement: Dismiss Waiting Conversations in Comms
Comms SHALL offer a **Dismiss** action distinct from Archive for incoming conversations waiting on the operator. A **Dismiss** button SHALL appear on every person row that displays "Your turn" (replacing the row's time on pointer hover or keyboard focus on pointer devices, without crowding touch rows) and on the "Your turn. …" status line of the open conversation on all screen sizes. Pressing Dismiss SHALL clear the conversation from "Waiting on you", lower the waiting count, advance to the next person as after Archive when the open person is dismissed, keep the person visible under All without "Your turn", leave any pending draft in the conversation untouched, and send nothing to any external channel or T3 thread. The page SHALL show a "Dismissed" notice with an **Undo** button that restores the conversation to its place in "Waiting on you", and the server SHALL record both dismiss and undo in Recent activity. The dismissed state SHALL persist across server restarts, repeated reads of the same messages, later contact or own-name resolution, and background tidying, SHALL reject stale dismiss requests when a newer inbound message has arrived (`expectedLastInboundAt`, `expectedEventId`, or `expectedBodyHash` mismatch), and SHALL reopen automatically when a newer inbound message arrives that waits on the operator. Pressing `E` in Comms SHALL dismiss the waiting conversation and SHALL be listed in the keyboard shortcuts dialog and `docs/shortcuts.md`.

#### Scenario: Dismissing a waiting conversation and undoing it
- **WHEN** the operator presses Dismiss on a waiting row or on the "Your turn. …" line of the open conversation
- **THEN** the conversation leaves "Waiting on you", the count decreases, the person stays under All without "Your turn", any draft stays intact, Recent activity records the dismissal, and pressing **Undo** on the "Dismissed" notice puts the conversation back in "Waiting on you"

#### Scenario: Dismiss survives re-reads, name updates, restarts, and tidying, and reopens on a new message
- **WHEN** a dismissed conversation is synced again with the same messages, receives resolved contact or own-sender names, survives a restart, or is inspected by background tidying
- **THEN** it remains dismissed under All and out of "Waiting on you"
- **AND WHEN** the other side sends a newer message that waits on the operator
- **THEN** the conversation returns to "Waiting on you"

#### Scenario: Stale dismiss never drops a newly arrived message
- **WHEN** the operator presses Dismiss from an older screen snapshot after a newer inbound message has already been stored
- **THEN** the server rejects the dismiss request with HTTP 409 and keeps the conversation in "Waiting on you"
