## MODIFIED Requirements

### Requirement: One Card per Ask on a Self-Paired Host
An ask the paired stream of this device reports SHALL wait for the local history reader to file it only while the reader has not failed its check. It SHALL NOT wait longer than 15 seconds from when the inbox first stored it, whatever the reader does: answering slowly, hanging, ignoring `SIGTERM`, exiting with an error, answering no rows or the wrong rows, failing on one thread among good ones, or being replaced during its check. While an ask waits, the stream SHALL add no card, push alert or reply target for it. Once the reader files it, the store's card SHALL be its only copy. A failed run's placeholder SHALL also be held by a stored card for the FAILED report it names when T3 gives nothing to tie that report to the run: the report names no run, the run has no start, and nothing was written after the report, by a person or the agent. A report SHALL hold only the run it was first held for, and any other run that fails SHALL get its own card and one alert. A read whose rows the sync cannot use SHALL make the sync report the reader as broken, and SHALL NOT stop the sync. A reader run that passes its bound SHALL be killed together with every process it started, and treated as unreadable for that cycle. Each ask SHALL be alerted once. Every card of this device's store that names a T3 SHALL show as this device's, since the inbox reads only the T3 profile it is bound to. A card filed through the placeholder of an install not bound yet names no T3, and SHALL give way to another paired machine that holds its ask open. Live run state and the reply route SHALL still come from the stream. Without the reader, the stream SHALL remain the only source of this device's asks. A rejected or expiring session of this device SHALL be renewed through the local `t3` command. The automatic check SHALL mint a code through the command no more than once every five minutes, whether or not the pairing worked; a try that could not run the command, because it is missing, cannot start, or cannot name T3's folder, SHALL NOT start the five minutes. A restart or a completed setup SHALL check at once. A pairing for local history SHALL NOT delay the move to T3's interface.

#### Scenario: Ask seen by both sources
- **WHEN** this device is paired and the local reader and the stream both see the same open ask
- **THEN** the queue shows one card and sends at most one push alert

#### Scenario: Failed run on a self-paired host
- **WHEN** a run fails on this device and its agent left no report that the reader could file
- **THEN** the stream's card says within 15 seconds that the run stopped and why, and is alerted once

#### Scenario: Session of this device expires
- **WHEN** this device's stored session is rejected and the local `t3` command is installed
- **THEN** the server pairs again through the command without operator action

#### Scenario: Restart with a slow reader
- **WHEN** the server restarts and the stream reports an open ask before the reader's first check answers
- **THEN** no card and no alert come from the stream while the ask waits, the reader's card is the only card once the reader files the ask, and the stream's card shows within 15 seconds when it does not

#### Scenario: Reader found unusable
- **WHEN** the reader's check finds it unusable while the stream holds an open ask
- **THEN** the stream's card shows at once and is alerted once

#### Scenario: Reader that hangs
- **WHEN** the history reader ignores `SIGTERM` and never answers while the stream holds an open ask
- **THEN** the reader and the processes it started are killed at its bound, and the ask shows and is alerted once within 15 seconds

#### Scenario: Reader that fails on one thread
- **WHEN** the reader passes its check but cannot read one thread among good ones while the stream holds an open ask
- **THEN** the stream's card shows within 15 seconds and is alerted once

#### Scenario: Card filed under an earlier configured ID
- **WHEN** an earlier build filed a card under an environment ID from the settings that no machine here has
- **THEN** the card shows once, as this device's

#### Scenario: Upgrade with an open ask
- **WHEN** an install that `main` ran, with an open ask its reader filed, starts this version and the stream reports the same ask, then restarts
- **THEN** this device is paired once with one code and one session, and the ask stays one card with no new alert

#### Scenario: Upgrade with an old failed run
- **WHEN** an install that `main` ran, with a FAILED report its reader filed and alerted, starts this version, and the stream reports the failed run with no start and the report with no run, then restarts
- **THEN** the failure stays one card with no new alert

#### Scenario: Later run fails before it starts
- **WHEN** an old FAILED report that names no run holds the first run's failure, and a later run fails before it starts or writes anything, with or without the first run's start known
- **THEN** the later run gets its own card and one alert, and the report's card stays

#### Scenario: Reader whose rows the sync cannot use
- **WHEN** the history reader answers every query with the same row, which has none of the fields the sync reads
- **THEN** the sync reports the reader as broken and goes on, and the stream's ask shows

#### Scenario: Closing during a setup preview
- **WHEN** the server closes while a setup preview is reading T3's threads through a slow reader
- **THEN** the reader is stopped, the preview answers, and the process holds nothing open

#### Scenario: Ask filed under the bound profile
- **WHEN** an ask was synced from the bound profile, and the server restarts onto another profile with the same thread and message IDs and other text while the bound profile still runs
- **THEN** the ask shows once, as the bound profile's, with its own text, and the other profile is never contacted

#### Scenario: Placeholder and a network link before binding
- **WHEN** an install not bound yet has this device as the placeholder, the operator also paired this device's T3 by a network link, and both report one ask
- **THEN** the ask shows once, from the machine paired by the link

#### Scenario: Command that cannot start
- **WHEN** a try to pair this device found the `t3` command but could not start it, and the operator then fixes it
- **THEN** the next check runs the command without waiting five minutes

#### Scenario: Command installed after a failed try
- **WHEN** a try to pair this device found no `t3` command, and the operator then installs it
- **THEN** the next check runs the command without waiting five minutes

#### Scenario: Renewal does not repeat
- **WHEN** the `t3` command minted a code for this device less than five minutes ago, whether or not the pairing worked
- **THEN** the automatic check does not run the command again until five minutes have passed

#### Scenario: T3 answers after local history
- **WHEN** this device was paired for local history because T3 did not answer, and T3 then starts
- **THEN** the next check pairs this device over T3's interface
