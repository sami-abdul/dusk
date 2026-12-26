# t3-setup Specification

## Purpose
How setup finds T3 on this machine, says what to do when it is missing, and explains what pairing does.

## Requirements

### Requirement: Finding the t3 Command Where T3 Puts It
Without `T3_CLI_BIN` or a `t3CliBin` setting, the server SHALL look for the `t3` command on `PATH`, then in `$T3CODE_HOME/bin` (default `~/.t3/bin`), then at each absolute path listed in `$T3CODE_HOME/runtime/launchers`, then in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and T3's `userdata/bin`, and at `$T3CODE_HOME/runtime/versions/<serverVersion>/t3` when T3's `server-runtime.json` names that version. Every path SHALL be fixed or written by T3, and the server SHALL NOT search the disk. On macOS the server SHALL NOT take an Electron profile folder such as `~/Library/Application Support/t3code` as T3's data folder.

#### Scenario: Shim in T3's bin folder
- **WHEN** T3 wrote its command only to `~/.t3/bin/t3` and nothing names the command
- **THEN** local pairing runs `~/.t3/bin/t3`

#### Scenario: Launcher listed by T3
- **WHEN** `~/.t3/runtime/launchers` lists an executable path and no earlier folder has `t3`
- **THEN** the server uses that path

#### Scenario: Running server's binary
- **WHEN** no shim exists and `server-runtime.json` names a `serverVersion` whose `runtime/versions/<serverVersion>/t3` is executable
- **THEN** the server uses that binary

#### Scenario: Old Electron profile on macOS
- **WHEN** `~/.t3/userdata` holds none of T3's files and `~/Library/Application Support/t3code/userdata` exists
- **THEN** the server keeps `~/.t3/userdata` as T3's data folder

### Requirement: Plain Guidance When T3 Is Missing
The onboarding state SHALL say whether T3 is ready, installed but never opened, or not installed, judged from fixed paths and, on macOS, the top level of the Applications folders. Step 2 SHALL say in plain words what to do in each case, as `Step 2 For Somebody Without T3` says. A failed pairing SHALL say whether T3 is not running or its command is missing, with the step that fixes it. No message on these screens SHALL name an environment variable, except when the user set `T3_CLI_BIN` or `t3CliBin` to a path with no command: then the message SHALL name that path and setting, because opening T3 cannot fix it.

#### Scenario: T3 not installed
- **WHEN** no T3 data folder, command, shim or app exists
- **THEN** step 2 says what T3 Code is and offers to get it

#### Scenario: T3 never opened
- **WHEN** T3's command or app exists but its data folder holds none of T3's files
- **THEN** step 2 says to open T3 Code once

#### Scenario: Command missing
- **WHEN** T3's data folder is ready and no `t3` command is found
- **THEN** pairing fails with a message that says to open T3 Code once and try again, or to pair with a link from T3, and does not name `T3_CLI_BIN`

#### Scenario: Named command missing
- **WHEN** `T3_CLI_BIN` names a path with no command
- **THEN** pairing fails with a message that names that path and says to fix or remove the setting

#### Scenario: Try again after opening T3
- **WHEN** step 2 said that T3 on this machine is not running, and the user opens T3 and presses Try again
- **THEN** setup reads the state again and pairs this device

### Requirement: Keeping Dusk Running
The repository SHALL ship a script that installs, removes and reports a per-user service running the built Dusk: a launchd agent on macOS and a systemd user unit on Linux. The service SHALL start at login, restart Dusk when it exits, and need no `sudo`. `start` and `stop` SHALL do the same as `install` and `uninstall`, so nobody has to uninstall anything for a pause. `docs/running.md` SHALL describe it.

#### Scenario: Install on Linux
- **WHEN** the user runs the script's install on Linux
- **THEN** a systemd user unit that runs `server/dist/start.js` from the checkout is written, enabled and started

#### Scenario: Install on macOS
- **WHEN** the user runs the script's install on macOS
- **THEN** a launchd agent with `RunAtLoad` and `KeepAlive` that runs `server/dist/start.js` is written and loaded

#### Scenario: Off for a while
- **WHEN** the user runs the script's stop, logs in again and later runs its start
- **THEN** Dusk stays off until that start and then runs with the same inbox, and the stop printed the line to type

#### Scenario: The system does not stop it
- **WHEN** the user runs the script's stop, and systemd or launchd does not stop the service, as after `su` without a session of its own
- **THEN** the service file stays, and the script says that Dusk was not stopped and what to do

#### Scenario: A computer without systemd
- **WHEN** the user runs the script's start on Linux where systemd does not serve their account, as in some WSL installs
- **THEN** no service file is written, and the script says how to run Dusk in the terminal
- **AND** its stop removes a file that is there from before, so the other commands work again

#### Scenario: Remove
- **WHEN** the user runs the script's uninstall
- **THEN** the service is stopped and its file removed, and the checkout is left as it was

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

### Requirement: Step 2 For Somebody Without T3
While T3 is not installed on the computer Dusk runs on, or was never opened there, and no other machine is connected, step 2 SHALL show a screen of its own in place of the list of machines. The screen SHALL say in one sentence what T3 Code is and why Dusk reads it, and that Dusk connects by itself. While T3 is not installed, its main button SHALL open the download page of T3 Code in a new tab. After that press the screen SHALL say that it waits for T3 Code, and what is left to do. While T3 was never opened, it SHALL say to open it. A page that is open on another computer than the one Dusk runs on SHALL name the computer that T3 belongs on. The screen SHALL change by itself as T3 comes, and say so to a screen reader, without moving the focus away from a button that is still there. With T3 ready, also while it is closed, step 2 SHALL be the list of machines with its own words.

#### Scenario: No T3
- **WHEN** a first run opens step 2 on a computer without T3
- **THEN** the screen says what T3 Code is and why Dusk reads it, the main button says `Get T3 Code`, and neither a warning nor `Try again` shows

#### Scenario: Waiting for T3 Code
- **WHEN** the person presses `Get T3 Code`
- **THEN** its download page opens in a new tab, and the screen says that it waits, and to install T3 Code and open it once

#### Scenario: Installed and never opened
- **WHEN** T3 Code was installed while the screen is open, and it has not run yet
- **THEN** the screen changes by itself and says to open it

#### Scenario: Setup on a phone
- **WHEN** Dusk runs on "Studio" and the person goes through setup on their phone
- **THEN** the screen says that T3 Code belongs on Studio

#### Scenario: T3 is there and closed
- **WHEN** T3 has run on this computer before and is closed as step 2 opens
- **THEN** step 2 is the list of machines with the reason in this computer's row, and offers `My T3 is on another computer` as well

### Requirement: A T3 That Arrives On Step 2 Is Connected By Itself
While the screen for somebody without T3 is open, Dusk SHALL look for T3 every few seconds, and at once when the person looks at the window again or comes back to the screen from a later step. As soon as T3 on this computer answers, Dusk SHALL connect this computer without a press, and step 2 SHALL be the list of machines with this computer in it. Setup SHALL NOT go on by itself. No other machine SHALL be connected without a press, and this computer only while that screen, or the list it turned into, is open. A T3 that came before that screen had looked for it, such as while an earlier step was open, SHALL wait for a press, because nothing was promised yet. When T3 has not answered a minute after it first ran, or refuses, the list SHALL show this computer with the reason and `Try again`. A T3 whose files are there and whose command is not yet SHALL have that minute too. One that is opened again after that, while the list is still open, SHALL be connected without a press too, once for each time that it runs. The row of this computer SHALL keep the reason until T3 runs anew or the person presses, however long that takes. Once this computer has been connected, a disconnect SHALL stay until the person presses. A replay of setup SHALL connect nothing.

#### Scenario: Installed and opened
- **WHEN** the person installs T3 Code and opens it while the screen is open
- **THEN** step 2 shows this computer as connected without a press, and its main button says `Continue`

#### Scenario: T3 refuses
- **WHEN** T3 was opened while the screen is open and refuses the connection
- **THEN** this computer's row says why and offers `Try again`

#### Scenario: It refused an hour ago
- **WHEN** T3 refused the connection and step 2 stays open
- **THEN** Dusk does not try again by itself while that T3 runs, and does so once when it is opened again

#### Scenario: Disconnected in another window
- **WHEN** this computer was connected without a press, and somebody disconnects it in Connections while step 2 is open
- **THEN** step 2 offers to connect it and does not do so by itself, also after T3 was closed and opened again

#### Scenario: Never opened
- **WHEN** T3 Code was installed and the person does not open it
- **THEN** the screen goes on saying to open it, and `Go on without T3` leads on

#### Scenario: T3 came before the screen was open
- **WHEN** the person installs and opens T3 while the sample inbox shows, and then goes on to step 2
- **THEN** step 2 is the list of machines, and its main button offers to connect this computer

#### Scenario: Back on the screen
- **WHEN** the person went on without T3, comes back to step 2, opens the page of T3 Code right away and installs and opens it there
- **THEN** this computer is connected without a press as they return

#### Scenario: Another step is open
- **WHEN** the person went on without T3 and opens T3 while a later step shows
- **THEN** nothing is connected while setup is open, and step 2 offers to connect this computer once they go back

#### Scenario: Two windows
- **WHEN** two windows show the screen and T3 is opened
- **THEN** both show this computer as connected, and T3 lists one entry of Dusk

### Requirement: A T3 On Another Computer
The screen for somebody without T3, and the list of machines while T3 on this computer is closed and not connected, SHALL offer `My T3 is on another computer`. It SHALL open the field for a pairing link on the same screen, with one line that says where the link comes from: T3 on that computer, Settings, Sharing & access, or `t3 pair` in its terminal. A link that is refused SHALL say why and stay in the field. Once a machine is connected this way, step 2 SHALL list it, and the main button SHALL go on with it. This computer SHALL then hold nothing back: its row says that no T3 is there, without a warning, and offers to get it. When T3 is opened here after that, while step 2 is still open, the list SHALL stay, the row of this computer SHALL say that it connects, and the main button SHALL go on, also while it connects and while T3 is asked for the machines it links to. The same SHALL hold for somebody who opens step 2 again with that machine connected. A press of the person on this computer SHALL be waited for as with any other machine, and setup SHALL go on by itself after it only once T3 has named the machines it links to.

#### Scenario: The link works
- **WHEN** the person pastes a link from T3 on "Studio" and presses Pair
- **THEN** step 2 lists Studio as connected, and the main button says `Continue`

#### Scenario: T3 comes to this computer as well
- **WHEN** Studio is connected, and the person installs and opens T3 Code here while step 2 is still open
- **THEN** the list keeps showing Studio, the main button says `Continue`, and this computer is connected without a press as soon as its T3 answers

#### Scenario: This computer after a press
- **WHEN** Studio is connected, T3 on this computer refused, and the person presses `Try again`
- **THEN** the main button says `Connecting…` until that has ended, and a second press does nothing
- **AND** a machine that T3 here names after that is offered before setup goes on

#### Scenario: A link that is old
- **WHEN** the link has expired
- **THEN** the screen says so and how to make a new one, and the field keeps its place

### Requirement: Going On Without T3
The screen for somebody without T3 SHALL have a button `Go on without T3` that opens the next step. No alert, no entry in Health and no notice SHALL say anything against a T3 that was never on this computer. Health SHALL say that everything works, and that Dusk runs without T3 Code. Settings, Connections SHALL have one line that says that no T3 is on this computer, with `Get T3 Code` and `My T3 is on another computer`. While a T3 on another computer is connected, that one SHALL show there as usual, and the second button SHALL be gone. A T3 that is installed and that nobody has opened yet SHALL NOT be run by Dusk, neither during setup nor after it, and no page SHALL go on looking for its machines.

Once setup is finished, a T3 that comes to this computer SHALL be connected by itself. A browser that has seen this computer without one SHALL say so once, and Dusk SHALL ask for the plan for tidying, because setup left that step out. Somebody who turned tidying off, or runs it by hand alone, SHALL NOT be asked until they press for it, also not after Dusk starts again.

#### Scenario: Setup without T3
- **WHEN** the person goes on without T3, connects a tool and finishes setup
- **THEN** the Inbox shows the cards of that tool, and Health has no entry about T3

#### Scenario: Installed and not opened yet
- **WHEN** T3 Code is installed and nobody has opened it, and setup, Connections or Health is open
- **THEN** Dusk runs none of its commands, and with another computer connected step 2 offers `Continue`

#### Scenario: T3 comes later
- **WHEN** setup was finished without T3, and the person installs and opens T3 Code a day later
- **THEN** Dusk connects this computer without a press and one notice says so
- **AND** as soon as that T3 names a plan with room, also when somebody signs in to one there only later, one card asks which plan does the tidying
- **AND** nothing is asked while T3 has yet to look at its plans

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
