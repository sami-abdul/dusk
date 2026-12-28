## ADDED Requirements

### Requirement: Dusk in the window of T3's desktop app
Dusk SHALL let T3's desktop app, at `t3code://app`, show its page in a frame, and SHALL refuse a frame to every other address. The API SHALL stay out of every frame. The checks of the address, of where a request comes from and of the sign-in SHALL stay as they are.

#### Scenario: The frame of T3
- **WHEN** T3's desktop app shows Dusk's page in a frame
- **THEN** the page loads and works, and hears of news without a reload

#### Scenario: The frame of anything else
- **WHEN** a page from `http`, `https`, `file` or another scheme puts Dusk in a frame
- **THEN** the browser shows nothing of Dusk in it

#### Scenario: A T3 thread
- **WHEN** a person presses a link to a T3 thread in that frame
- **THEN** T3 opens the thread in the same window

### Requirement: T3's interface with one more entry
`scripts/inside-t3.sh` SHALL build T3's own interface, from the tag of the installed version in T3's public repository, with an entry in the sidebar that opens Dusk. It SHALL say which commit it builds, keep everything in a folder of its own, change nothing in T3's folders and ask for no password. It SHALL replace a build only with a complete new one, run once at a time in a folder, and give the build no more of the terminal than its folders, language, proxies and certificates.

#### Scenario: The first run
- **WHEN** a person runs the command on a computer with T3's desktop app
- **THEN** it builds the interface and says what to paste into T3

#### Scenario: After an update of T3
- **WHEN** the person runs it again
- **THEN** the new build takes the place of the old one in the same folder

#### Scenario: The entry does not fit
- **WHEN** a version of T3 has changed where the entry goes, or the build fails
- **THEN** the command says so and leaves the old build as it was

#### Scenario: Something of the person's in the folder
- **WHEN** the folder holds a file or a link that the command did not make, where a new build would remove or follow it
- **THEN** the command names the first one and builds nothing

#### Scenario: A run that was cut off
- **WHEN** a run ends at any point, also by a loss of power
- **THEN** the next run first puts a whole build and its receipt in place, and nothing locks it out

#### Scenario: Dusk does not answer
- **WHEN** a person opens the entry and Dusk does not answer
- **THEN** the page says so, with a button to try again
