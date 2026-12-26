## MODIFIED Requirements

### Requirement: Connect Screen Says What Pairing Does
Step 2 SHALL keep the title `Connect your T3` and SHALL say `Dusk pairs with the T3 on this machine so it can read your threads and send your replies. Machines your T3 links to show up here too.` The list head SHALL say how many of the listed machines are connected. The main button SHALL name what it does, such as `Connect 2 machines`, `Connect this device`, `Connect Studio`, `Allow replies on Studio`, `Try again` or `Continue`, on a touch screen too.

#### Scenario: First visit
- **WHEN** a first run opens step 2 with nothing connected and T3 links to one other machine
- **THEN** the head says `0 of 2 connected` and the main button says `Connect 2 machines`

### Requirement: Going On Without Pairing
Step 2 SHALL offer a separate button to go on while this device or a machine its T3 links to is not connected, or can be read and not answered. It SHALL name what is left out: `Go on without this device`, `Go on without` with the machine's name, `Go on without 2 machines`, or `Go on without connecting` when nothing is connected. When the threads of all that is left show already, it SHALL say so, as in `Go on without replies to Studio`. No other press SHALL go on without a machine. Once the user goes on without connecting this device, the later steps SHALL say that this device is not connected, so replies cannot reach its T3, and where to connect it, until it is connected. When its T3 lets Dusk read alone, they SHALL say that it can be read and not answered.

#### Scenario: Failed pairing
- **WHEN** pairing this device fails on step 2
- **THEN** the reason and `Try again` stay on screen, and only the separate button opens step 3 without this device

#### Scenario: Later steps
- **WHEN** the user went on without connecting this device and opens a later step
- **THEN** the screen says this device is not connected and replies cannot reach its T3

## REMOVED Requirements

### Requirement: No T3 Connect Sign-In Note
**Reason**: Dusk's own T3 Connect sign-in is gone, so there is nothing to offer or to stay silent about.
**Migration**: Machines on T3 Connect are connected through T3's own link or a pairing link, as `machine-connections` says. `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID` is no longer read.
