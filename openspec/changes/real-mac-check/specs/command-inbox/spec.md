## ADDED Requirements

### Requirement: Tools That Came After The Login Service Are Found
Dusk SHALL look for the GitHub CLI, Claude Code and Codex in the folders on its `PATH` first, and then in `~/.local/bin`, Homebrew's folders and `/usr/local/bin`. It SHALL search no other folder.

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

### Requirement: A Mac's Memory Is Counted As macOS Counts It
On a Mac, Health SHALL show as used what Activity Monitor calls Memory Used, which leaves out the files that macOS keeps in memory and gives back when asked, and SHALL call the host degraded when macOS reports critical memory pressure. When macOS gives no such numbers, and on every other system, it SHALL use the numbers of Node.js and call the host degraded from 92 percent on. A host that is short of memory SHALL come with what the person can do.

#### Scenario: A healthy Mac with a full cache
- **WHEN** programs and the system hold 3.2 of 14 GiB, and files that were read fill most of the rest
- **THEN** Health shows 3.2 of 14 GiB as used, and the host as healthy

#### Scenario: A Mac that swaps
- **WHEN** a program fills the memory, and macOS compresses and swaps to make room
- **THEN** Health shows the host as degraded, although less than 92 percent is in use

### Requirement: Dictation Needs One Tool And One Command
`docs/features.md`, which the README links to, SHALL set dictation up with `uv` and one command, which downloads the packages and the speech model and says when dictation is ready. Settings SHALL give the same command while dictation is not set up. Dictation SHALL need no `ffmpeg` program, SHALL work on Intel Macs, and SHALL start without a restart of Dusk.

#### Scenario: An Intel Mac, for which Homebrew has no ready programs
- **WHEN** the person installs `uv` as its maker says and runs that command
- **THEN** the page shows a microphone, and a spoken sentence arrives as text

#### Scenario: The speech model is still on its way
- **WHEN** the command is still loading the model, or was stopped while it did
- **THEN** the page shows no microphone, since a dictation would wait for the model and fail

#### Scenario: What browsers record
- **WHEN** a recording comes from Chrome, Firefox or Safari, each in its own format
- **THEN** the worker reads it itself, at most its first two minutes, and opens no address that the file names

## MODIFIED Requirements

### Requirement: Warm Persistent Local Voice Worker
The local transcription service SHALL support a lazy persistent `faster-whisper` worker process that loads the model once per active session, matches requests by unique job ID over newline-delimited JSON, auto-recovers after crashes or 60-second job timeouts, shuts down automatically after idle inactivity, and terminates cleanly on server shutdown while preserving single-shot CLI mode and its limits on concurrency and length.

#### Scenario: Second dictation reuses loaded model without reloading
- **WHEN** two consecutive audio dictations are sent to `VoiceService`
- **THEN** the first call lazily starts the worker and loads the model once, and the second call transcribes through the same warm worker process with substantially lower latency
