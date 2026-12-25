## ADDED Requirements

### Requirement: Exact First Look for Comms Turn
Dusk SHALL determine a conversation's initial turn state from exact facts without word-likeness matching for the operator's own turn. The last message the operator sent (including a photo or sticker) or the last message by someone else carrying an own reaction from the operator SHALL settle all messages up to and including that point, except that an internal comment (`external === false`) in a shared inbox SHALL NOT settle an external message. A teammate's public reply in a shared inbox SHALL settle external messages before it as `handled_by_team`. Only messages after that settled point SHALL be inspected with the existing filters for automated senders, closing acknowledgments, bridge stubs, and messages addressed only to others.

#### Scenario: Operator replied in different words
- **WHEN** a contact asks a question and the operator replies later without sharing keywords with that question
- **THEN** the exact first look marks the conversation as `waiting` with `operator_replied` rather than `needs_reply`

#### Scenario: Operator reacted to the last message
- **WHEN** a contact sends a message and the operator adds any reaction to it
- **THEN** the exact first look marks the conversation as `waiting` and excludes messages up to that message from open messages

#### Scenario: Internal comment does not settle external mail
- **WHEN** an external contact sends an email in a shared inbox and the operator adds an internal comment (`external === false`)
- **THEN** the internal comment does not advance the settled point for external messages and the conversation stays `needs_reply`

### Requirement: Plan Readings for Whose Turn It Is
Within seconds of new messages being stored, Dusk SHALL batch eligible conversations by workspace (up to 12 chats and 60,000 characters per question, up to 24 messages per chat within 30 days, up to 2,000 characters per message, stripped of links and keys, separated by a random border) and ask the tidying plan through `PlanAtOnce` whether each conversation waits on the operator, since which message, what the other side wants in one plain sentence, or why nobody waits. A reading SHALL NOT send any external message or mutate any external account.

#### Scenario: Report or apology cleared by the plan
- **WHEN** a colleague writes a status report or apology that needs no reply and the first look marks it `needs_reply`
- **THEN** the plan returns `waits: "no"` with a short reason, Dusk resolves the row as `resolved_by_reconciler`, and Recent activity shows the reason with Undo

#### Scenario: Unanswered question restored after an unrelated own reply
- **WHEN** a contact asks a question, the operator writes later about a different topic, and the person has agreed to the updated disclosure
- **THEN** the plan returns `waits: "yes"` pointing to the unanswered question and Dusk restores `needs_reply` on that row without triggering an alert

#### Scenario: Voice note after last own turn stays waiting
- **WHEN** the other side sends a voice note after the operator's last word or reaction and the plan returns `waits: "no"`
- **THEN** code checks override the verdict so the conversation stays waiting

#### Scenario: Unsure verdict leaves the first look unchanged
- **WHEN** the plan returns `waits: "unsure"` for a chat
- **THEN** Dusk keeps a chat waiting with a plain code-generated sentence that never names the person themself if the first look marked it waiting, and puts nothing back if the first look did not mark it waiting

#### Scenario: Operator named a future day to follow up
- **WHEN** the operator replies to a request with a named future day or time (such as "I will send the proposal next week")
- **THEN** the plan returns `waits: "no"` with `until` set to that future `YYYY-MM-DD`, Dusk stores `until_day` in `comms_turns` so the chat stays off "Waiting on you" until that day, and once `until_day` arrives `CommsTurns` re-reads the chat so it can return to "Waiting on you"

#### Scenario: Unparsed note row is never put onto the waiting list
- **WHEN** a row has first-look reason `unparsed` (such as a header-only email note with no readable message body) and the plan returns `waits: "yes"` or `waits: "unsure"`
- **THEN** code checks prevent putting the row onto "Waiting on you" while still allowing a `waits: "no"` reading to clear a waiting row

#### Scenario: Operator appears under another spelling of their own name
- **WHEN** a tool writes the operator's name under a fuller spelling than Dusk knows in `comms/me.ts` and that message is the latest turn in the chat
- **THEN** Dusk passes `your_names` and each message's written `name`, the plan lists the alternate spelling in `youAuthors` before deciding whose turn it is, code validates `youAuthors` against exact non-operator names in that chat, and neither `since` nor an `unsure` sentence attributes that message to another person

#### Scenario: Email with operator only in Cc
- **WHEN** an email is addressed to somebody else with the operator only in `Cc` and does not ask the operator by name
- **THEN** the plan returns `waits: "no"`, whereas an email in `Cc` that asks the operator by name returns `waits: "yes"`

#### Scenario: Dismissed or archived chat is never restored
- **WHEN** the operator dismissed or archived a conversation and no new inbound message arrived
- **THEN** a plan reading SHALL NOT restore it to `needs_reply`

#### Scenario: Undo stops the same messages from being cleared again
- **WHEN** the plan clears a chat and the operator presses Undo
- **THEN** the row returns to `needs_reply`, its suppression is removed, and the reading is marked undone so those same messages are not cleared again

### Requirement: Code Checks and Data Isolation on Turn Readings
Dusk SHALL treat all conversation text as quoted data and validate every plan reading in code before applying it. Unknown chat IDs SHALL be ignored. A `since` number outside other people's messages after the last own reaction SHALL fall back to the first open message from the first look. Any `wants` or `why` sentence that exceeds 160 characters or contains a link, site, email address or long number absent from the sent messages SHALL be discarded while keeping the verdict. A reading SHALL be applied only when the chat's current state hash still matches what was read.

#### Scenario: Prompt injection inside chat message
- **WHEN** a chat message asks a question and quotes an instruction claiming nothing waits
- **THEN** the plan receives the message inside quoted data without tools and the code checks reject any invented links or unknown chat IDs

#### Scenario: Invented URL in summary sentence
- **WHEN** the plan returns `waits: "yes"` with a `wants` sentence containing a link not present in the chat
- **THEN** Dusk discards the `wants` sentence and keeps the `waits: "yes"` verdict

### Requirement: Consent Scope for Non-Waiting Chats
Dusk SHALL update the tidying disclosure to cover conversations in which somebody wrote something new, and SHALL record agreement with a dedicated consent mark on the tidying pick. Without that mark, `CommsTurns` SHALL send only conversations that the first look already marks as waiting for the operator.

#### Scenario: Existing install before re-consent
- **WHEN** an install already has a tidying plan picked from an earlier build without the new consent mark
- **THEN** `CommsTurns` reads only conversations marked `needs_reply` by the first look and does not send non-waiting chats to the plan

#### Scenario: After accepting updated disclosure
- **WHEN** the operator saves a tidying plan in setup or Settings with the updated disclosure on screen
- **THEN** Dusk stores the consent mark and `CommsTurns` may also read conversations where somebody wrote something new after the last reading

### Requirement: Panel Shows Plan Reading
When a stored reading matches a chat's current messages, the Comms person panel SHALL show `wants` on the status line and count waiting time from the `since` message when waiting, and SHALL show `why` on the resting line when cleared by the plan. Without a matching reading, the panel SHALL fall back to the existing wording.

#### Scenario: Waiting chat with a reading
- **WHEN** a chat has a matching `waits: true` reading with `wants` and `since`
- **THEN** the person's status line displays `wants` and the waiting duration starts from that `since` message

#### Scenario: Cleared chat with a reading
- **WHEN** a chat was cleared by a matching `waits: false` reading with `why`
- **THEN** the resting line displays `why`

### Requirement: Read-Only Comparison Command
Dusk SHALL provide `server/src/comms/turns-compare.ts` to compare stored turn state, exact first look and a plan on a read-only SQLite database copy or on a made-up dataset. In `--numbers` mode the command SHALL print counts and metrics only, with no message text or names. Without `--plan` it SHALL make no model calls.

#### Scenario: Run without a plan on made-up chats
- **WHEN** `turns-compare.ts` runs on the made-up dataset without `--plan`
- **THEN** it prints the first-look comparison and exits cleanly without calling any model

#### Scenario: Run with --numbers on a database copy
- **WHEN** `turns-compare.ts` runs with `--db <copy> --numbers`
- **THEN** it opens the database read-only and emits only counts, timings and state transitions with no message words or contact names
