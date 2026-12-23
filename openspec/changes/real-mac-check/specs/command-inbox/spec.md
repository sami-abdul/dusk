## ADDED Requirements

### Requirement: Tools That Came After The Login Service Are Found
Dusk SHALL look for the GitHub CLI, Claude Code, Codex and ffmpeg in the folders on its `PATH` first, and then in `~/.local/bin`, Homebrew's folders and `/usr/local/bin`. It SHALL search no other folder. Of ffmpeg, the copy in `~/.local/bin` SHALL come first.

#### Scenario: The GitHub CLI came later
- **WHEN** the login service was installed in a terminal without Homebrew's folder on its `PATH`, and the person installs the GitHub CLI with Homebrew
- **THEN** Dusk finds it without a new install of the service

### Requirement: Tailscale's Mac App Answers Dusk
Dusk SHALL start Tailscale's command in a way that the Mac app takes as a command, whatever started Dusk.

#### Scenario: Dusk runs under launchd
- **WHEN** launchd started Dusk and Tailscale's command is the Mac app itself
- **THEN** the look for machines on the tailnet gets the app's answer, and the app opens no window

### Requirement: The Mac Service Says When Its Node.js Is Gone
`scripts/keep-running.sh status` SHALL say on a Mac when the Node.js the service starts with no longer exists, name its path, and give the command that installs this service again. It SHALL say whether Dusk still runs, and SHALL NOT then report the service as loaded.

#### Scenario: Node.js was updated
- **WHEN** the version of Node.js the service was installed with is removed
- **THEN** status names the missing path and the command that repairs it
