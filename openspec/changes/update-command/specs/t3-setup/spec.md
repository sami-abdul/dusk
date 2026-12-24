## MODIFIED Requirements

### Requirement: Keeping Dusk Running
The repository SHALL ship a script that installs, removes and reports a per-user service running the built Dusk: a launchd agent on macOS and a systemd user unit on Linux. The service SHALL start at login, restart Dusk when it exits, and need no `sudo`. `docs/running.md` SHALL describe it.

#### Scenario: Install on Linux
- **WHEN** the user runs the script's install on Linux
- **THEN** a systemd user unit that runs `server/dist/start.js` from the checkout is written, enabled and started

#### Scenario: Install on macOS
- **WHEN** the user runs the script's install on macOS
- **THEN** a launchd agent with `RunAtLoad` and `KeepAlive` that runs `server/dist/start.js` is written and loaded

#### Scenario: Remove
- **WHEN** the user runs the script's uninstall
- **THEN** the service is stopped and its file removed, and the checkout is left as it was
