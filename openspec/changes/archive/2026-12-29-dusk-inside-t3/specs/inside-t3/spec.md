## ADDED Requirements

### Requirement: Dusk in the window of T3's desktop app
Dusk SHALL let T3's desktop app, at `t3code://app`, show its page in a frame, and SHALL refuse a frame to every other address. The API SHALL stay out of every frame.

#### Scenario: The frame of T3
- **WHEN** T3's desktop app shows Dusk's page in a frame
- **THEN** the page loads and works, and hears of news without a reload

#### Scenario: The frame of anything else
- **WHEN** a page from `http`, `https`, `file` or another scheme puts Dusk in a frame
- **THEN** the browser shows nothing of Dusk in it

### Requirement: T3's interface with one more entry
`scripts/inside-t3.sh` SHALL put T3's own interface, with an entry in the sidebar that opens Dusk, into a folder of its own. It SHALL change nothing in T3's folders, ask for no password, replace a build only with a complete new one, and run once at a time in a folder. Where it builds on this computer, it SHALL build from the tag of the installed version in T3's public repository, say which commit that is, and give the build no more of the terminal than its folders, language, proxies and certificates.

#### Scenario: The first run
- **WHEN** a person runs the command on a computer with T3's desktop app
- **THEN** it puts the interface into its folder and says what to paste into T3

#### Scenario: After an update of T3
- **WHEN** the person runs it again
- **THEN** the new build takes the place of the old one in the same folder

#### Scenario: The build fails
- **WHEN** a build on this computer fails
- **THEN** the command says so and leaves the old build as it was

#### Scenario: Something of the person's in the folder
- **WHEN** the folder, also among the fetched builds, holds a file or a link that the command did not make, where a new build or taking it away would remove or follow it
- **THEN** the command names the first one and stops before anything is removed

#### Scenario: A run that was cut off
- **WHEN** a run ends at any point, also by a loss of power
- **THEN** a whole build, the one from before or the new one, is still on the disk, the next run first puts it and its receipt in their place, and nothing locks that run out
