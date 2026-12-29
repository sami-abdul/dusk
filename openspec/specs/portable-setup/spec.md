# portable-setup Specification

## Purpose
Lets another person clone Dusk, start it on their own macOS or Linux machine and connect their own T3 Code, with no tool or folder that only the first host has.

## Requirements

### Requirement: Finding T3 Without Searching
The server SHALL find T3's data folder from `T3_DATA_DIR`, then the settings file, then `$T3CODE_HOME/userdata` when `T3CODE_HOME` is set, then the first of `~/.t3/userdata` and, on macOS, the T3 Code application support folders that holds one of T3's own files. It SHALL find the `t3` command from `T3_CLI_BIN`, then the settings file, then `PATH`, then T3's `bin` folder, the launchers T3 lists in `runtime/launchers`, a fixed list of install folders, and the running T3 server's binary, and without the first two it SHALL look the command up each time it uses it, so a command installed after startup is found without a restart. Every path SHALL be fixed or written by T3, and the server SHALL NOT search the disk. The history reader and the `t3` command SHALL use that folder: the server SHALL name it to them whenever it differs from the folder they pick on their own. Local pairing SHALL name the data folder to the `t3` command when the folder is named `userdata`, and SHALL say how to pair with a link from T3 when the folder has another name or the `t3` command is missing. When the folder has another name, the server SHALL NOT run the `t3` command or T3's MCP for replies, thread commands or sessions either, because the command would act on another T3.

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
`pnpm start` SHALL refuse to run on Node.js older than 24 with one plain message naming the version it needs, and the root package SHALL declare that version. pnpm 10, 11 and 12 SHALL install the workspace without stopping on a build script. The README SHALL need no pnpm. The page about building by hand SHALL give a pnpm install step that works on Node.js 24 and later, including releases that ship without Corepack, and needs no `sudo`. pnpm 12 SHALL NOT end an install with a package awaiting approval. A fresh install with only T3 Code SHALL start without errors, open setup by itself, raise no alert or card about tools that only some hosts have, and show no partial-coverage banner when the history reader is absent.

#### Scenario: Old Node.js
- **WHEN** the operator runs `pnpm start` on Node.js 22
- **THEN** the process exits with a message that Node.js 24 or newer is needed, and no stack trace

#### Scenario: Node.js without Corepack
- **WHEN** a person builds by hand on Node.js 26, as `docs/running.md` says
- **THEN** pnpm installs, the workspace builds, and the app starts

#### Scenario: Node.js installed for the whole system
- **WHEN** Node.js came from the nodejs.org installer, a Linux package or a tarball under `/usr/local`, and a person installs pnpm as `docs/running.md` says
- **THEN** pnpm installs under the operator's own home folder without `sudo`

#### Scenario: Install on pnpm 12
- **WHEN** the operator runs `pnpm install` with pnpm 12
- **THEN** the install ends with no package awaiting approval

#### Scenario: Fresh machine
- **WHEN** the server starts with an empty home folder, a local T3 server and none of the kit's tools
- **THEN** it logs no error, setup opens by itself, the health checks mention none of the missing tools, and the history reader is never started

### Requirement: Times in the Viewer's Zone
The web app SHALL show clock times and day labels in the viewer's own time zone and SHALL NOT append a fixed zone name. Snoozing until tomorrow morning SHALL mean the viewer's own morning. Quiet hours saved without a zone SHALL use the server's own zone, and setup SHALL call it server time. Quiet hours an earlier build committed without a zone SHALL keep the hours they had in Pakistan time.

#### Scenario: Viewer outside Pakistan
- **WHEN** a viewer whose browser runs in another time zone opens a card due at a given instant
- **THEN** the due chip shows that instant in the viewer's zone, without `PKT`

#### Scenario: Upgrade with quiet hours
- **WHEN** a host whose earlier build committed quiet hours without a zone starts this version
- **THEN** the quiet hours keep the same Pakistan times

### Requirement: Address Examples The Server Accepts
Address examples in setup and the add-machine dialog SHALL be ones the server accepts, such as https addresses.

#### Scenario: Example address
- **WHEN** the operator opens the add-machine dialog to pair with an address
- **THEN** the example address is an https address the server would accept

### Requirement: Setup Connects This Device And Reads Its Plans
In a first run, the connect screen's main button SHALL connect this device when T3 is found on it and it is not paired yet, together with the machines its T3 links to. If connecting fails, the screen SHALL stay, SHALL say why and SHALL offer to try again; only its separate button goes on without this device, and a later visit SHALL offer to connect it again. A connection that ends after the operator left the screen SHALL NOT move the flow. In a first run with nothing paired, the connect screen SHALL NOT read T3, connecting this device on it SHALL read its plans, and the marker of any later step SHALL connect as the main button does.

While this device still connects or is offline, the tidying step SHALL say so and SHALL read again by itself as long as it is open, for one minute of waiting; then what was read stands, and the operator can press Check again. Leaving the step SHALL stop those reads. The later screens SHALL go on asking how the machines stand. When this device connects by then, or again after it was away, its plans SHALL be read again, on whatever screen the operator is. Such a read SHALL keep what is on the screen while it runs and when it fails.

A scan SHALL wait briefly for a paired machine that is still connecting. It SHALL answer with the sample only while no machine is paired, however long a paired one takes to answer, and no read SHALL return a cached sample after a pairing. A read that starts after a pairing or a change in Connections SHALL NOT join or reuse a scan that started before it. A machine turned off in Connections SHALL count as paired, and the scan SHALL list none of its threads. When the history reader fails its check, the scan SHALL read the paired machines' lists instead. Setup SHALL read the machine list again while a machine is connecting, and SHALL NOT count a machine that is found but not paired, or not online, as live.

#### Scenario: Continue on a machine with T3
- **WHEN** the operator presses the main button of the connect screen and T3 answers on this device
- **THEN** this device is paired before the next step opens, and that step lists the plans of its T3

#### Scenario: Connected T3 with no threads
- **WHEN** a first run pairs a T3 with no threads on the connect screen
- **THEN** the tidying step lists its plans, and the step with the operator's workstreams says that there is nothing yet and shows no sample

#### Scenario: Pairing fails, then T3 starts
- **WHEN** pairing this device fails because T3 is stopped, and the operator starts T3 and presses Try again
- **THEN** this device is paired and the tidying step lists its plans

#### Scenario: Back while pairing
- **WHEN** the operator presses the main button, then Back while this device is pairing, and the pairing then ends
- **THEN** the flow stays on the screen the operator went to

#### Scenario: This device is still connecting
- **WHEN** the tidying step opens while this device is still connecting
- **THEN** the step says so and lists the plans once they arrive, without a press

#### Scenario: This device never finishes connecting
- **WHEN** this device is still connecting a minute after the tidying step opened
- **THEN** the step stops reading and leaves Check again to the operator

#### Scenario: This device wakes up later
- **WHEN** this device's T3 was away as the plans were read, and it connects while the operator is on a later screen
- **THEN** its plans are read again, and the screen the operator is on stays as it is

#### Scenario: Leaving the tidying step
- **WHEN** the operator goes to another screen while this device is still connecting
- **THEN** setup reads the plans no more until the operator comes back to the step or this device is connected

#### Scenario: Another machine is slow
- **WHEN** this device's plans are listed and another machine is still sending its threads
- **THEN** the tidying step reads nothing again for it

#### Scenario: Slow first answer
- **WHEN** a paired machine's first thread list takes longer than the scan's own wait
- **THEN** every read, ordinary or forced, says that the machine is still sending or gives the live result, never the sample

#### Scenario: Ordinary read after a pairing
- **WHEN** a scan that started before a pairing is still waiting on the model list, and setup reads again without forcing a new scan once the machine is online
- **THEN** a new scan starts, and its answer holds the machine and not the sample

#### Scenario: Machine turned off in Connections
- **WHEN** the only paired machine is turned off in Connections and setup reads, ordinary or forced
- **THEN** the answer lists the machine as turned off with no threads and holds no sample, and the pairing stays stored

#### Scenario: Reader that fails its check in setup
- **WHEN** the history reader fails its check and a paired machine has threads
- **THEN** the scan reads that machine's list, and its answer is not an empty T3

#### Scenario: T3 stopped on the connect screen
- **WHEN** T3 is found on this device but is not paired or not online
- **THEN** the setup map does not count it as live

### Requirement: The Oldest Node.js Can Do Everything
Everything Dusk does SHALL work with every Node.js that the README allows, the oldest one too. No statement to its database SHALL number its values, which Node.js takes only since 24.7, and a test of each push SHALL find one that does.

#### Scenario: Notifications on Node.js 24.0
- **WHEN** Dusk runs on Node.js 24.0.0 and a person turns notifications on in a browser
- **THEN** Dusk stores that browser and its alerts arrive there
