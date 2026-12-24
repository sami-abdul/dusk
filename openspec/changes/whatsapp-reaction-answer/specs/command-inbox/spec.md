## ADDED Requirements

### Requirement: Operator reaction settles waiting WhatsApp messages safely
The rules for the words of a conversation SHALL judge all of it first, without its reactions. Of the messages they call open, an operator's own active reaction on somebody else's message (any emoji, including U+2139) SHALL answer its own message and earlier inbound messages that contain no question mark. Inside a URL, a "?" followed by a letter or a digit is no question mark. A reaction SHALL NOT make a conversation wait that is closed without it. Any earlier open inbound message containing a question mark (without its own reaction from the operator), and any message arriving after the reacted message, SHALL stay open and keep the conversation waiting. When the operator retracts their reaction, the conversation SHALL return to waiting if no other reply settled it.

#### Scenario: Operator reacts to the newest message with no earlier unanswered question
- **WHEN** a WhatsApp conversation ends with one or more messages containing no earlier unanswered question mark and the operator adds an emoji reaction to the last message
- **THEN** the conversation becomes `waiting` with `waitReason: 'operator_reacted'` and leaves "Waiting on you"

#### Scenario: Earlier open message with a question mark stays open
- **WHEN** an earlier open inbound message contains a question mark (without its own operator reaction) and the operator reacts only to a later statement
- **THEN** the earlier question stays open in `openMessages`, `waitingSinceOf`, and `aboutFromPage`, and the conversation remains `needs_reply`

#### Scenario: Open question before the operator's last reply
- **WHEN** two questions are open, the operator's reply answers one of them, and the operator reacts to a later "Thanks"
- **THEN** the other question stays open and the conversation remains `needs_reply`

#### Scenario: Reaction in a conversation that is already closed
- **WHEN** a teammate answered the question, or the sender took it back, and the operator reacts to that message
- **THEN** the conversation stays closed with the same reason as without the reaction

#### Scenario: Somebody writes after the message the operator reacted to
- **WHEN** the operator reacted to an earlier message and somebody else writes a new waiting message afterwards
- **THEN** the newer message stays open and the conversation waits on the operator for it

#### Scenario: Operator retracts their reaction
- **WHEN** a reaction that settled a conversation is removed in WhatsApp
- **THEN** the next read omits the retracted reaction and the conversation returns to `needs_reply` even though no message text or chat date changed

### Requirement: Defensive reading of WhatsApp desktop reactions
The macOS WhatsApp adapter SHALL read reactions from `ZWAMESSAGEINFO.ZRECEIPTINFO` protobuf field 7 (`7.1` from others with an `idOf`-readable sender JID; `7.2` from the owner with only optional non-JID key id, emoji, and timestamp), selecting the newest 40 messages before joining, capping `ZRECEIPTINFO` reads at 256 KB and 200 reactions per message, retrying without the join if `ZWAMESSAGEINFO` errors, isolating malformed rows to themselves, and showing one plain note on Health, outside the number of things that need a look, only when the info table/columns cannot be read or when zero reaction rows succeeded. Chats older than the 7-day window that wait or hold an own reaction SHALL be read again for reactions, up to 30 of them, whatever the number of newer chats.

#### Scenario: Schema or blob shape does not match
- **WHEN** `ZWAMESSAGEINFO.ZRECEIPTINFO` is absent, errors when queried, or every non-empty reaction blob fails validation
- **THEN** messages are still read without error, no reactions are attached, and Health shows one note in plain words about emoji reactions in WhatsApp, without internal names, and its number does not go up

### Requirement: Reactions displayed on bubbles and status line
Active reactions SHALL render as emoji pills under message bubbles (both own and others', grouped by emoji), and a conversation settled by an own reaction SHALL show `"You reacted with <emoji>"` (with the reaction time when available) in the status line above the messages and in the About panel.

#### Scenario: Conversation settled by reaction shown in Comms
- **WHEN** the operator opens a conversation settled by their reaction
- **THEN** the reacted message displays the emoji pill underneath the bubble and the status line reads `"You reacted with <emoji>"` (plus the time if known)
