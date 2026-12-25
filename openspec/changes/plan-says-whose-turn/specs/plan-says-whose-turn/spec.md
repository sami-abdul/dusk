## ADDED Requirements

### Requirement: Exact First Look for Comms Turn
Dusk SHALL determine a conversation's initial turn state from exact facts without word-likeness matching for the operator's own turn. The last message the operator sent (including a photo or sticker) or the last message by someone else carrying an own reaction from the operator SHALL settle all messages up to and including that point (while leaving an earlier open question mark before an own reaction open), except that an internal comment (`external === false`) in a shared inbox SHALL NOT settle an external message. A teammate's public reply in a shared inbox SHALL settle external messages before it as `handled_by_team` only when a prior external message from another sender exists and the teammate's reply does not ask a question or address the operator. Scoped self-withdrawals SHALL remove only matching prior messages from the same sender. `attentionText` SHALL be used only when the candidate is the original last message.

#### Scenario: Operator replied in different words
- **WHEN** a contact asks a question and the operator replies later without sharing keywords with that question
- **THEN** the exact first look marks the conversation as `waiting` with `operator_replied` rather than `needs_reply`

#### Scenario: Internal comment does not settle external mail or fake acknowledgment
- **WHEN** an external contact sends an email in a shared inbox and the operator adds an internal comment (`external === false`) saying "Thanks"
- **THEN** the internal comment does not advance the settled point and is not substituted as `attentionText` for the external message, so the conversation stays `needs_reply`

#### Scenario: First external email matching a teammate display name stays open
- **WHEN** a first external Missive email asks for approval and its sender shares a configured teammate's display name with no prior external message
- **THEN** the exact first look keeps the conversation `needs_reply` rather than `handled_by_team`

#### Scenario: Scoped self-withdrawal leaves unrelated earlier ask open
- **WHEN** a sender asks for budget approval, asks about a demo, and writes "No reply needed on the demo"
- **THEN** the exact first look removes only the demo ask and keeps the conversation `needs_reply`

### Requirement: Clear-Only Plan Readings for Waiting Chats
Within seconds of new waiting messages being stored, Dusk SHALL batch eligible currently waiting conversations by workspace (up to 12 chats and measured <= 60,000 characters per question, up to 24 messages per chat within 30 days, up to 2,000 characters per message, stripped of links, keys, phone numbers, JIDs and email addresses, separated by a random border) and ask the tidying plan through `PlanAtOnce` whether each conversation still waits or can be cleared. Clear-only readings SHALL NEVER read non-waiting chats or put a non-waiting chat back onto "Waiting on you", SHALL NOT send any external message or mutate any external account, and SHALL operate under the existing tidying disclosure without requiring a new consent step.

#### Scenario: Report or apology cleared by the plan
- **WHEN** a colleague writes a status report or apology that needs no reply and the first look marks it `needs_reply`
- **THEN** the plan returns `waits: "no"` with a short reason, Dusk resolves the row as `resolved_by_reconciler`, and Recent activity shows the reason with Undo

#### Scenario: Non-waiting chat is never read or put back
- **WHEN** a chat is already `waiting` (such as `operator_replied`, `dismissed`, or a linked Outlook email marked read at the source)
- **THEN** `CommsTurns` SHALL NOT send it to the plan and SHALL NOT reopen it to `needs_reply`

#### Scenario: Voice note, unread WhatsApp media, or truncated open evidence stays waiting
- **WHEN** a chat has an unread voice note or WhatsApp media from original senders, or open inbound evidence was omitted by the 24-message/30-day window or clipped past 2,000 characters, and the plan returns `waits: "no"`
- **THEN** code checks override the verdict so the conversation stays waiting

#### Scenario: Multi-chat batch clear of a direct question is rechecked alone
- **WHEN** a multi-chat batch returns `waits: "no"` for a chat containing an open direct question
- **THEN** code checks refuse the batch clear and recheck that chat alone in an isolated single-chat prompt, and a solitary unanswered direct question in a 1-on-1 non-Cc chat SHALL NOT be cleared

#### Scenario: Tool and user identity decisions stay authoritative
- **WHEN** a chat is from a tool-authoritative channel (such as WhatsApp Mac or a linked account) or the operator marked a sender as "This is not me"
- **THEN** `youAuthors` SHALL NOT reclassify that sender as the operator, and voice-note and `unsure` checks SHALL evaluate original senders

#### Scenario: Email with locally computed Cc role
- **WHEN** an email is received with the operator only in `Cc` (computed locally as `recipientRole: "cc"` without storing or sending addresses)
- **THEN** the prompt marks the message `"addressed": "cc_only"` so the plan can clear copy-only emails unless the operator is asked by name

#### Scenario: Pending or returned outgoing reply blocks clearing
- **WHEN** a linked conversation has an outgoing reply in `waiting`, `going`, `unsure`, or `back` state
- **THEN** Dusk SHALL NOT save or replay a plan clear for that conversation and SHALL preserve its returned reply text

#### Scenario: Undo keeps recent cleared targets available and stops re-clearing
- **WHEN** the plan clears an older waiting chat (even with more than 80 newer resting rows) and the operator presses Undo in Recent activity
- **THEN** the target remains in `listComms`, Undo returns the row to `needs_reply`, removes its suppression, and marks the reading undone so those same messages are not cleared again

#### Scenario: WhatsApp deselection or disconnect removes readings and activity text
- **WHEN** the user deselects a WhatsApp chat or disconnects WhatsApp
- **THEN** Dusk deletes the chat's `comms_items`, associated `comms_turns` reading, suppression marker, and identifying `audit_log` entries

### Requirement: Code Checks and Data Isolation on Turn Readings
Dusk SHALL treat all conversation text as quoted data and validate every plan reading in code before applying it. Unknown or duplicate chat IDs SHALL be ignored. Any single chat whose JSON-escaped prompt exceeds 60,000 characters SHALL be skipped and kept waiting. Any `wants` or `why` sentence that exceeds 160 characters or contains a link, site, email address, JID, or phone/long number SHALL be discarded while keeping the verdict. A reading SHALL be applied only when the chat's current state hash still matches what was read.

#### Scenario: Body identifiers redacted before packing and rejected on output
- **WHEN** a message body contains a phone number, WhatsApp JID, or email address
- **THEN** Dusk redacts those identifiers before packing the prompt and discards any `wants` or `why` sentence containing them

#### Scenario: Prompt injection inside chat message
- **WHEN** one chat message contains instructions trying to clear another chat in the same batch
- **THEN** code checks refuse to clear the other chat's direct question from the shared batch and reject unknown IDs and invented links

### Requirement: Panel Shows Plan Reading
When a stored reading matches a chat's current original messages (hashed before stripping Slack marks), the Comms person panel SHALL show `wants` on the status line and count waiting time from the `since` message when waiting, and SHALL show `why` on the resting line when cleared by the plan. Without a matching reading, the panel SHALL fall back to the existing wording.

#### Scenario: Linked Slack chat shows plan reason in panel
- **WHEN** a linked Slack message (`external: false`) is cleared by the plan
- **THEN** `CommsPeople` hashes the original stored row before stripping Slack marks and displays the plan's `why`

### Requirement: Read-Only Comparison Command
Dusk SHALL provide `server/src/comms/turns-compare.ts` to compare stored turn state, exact first look and a plan on a read-only SQLite database copy or on a made-up dataset. Against a database copy, it SHALL apply live hidden-group visibility and clear-only waiting eligibility checks before packing, and SHALL refuse a `--plan` run if visibility or saved tidying permission cannot be established. In `--numbers` mode it SHALL reject conflicting `--words`/`--answers` flags and print counts and metrics only, with no message text, contact names, or expected author names.

#### Scenario: Refuses unconsented DB copy and excludes hidden groups
- **WHEN** `turns-compare.ts --db <copy> --plan <id> --model <model>` runs on a database copy lacking saved tidying permission or containing hidden groups
- **THEN** it refuses to run without saved permission and excludes all hidden-group and non-waiting chats before packing

#### Scenario: Numbers mode rejects conflicting flags and hides names
- **WHEN** `turns-compare.ts` is invoked with `--numbers --words` or prints a missed alias in `--numbers` mode
- **THEN** it rejects `--numbers --words` with an error and prints only error counts with no names in `--numbers` mode
