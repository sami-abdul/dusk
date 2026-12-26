# fewer-history-reads Specification

## Purpose
When Dusk reads the history of T3 again, so that it sees every change an ask depends on and rests while nothing changed.

## Requirements

### Requirement: Read T3 History Only When An Ask Could Change
The fast watch SHALL read T3's history only when a fingerprint of what asks depend on changed, its read failed, or five minutes passed since the last full read. A change to `statev2.sqlite` alone SHALL cost one fingerprint read.

#### Scenario: Threads running, nothing an ask depends on changed
- **WHEN** T3 writes tool calls and thread activity while threads run
- **THEN** each watch tick starts one reader process and reads nothing else

#### Scenario: An ask closed elsewhere
- **WHEN** a reply is sent in T3, an approval or question is answered or cancelled, or a run fails or is interrupted
- **THEN** the next watch tick reads T3 and the card closes

#### Scenario: Fingerprint read fails
- **WHEN** the fingerprint read fails or returns an incomplete row
- **THEN** the watch reads T3 as if it changed

#### Scenario: Another read in a pass fails
- **WHEN** any history read in a watch tick or a sync fails
- **THEN** nothing is kept from that pass and the next tick reads T3 in full

#### Scenario: Thread view open
- **WHEN** the watch skips a tick because the fingerprint held
- **THEN** it still tells an open thread view that T3 changed, so the timeline refreshes

### Requirement: Reuse Reads While Nothing Changed
The 30-second sync SHALL reuse each history read kept under the same fingerprint and T3 profile for five minutes at most, or for an hour at most while T3's files are as they were at that read. A read a person or an event asks for, the first read after a start, and a read after the T3 profile changes SHALL read fresh.

#### Scenario: Periodic sync with nothing changed
- **WHEN** T3 wrote to its files, the 30-second sync runs and the fingerprint is unchanged
- **THEN** it starts one reader process

#### Scenario: A refresh
- **WHEN** a person refreshes or answers a card
- **THEN** the sync reads T3 fresh

#### Scenario: A browser connects or reconnects
- **WHEN** a browser opens the event stream
- **THEN** T3 is read in full once, not from kept answers

#### Scenario: A new server or a replaced database file
- **WHEN** the server starts, or the database file, the reader or the bound T3 profile changes
- **THEN** the next pass reads T3 in full

#### Scenario: Five minutes
- **WHEN** a kept read is five minutes old and T3 wrote to its files since
- **THEN** the next sync reads it again
