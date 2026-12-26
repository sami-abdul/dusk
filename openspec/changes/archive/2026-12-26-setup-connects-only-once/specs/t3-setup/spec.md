## ADDED Requirements

### Requirement: Automatic Connection Never Undoes A Disconnect
What a person has disconnected SHALL never be connected again without a press. When this device was disconnected in Connections, step 2 SHALL treat automatic arrival as over as soon as the map says so, and SHALL mark its automatic connect requests so the server skips any disconnected machine and leaves its stored disconnect intact.

#### Scenario: Hidden second step 2 tab after disconnect
- **WHEN** two step 2 tabs opened without T3, T3 opened and the first tab connected it, the person disconnected this device in Connections, and the second tab regains focus
- **THEN** the second tab does not call connect and offers `Connect this device`

#### Scenario: Automatic connect races a disconnect
- **WHEN** a browser sends an automatic connect request for a machine the person has disconnected
- **THEN** the server skips connecting it, leaves the stored disconnect intact, and returns the map with `disconnected: true`

#### Scenario: Manual press after disconnect
- **WHEN** the person presses Connect for a disconnected device
- **THEN** the server pairs it and clears the stored disconnect

### Requirement: Opening Wait Matches Genuine Startup Only
Step 2 SHALL enter its 60-second opening wait only when the setup map marks this device as `opening: true`. A failed pairing attempt or a configured `T3_CLI_BIN` pointing to a missing file SHALL show the machine row with its refusal reason and `Try again` at once, both alone and beside another connected computer.

#### Scenario: Second window polls after first window's pairing failed
- **WHEN** a step 2 tab waiting for T3 receives a refused state after another window's pairing attempt failed
- **THEN** step 2 shows the refusal reason and `Try again` at once without entering the opening wait

#### Scenario: Configured T3_CLI_BIN points to a missing file
- **WHEN** `T3_CLI_BIN` names a missing file and T3's data folder appears
- **THEN** step 2 shows the refusal reason naming that path and `Try again` at once, both alone and beside another connected machine

### Requirement: Going On Without T3 Always Skips Tidying
Clicking `Go on without T3` while step 2 shows any missing-T3 state, including `opening`, SHALL go directly to Connectors rather than landing on the tidying step.

#### Scenario: Go on without T3 while opening
- **WHEN** T3's data folder has appeared before T3 answers so step 2 shows `T3 Code is opening` with `Go on without T3`, and the person clicks `Go on without T3`
- **THEN** setup opens Connectors and skips the tidying step

### Requirement: Entering Step 2 Ignores Older Setup-Map Answers
Entering step 2 from step 1 or returning to step 2 from a later step SHALL discard any older in-flight `GET /api/environments/setup-map` answer so a stale `absent` answer resolving after T3 is already open cannot trigger an automatic connection.

#### Scenario: Stale absent response from step 1 resolves after entering step 2
- **WHEN** a setup-map request started on step 1 reads `absent`, the person opens T3 and moves to step 2, and the older `absent` response arrives before step 2's own `ready` response
- **THEN** step 2 ignores the older answer, offers `Connect this device`, and does not connect automatically

#### Scenario: Stale absent response from a later step resolves after returning to step 2
- **WHEN** a setup-map poll started on Connectors reads `absent`, the person opens T3 and returns to step 2, and the older `absent` response arrives before step 2's fresh `ready` response
- **THEN** step 2 ignores the older answer, offers `Connect this device`, and does not connect automatically
