## MODIFIED Requirements

### Requirement: Direct T3 Thread Dispatch and Account Switching
The system SHALL send text replies, voice-transcribed replies, default approvals, lane switches, and provider/model changes to T3 threads only through T3's own interfaces, and SHALL NOT write to T3's SQLite database. A reply to a thread of a paired machine SHALL go over the authenticated session with that machine, also when the machine is this device. When this device is not paired with itself, a reply to one of its threads SHALL go through the official local `t3 thread` command.

#### Scenario: Taking a card default dispatches to the owning thread
- **WHEN** the operator activates `Approve default` on an open decision card bound to a T3 thread
- **THEN** the server sends the operator's approval message to that thread and records an audit entry

#### Scenario: This device is not paired with itself
- **WHEN** the operator answers a card of a thread on this device, and Dusk is not paired with this device
- **THEN** the server invokes `t3 thread send <threadId> -` with the message piped over stdin

#### Scenario: Switching a thread subscription/model
- **WHEN** the operator selects a different subscription account and model in the reply box of a thread's card
- **THEN** the server invokes `t3 thread configure <threadId> --provider <providerId> --model <model>` and reflects the updated assignment

### Requirement: Chat Bubble Threads for Inbox and Comms
Thread and comms history SHALL render through one shared `ChatThread`: agent or contact messages on the left with an avatar, operator messages on the right with a delivery mark, consecutive messages from one sender within five minutes grouped with tightened corner radii, sticky date pills in the viewer's own time zone (`Today`, `Yesterday`, or a day and month), history longer than 14 lines clamped behind `Show more`, truncated messages fetched in full on demand, and the ask never clamped. `CommsView` SHALL render `CommsItem.messages` this way and SHALL show a pending outbound draft in the composer under them, marked as not sent, with inline editing and the copy and slide-to-confirm gate.

#### Scenario: Comms conversation shows who said what
- **WHEN** the operator opens a WhatsApp conversation with messages from the contact and the operator on two days
- **THEN** contact messages sit on the left, operator messages on the right, and a date pill separates the two days

#### Scenario: Pending draft is visibly unsent
- **WHEN** a conversation has a `pending_review` outbound draft
- **THEN** the composer holds the draft marked as not sent, with the copy and slide-to-confirm controls, and it is never transmitted automatically

## REMOVED Requirements

### Requirement: Dual Quota Bars, Batch Subscription Failover, and Tracker Rescheduling
**Reason**: Dusk no longer has any of it. Health says in words how much is left of each plan, and has no bars, no tracker tables and no switch for many threads at once.
**Migration**: A thread's plan is changed in the reply box of its card. A tracker card can be closed or moved to tomorrow from the card itself.
