## ADDED Requirements

### Requirement: Operator reaction settles waiting WhatsApp messages up to that point
An operator's own active reaction on somebody else's message (any emoji) SHALL settle all messages up to and including that message. Messages arriving after that message SHALL still be evaluated normally. When the operator retracts their reaction, the conversation SHALL return to waiting if no other reply settled it.

#### Scenario: Operator reacts to the newest message
- **WHEN** a WhatsApp conversation ends with somebody else's message and the operator adds an emoji reaction to it
- **THEN** `dealtWithUpTo` returns that message's index, the conversation becomes `waiting` with `waitReason: 'operator_reacted'`, and it leaves "Waiting on you"

#### Scenario: Somebody writes after the message the operator reacted to
- **WHEN** the operator reacted to an earlier message and somebody else writes a new waiting message afterwards
- **THEN** only messages after `dealtWithUpTo` are evaluated, and the conversation waits on the operator for the newer message

#### Scenario: Operator retracts their reaction
- **WHEN** a reaction that settled a conversation is removed in WhatsApp
- **THEN** the next read omits the retracted reaction and the conversation returns to `needs_reply` even though no message text or chat date changed

### Requirement: Defensive reading of WhatsApp desktop reactions
The macOS WhatsApp adapter SHALL read reactions from `ZWAMESSAGEINFO.ZRECEIPTINFO` protobuf field 7 only after validating the required table/columns and protobuf wire shape. If the schema or blob shape is missing or unexpected, it SHALL read no reactions, continue reading messages normally, and emit one plain Health check stating that reactions cannot be read with this version of WhatsApp.

#### Scenario: Schema or blob shape does not match
- **WHEN** `ZWAMESSAGEINFO.ZRECEIPTINFO` is absent, uses a non-protobuf format, or has an unrecognized field 7 structure
- **THEN** messages are still read without error, no reactions are attached, and Health includes one degraded check for WhatsApp reactions without naming internal tables or columns

### Requirement: Reactions displayed on bubbles and status line
Active reactions SHALL render as emoji pills under message bubbles (both own and others', grouped by emoji), and a conversation settled by an own reaction SHALL show `"You reacted with <emoji>"` (with the reaction time when available) in the status line above the messages and in the About panel.

#### Scenario: Conversation settled by reaction shown in Comms
- **WHEN** the operator opens a conversation settled by their reaction
- **THEN** the reacted message displays the emoji pill underneath the bubble and the status line reads `"You reacted with <emoji>"` (plus the time if known)
