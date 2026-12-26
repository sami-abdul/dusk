## MODIFIED Requirements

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
