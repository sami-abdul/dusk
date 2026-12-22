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

#### Scenario: Running server's binary on Linux
- **WHEN** no shim exists and `server-runtime.json` names a `serverVersion` whose `runtime/versions/<serverVersion>/t3` is executable
- **THEN** the server uses that binary

#### Scenario: Old Electron profile on macOS
- **WHEN** `~/.t3/userdata` holds none of T3's files and `~/Library/Application Support/t3code/userdata` exists
- **THEN** the server keeps `~/.t3/userdata` as T3's data folder

### Requirement: Plain Guidance When T3 Is Missing
The onboarding state SHALL say whether T3 is ready, installed but never opened, or not installed, judged from fixed paths and, on macOS, the top level of the Applications folders. The connect screen SHALL say in plain words what to do in each case: install T3 Code, or open T3 Code once, then try again. A failed pairing SHALL say whether T3 is not running or its command is missing, with the step that fixes it. No message on these screens SHALL name an environment variable, except when the user set `T3_CLI_BIN` or `t3CliBin` to a path with no command: then the message SHALL name that path and setting, because opening T3 cannot fix it.

#### Scenario: T3 not installed
- **WHEN** no T3 data folder, command, shim or app exists
- **THEN** step 2 says T3 Code is not installed on this machine, to install it, open it once and try again

#### Scenario: T3 never opened
- **WHEN** T3's command or app exists but its data folder holds none of T3's files
- **THEN** step 2 says to open T3 Code once and try again

#### Scenario: Command missing
- **WHEN** T3's data folder is ready and no `t3` command is found
- **THEN** pairing fails with a message that says to open T3 Code once and try again, or to pair with a link from T3, and does not name `T3_CLI_BIN`

#### Scenario: Named command missing
- **WHEN** `T3_CLI_BIN` names a path with no command
- **THEN** pairing fails with a message that names that path and says to fix or remove the setting

#### Scenario: Try again after opening T3
- **WHEN** step 2 said T3 was never opened, and the user opens T3 and presses Try again
- **THEN** setup reads the state again and pairs this device

### Requirement: Keeping Dusk Running
The repository SHALL ship a script that installs, removes and reports a per-user service running the built Dusk: a launchd agent on macOS and a systemd user unit on Linux. The service SHALL start at login, restart Dusk when it exits, and need no `sudo`. The README SHALL describe it.

#### Scenario: Install on Linux
- **WHEN** the user runs the script's install on Linux
- **THEN** a systemd user unit that runs `server/dist/start.js` from the checkout is written, enabled and started

#### Scenario: Install on macOS
- **WHEN** the user runs the script's install on macOS
- **THEN** a launchd agent with `RunAtLoad` and `KeepAlive` that runs `server/dist/start.js` is written and loaded

#### Scenario: Remove
- **WHEN** the user runs the script's uninstall
- **THEN** the service is stopped and its file removed, and the checkout is left as it was

### Requirement: Connect Screen Says What Pairing Does
Step 2 SHALL keep the title `Connect your T3` and SHALL say `Dusk pairs with the T3 on this machine so it can read your threads and send your replies. Machines your T3 links to show up here too.` Until this device is paired and while no machine is live, the list head SHALL say `Not paired yet` in place of the live count. Until this device is paired, the list SHALL say `Press Scan T3 to pair this machine`, or `Tap Scan T3 to pair this machine` on a touch screen, in place of the route hint.

#### Scenario: First visit
- **WHEN** a first run opens step 2 with nothing paired
- **THEN** the list says `Not paired yet` and `Press Scan T3 to pair this machine`

### Requirement: No T3 Connect Sign-In Note
Setup and the add-machine dialog SHALL NOT say that T3 Connect sign-in is off on this server. When sign-in is not set up they SHALL offer pairing with a link or code and no sign-in action. Dusk SHALL NOT ship T3's own client ID. This supersedes `portable-setup`'s "Guidance Without T3 Connect".

#### Scenario: Server without a client ID
- **WHEN** the connect screen or the add-machine dialog opens on a server without a T3 Connect client ID
- **THEN** neither shows a sign-in button or a note that sign-in is off, and direct pairing is offered

### Requirement: Going On Without Pairing
When T3 is not found on this device, or pairing it failed, step 2's main button SHALL read `Continue without pairing` and go to step 3 without pairing. A press of Scan T3 SHALL only pair. Once the user goes on without pairing, steps 3 to 5 SHALL say that this device is not paired, so replies cannot reach its T3, until this device is paired.

#### Scenario: Failed pairing
- **WHEN** pairing this device fails on step 2
- **THEN** the button reads `Continue without pairing`, and pressing it opens step 3 without another pairing attempt

#### Scenario: Later steps
- **WHEN** the user continued without pairing and opens step 3, 4 or 5
- **THEN** the screen says this device is not paired and replies cannot reach its T3
