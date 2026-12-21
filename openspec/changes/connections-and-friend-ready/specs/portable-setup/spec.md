## Purpose
Lets another person clone Dusk, start it on their own macOS or Linux machine and connect their own T3 Code, with no tool or folder that only the first host has.

## ADDED Requirements

### Requirement: Finding T3 Without Searching
The server SHALL find T3's data folder from `T3_DATA_DIR`, then the settings file, then the first of a fixed list of known folders that holds one of T3's own files: `$T3CODE_HOME/userdata`, `~/.t3/userdata`, and on macOS the T3 Code application support folders. It SHALL find the `t3` command from `T3_CLI_BIN`, then the settings file, then `PATH`, then a fixed list of install folders, and without the first two it SHALL look the command up each time it uses it, so a command installed after startup is found without a restart. It SHALL NOT search the disk beyond these paths. The history reader and the `t3` command SHALL use that folder: the server SHALL name it to them whenever it differs from the folder they pick on their own. Local pairing SHALL name the data folder to the `t3` command when the folder is named `userdata`, and SHALL say how to pair with a link from T3 when the folder has another name or the `t3` command is missing. When the folder has another name, the server SHALL NOT run the `t3` command or T3's MCP for replies, thread commands or sessions either, because the command would act on another T3.

#### Scenario: Data folder override
- **WHEN** `T3_DATA_DIR` names a folder
- **THEN** the server reads T3's environment ID and runtime file from that folder

#### Scenario: Reader and command follow the folder
- **WHEN** `T3_DATA_DIR` names a folder other than the one `T3CODE_HOME` or `~/.t3` gives
- **THEN** the history reader opens that folder's database, and replies and session commands act on that folder

#### Scenario: Command on the path
- **WHEN** `t3` is installed only in a folder on `PATH`
- **THEN** local pairing uses it

#### Scenario: Command installed after startup
- **WHEN** the server started with no `t3` command, and the operator then installs one into a folder already on `PATH`
- **THEN** setup's Try again and the server's next check run it without a restart

#### Scenario: macOS application folder
- **WHEN** T3 Code keeps its data in its macOS application support folder and nothing overrides it
- **THEN** the server uses that folder

#### Scenario: Command missing
- **WHEN** the operator pairs this device and no `t3` command is found
- **THEN** pairing fails with a message that says to pair with a link from T3

#### Scenario: Data folder with another name
- **WHEN** the data folder is not named `userdata` and the operator pairs this device
- **THEN** pairing fails with a message that says to pair with a link from T3, and the `t3` command is not run

#### Scenario: Replies with a data folder of another name
- **WHEN** the data folder is not named `userdata` and a reply, thread command, MCP request or session command would go through the `t3` command
- **THEN** it fails with the same message, and no command runs against the default T3

### Requirement: Clean Start on a New Machine
`pnpm start` SHALL refuse to run on Node.js older than 24 with one plain message naming the version it needs, and the root package SHALL declare that version. pnpm 10, 11 and 12 SHALL install the workspace without stopping on a build script. The README SHALL give a pnpm install step that works on Node.js 24 and later, including releases that ship without Corepack, and SHALL say when that step needs `sudo`. pnpm 12 SHALL NOT end an install with a package awaiting approval. A fresh install with only T3 Code SHALL start without errors, open setup by itself, raise no alert or card about tools that only some hosts have, and show no partial-coverage banner when the history reader is absent.

#### Scenario: Old Node.js
- **WHEN** the operator runs `pnpm start` on Node.js 22
- **THEN** the process exits with a message that Node.js 24 or newer is needed, and no stack trace

#### Scenario: Node.js without Corepack
- **WHEN** the operator follows the README's Quick Start on Node.js 26
- **THEN** pnpm installs, the workspace builds, and the app starts

#### Scenario: Node.js installed for the whole system
- **WHEN** Node.js came from the nodejs.org installer, a Linux package or a tarball under `/usr/local`, and the operator follows the README to install pnpm
- **THEN** the README's step names `sudo` for that case and pnpm installs, and with nvm, fnm, Volta or Homebrew the step runs without `sudo`

#### Scenario: Install on pnpm 12
- **WHEN** the operator runs `pnpm install` with pnpm 12
- **THEN** the install ends with no package awaiting approval

#### Scenario: Fresh machine
- **WHEN** the server starts with an empty home folder, a local T3 server and none of the kit's tools
- **THEN** it logs no error, setup opens by itself, the health checks mention none of the missing tools, and the history reader is never started

### Requirement: Setup Connects This Device
In a first run, continuing from the connect screen SHALL pair this device when T3 is found on it and it is not paired yet. If pairing fails, the screen SHALL say why, SHALL offer to try again, and SHALL let the operator continue without this device on the next press; a later visit to the screen SHALL pair again. A pairing that ends after the operator left the screen SHALL NOT move the flow. The import preview SHALL show a connected T3 with no threads as empty, and SHALL show the sample only when no T3 is connected. In a first run with nothing paired, the connect screen SHALL NOT read T3's threads, each pairing on it SHALL read them again, and moving from the connect screen to the preview with the step markers SHALL pair as continuing does. The preview SHALL wait briefly for a paired machine that is still connecting. While it still connects, the preview SHALL say so and show no threads, no sample and no counts, and SHALL read again while the preview is open, for one minute of waiting; then it SHALL say the threads have not arrived and offer to scan again. Leaving the preview SHALL stop those reads. The preview SHALL NOT show the sample once any machine is paired, however long that machine takes to answer, and no read SHALL return a cached sample after a pairing. A read that starts after a pairing or a change in Connections SHALL NOT join or reuse a scan that started before it. A machine turned off in Connections SHALL count as paired: the preview SHALL say it is turned off, list none of its threads and show no sample. When the history reader fails its check, the preview SHALL read the paired machines' lists instead. Setup SHALL read the machine list again while a machine is connecting, and SHALL NOT count a machine that is found but not paired, or not online, as live.

#### Scenario: Continue on a machine with T3
- **WHEN** the operator presses continue on the connect screen and T3 answers on this device
- **THEN** this device is paired before the import preview opens, and the preview reads its threads

#### Scenario: Connected T3 with no threads
- **WHEN** this device is paired and T3 has no threads
- **THEN** the import preview says T3 is connected and has no threads, and shows no sample workspaces

#### Scenario: Pairing fails, then T3 starts
- **WHEN** pairing this device fails because T3 is stopped, and the operator starts T3 and presses Try again
- **THEN** this device is paired and the import preview reads its threads

#### Scenario: Back while pairing
- **WHEN** the operator presses continue, then Back while this device is pairing, and the pairing then ends
- **THEN** the flow stays on the screen the operator went to

#### Scenario: Paired machine still connecting
- **WHEN** the import preview opens while a paired machine is still sending its threads
- **THEN** the preview says T3 is still sending its threads, shows no sample, and shows the threads once they arrive

#### Scenario: Machine that never finishes connecting
- **WHEN** a paired machine is still connecting a minute after the import preview opened
- **THEN** the preview stops reading, says the threads have not arrived yet, and offers Scan again

#### Scenario: Leaving the import preview
- **WHEN** the operator leaves the import preview while a paired machine is still connecting
- **THEN** setup reads nothing more until the operator comes back to the preview

#### Scenario: Slow first answer
- **WHEN** a paired machine's first thread list takes longer than the preview's own wait
- **THEN** every read, ordinary or forced, shows connecting or the live result, never the sample

#### Scenario: Ordinary read after a pairing
- **WHEN** a scan that started before a pairing is still waiting on the model list, and the preview asks again without forcing a new scan once the machine is online
- **THEN** the preview starts a new scan and shows the machine's threads, not the sample

#### Scenario: Machine turned off in Connections
- **WHEN** the only paired machine is turned off in Connections and the preview reads, ordinary or forced
- **THEN** the preview says the machine is turned off in Connections, lists no threads and shows no sample, and the pairing stays stored

#### Scenario: Reader that fails its check in setup
- **WHEN** the history reader fails its check and a paired machine has threads
- **THEN** the preview shows that machine's threads, not an empty T3

#### Scenario: T3 stopped on the connect screen
- **WHEN** T3 is found on this device but is not paired or not online
- **THEN** the setup map does not count it as live

#### Scenario: Fresh T3 paired during setup
- **WHEN** a first run pairs a T3 with no threads on the connect screen and the import preview opens
- **THEN** the preview shows T3 connected with no threads, not the sample

### Requirement: Times in the Viewer's Zone
The web app SHALL show clock times and day labels in the viewer's own time zone and SHALL NOT append a fixed zone name. Snoozing until tomorrow morning SHALL mean the viewer's own morning. Quiet hours saved without a zone SHALL use the server's own zone, and setup SHALL call it server time. Quiet hours an earlier build committed without a zone SHALL keep the hours they had in Pakistan time.

#### Scenario: Viewer outside Pakistan
- **WHEN** a viewer whose browser runs in another time zone opens a card due at a given instant
- **THEN** the due chip shows that instant in the viewer's zone, without `PKT`

#### Scenario: Upgrade with quiet hours
- **WHEN** a host whose earlier build committed quiet hours without a zone starts this version
- **THEN** the quiet hours keep the same Pakistan times

### Requirement: Guidance Without T3 Connect
When the server has no T3 Connect client ID, setup and the add-machine dialog SHALL say that sign-in is not set up on this server, SHALL NOT offer a sign-in action that fails, and SHALL point to This device and direct pairing. Address examples SHALL be ones the server accepts, such as https addresses.

#### Scenario: Setup without a client ID
- **WHEN** the operator reaches the connect screen on a server without a T3 Connect client ID
- **THEN** the screen explains that sign-in is off and offers This device and direct pairing, and no request fails
