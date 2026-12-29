## ADDED Requirements

### Requirement: Set up from Dusk's settings
Settings SHALL have a part "Dusk in T3" that says what is true now and offers one step at a time. Only a page of Dusk's own on the computer that Dusk runs on SHALL start, change or end the set-up. The button SHALL run the same command as `scripts/inside-t3.sh`. The part SHALL say that this is unofficial. Without a set-up Dusk SHALL ask GitHub nothing about it.

#### Scenario: Set it up
- **WHEN** T3's desktop app is on this computer and the person presses "Set it up"
- **THEN** Settings shows how far the download is, and then the path to copy and the three steps in T3

#### Scenario: In use
- **WHEN** T3's window shows Dusk from that folder
- **THEN** Settings says so by itself, and for which version of T3

#### Scenario: Another device
- **WHEN** a phone or another computer asks to set it up, change it or take it away
- **THEN** Dusk refuses and changes nothing

#### Scenario: Dusk runs on another computer
- **WHEN** the person opens Settings from a computer that Dusk does not run on
- **THEN** it shows the one command for that computer and the address of this Dusk, and no button

#### Scenario: It cannot be fetched
- **WHEN** the network, GitHub or the disk fails
- **THEN** Settings says why and offers "Try again", and what was in place stays in place

#### Scenario: Take it away
- **WHEN** the person presses "Take it away"
- **THEN** Settings first asks for "View > Restore Bundled Frontend" in T3, and Dusk removes the folder once T3 no longer uses it, or on a second press where it cannot tell

#### Scenario: A file of the person's
- **WHEN** a file that Dusk did not make lies in its folder, also among the fetched builds
- **THEN** taking it away and the next build stop before anything is removed, and say which file it is

### Requirement: A ready build, checked before it is used
The command SHALL take the ready build for the exact version of T3 with the highest number. It SHALL check the size and the SHA-256 checksum, and SHALL unpack plain files and folders only, none outside the folder. It SHALL write `companion.json` with the address of this Dusk and a random word before the build goes in place. It SHALL build on this computer only with `--build`, or when there is no ready build and the person agrees. Dusk SHALL never give that word to a page.

#### Scenario: A bad archive
- **WHEN** an archive has another size or checksum, a link, a path outside the folder or no plain file `index.html`
- **THEN** the command says so, and the build that was in place stays

#### Scenario: Cut off anywhere
- **WHEN** a run ends in the middle, also by a loss of power
- **THEN** T3's folder holds the whole build from before or the whole new one

#### Scenario: A folder of the trial
- **WHEN** the folder was made with the command of the trial
- **THEN** the ready build takes the place of the one in it, at the same path

### Requirement: In step with T3
Dusk SHALL learn from T3's window which version runs and which was downloaded, and only believe a window that names the word of Dusk's own folder. It SHALL fetch the build for the next version ahead, unpack it and wait until it is on the disk, long before T3 needs it. It SHALL put another build in place only within 30 seconds after T3's window opened, by a look at the time right before the change, or when the person presses for it. Until there is a build for a version, the one before SHALL stay and Dusk SHALL look again by itself.

#### Scenario: T3 was updated
- **WHEN** T3 starts in a new version whose build was fetched ahead
- **THEN** the build goes in place at once, and T3's window loads it by itself

#### Scenario: Somebody works in T3
- **WHEN** a build arrives after T3's window has been open for longer
- **THEN** it waits for the next start of T3 or for a press in Settings

#### Scenario: A slow disk
- **WHEN** T3's window opened a moment ago and the build is not ready before the 30 seconds are over
- **THEN** nothing changes, Settings shows no error, and the build goes in place at the next start of T3

#### Scenario: No build yet
- **WHEN** T3 is newer than the newest build
- **THEN** Settings says that T3 goes on with the one before and that the new one comes by itself

#### Scenario: Two apps
- **WHEN** the stable and the nightly app of T3 are both on this computer, which share the chosen interface
- **THEN** one folder serves both, with the build for the one that opens
