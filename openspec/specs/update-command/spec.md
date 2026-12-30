# update-command Specification

## Purpose
What the commands to install, start, update, move, start over and remove do, and what they never touch.

## Requirements

### Requirement: One Command For Each Job
`scripts/install.sh`, `scripts/update.sh`, `scripts/move.sh`, `scripts/start-over.sh` and `scripts/remove.sh` SHALL each do one whole job on macOS and Linux, for a git checkout and for an unpacked archive, from any shell, also when the path of the folder holds a space. Each SHALL say what it will do before it changes anything and ask first. Without a terminal to ask in, it SHALL change nothing unless `--yes` is given.

#### Scenario: Update a checkout
- **WHEN** a person runs `scripts/update.sh` in a git checkout that is behind its remote, and agrees
- **THEN** the newest version runs, the checkout is at the newest commit, and the inbox and settings are as they were

#### Scenario: Update an unpacked archive
- **WHEN** a person runs `scripts/update.sh` in a folder unpacked from an archive, with or without the name of a newer archive
- **THEN** the newest version runs and the files in the folder are the new version's

#### Scenario: No terminal
- **WHEN** a command runs without a terminal and without `--yes`
- **THEN** it says what it would do, changes nothing and ends with an error code

#### Scenario: Already the newest
- **WHEN** nothing newer exists
- **THEN** `update.sh` says so and changes nothing

### Requirement: A Build Never Writes Where The Running Copy Reads
Every version these commands make SHALL be built in a folder of its own, and one atomic rename SHALL make it the version that runs. A build that fails or is interrupted SHALL leave the running version and its files untouched.

#### Scenario: The build fails
- **WHEN** the packages cannot be installed or the build fails during an update
- **THEN** Dusk keeps running the old version without a stop, the half-made folder is deleted, and the command says what failed

#### Scenario: Power cut at any moment
- **WHEN** the command is killed at any step
- **THEN** the next start runs a complete version with its inbox, and running the command again finishes or repeats the job

### Requirement: Goes Back By Itself
Before it stops the running version, `update.sh` SHALL load the new one and let it open a copy of the inbox. After the switch it SHALL check that the health answer and the page come from the new build. When they do not, it SHALL put the old version and the inbox as it was before the switch back, start it, and say so. `update.sh --back` SHALL do the same on request. When the version before does not start any more, the one that was left SHALL run again with the inbox it had.

#### Scenario: The new version does not start
- **WHEN** the new version ends or does not answer after the switch
- **THEN** the old version runs again with the inbox it had, and the command shows the last lines of the log and ends with an error code

#### Scenario: The new version cannot open the inbox
- **WHEN** the new version fails on the copy of the inbox
- **THEN** the old version is never stopped

### Requirement: Works However Dusk Runs
An update SHALL work while Dusk runs under launchd, under systemd, or in a terminal through `pnpm start`, and SHALL leave it running the same way. A login service that starts Dusk again and again, because it ends each time, SHALL count as running. When Dusk does not run, the update SHALL not start it, and SHALL say how to start it in the terminal and, where the computer can do that, at every login. When Dusk runs in a way the command cannot stop and start, it SHALL say what to do and change nothing. A restart asked for on the page SHALL start the version in place.

#### Scenario: Running in a terminal
- **WHEN** Dusk runs through `pnpm start` in one terminal and `update.sh` runs in another
- **THEN** the first terminal goes on with the new version, or with the old one when the new one fails

#### Scenario: A service set up by hand
- **WHEN** a user service that `keep-running.sh` did not write runs Dusk from this folder
- **THEN** the update stops and starts that service and does not change its file

#### Scenario: A service that cannot start Dusk any more
- **WHEN** the Node.js that a login service names is gone, and a person runs `install.sh` again
- **THEN** the service starts Dusk again with the Node.js found now

#### Scenario: Restarted from the page after an update
- **WHEN** a person presses Restart on the page of a version that an update has put in place
- **THEN** that version starts again, and a newer one when an update has been made since

### Requirement: Files Changed By Hand Are Never Lost
`update.sh` SHALL stop before it changes anything when files that came with Dusk were changed, and SHALL name them. For a checkout it SHALL also stop when the branch has commits of its own or follows no remote. Files the person added SHALL be left alone.

#### Scenario: A changed file
- **WHEN** a file that came with Dusk was edited
- **THEN** the command names it, changes nothing, and says how to go on

#### Scenario: Setting changes aside
- **WHEN** the person runs the command again with `--set-aside`
- **THEN** the changed files are copied to `backups/` and the update goes on

#### Scenario: A copy that cannot tell what it came with
- **WHEN** a copy is from before archives said their version, and the update brings it along
- **THEN** all files that could be Dusk's are copied to `backups/` first, and the update says so

### Requirement: A Copy Is Kept
Before an update switches versions, and before the inbox is replaced or removed, the commands SHALL copy the whole inbox and the settings files to a folder only the person can read, and SHALL say where it is. Copies made for updates SHALL be limited to the newest three. `start-over.sh` SHALL begin with an empty inbox, or with the one in a kept copy. When Dusk does not answer with it, the inbox from before SHALL come back. It SHALL refuse a copy that a newer version used. The settings of a copy SHALL come back only on a computer that has none.

#### Scenario: Begin again
- **WHEN** a person runs `start-over.sh` and agrees
- **THEN** Dusk runs with an empty inbox, the settings are unchanged, and the old inbox is in `backups/`

#### Scenario: Take an old inbox back
- **WHEN** a person runs `start-over.sh --with <copy>`
- **THEN** Dusk runs with the inbox of that copy, and the inbox it had is kept too

#### Scenario: A damaged inbox
- **WHEN** the inbox is damaged, so a login service starts Dusk again and again, and the person runs `start-over.sh`
- **THEN** Dusk runs with an empty inbox, and the damaged one is in `backups/`

### Requirement: The Address For Other Devices
`address.sh <address>` SHALL keep the address at which a phone or another computer opens Dusk in the settings, with everything else in them as it was, and SHALL start Dusk again in the way it runs. It SHALL take an address with or without `https://` and with a page after it. For anything a browser cannot open it SHALL change nothing, and say what an address looks like.

#### Scenario: Tailscale's address
- **WHEN** a person runs `address.sh` with the address that Tailscale printed
- **THEN** Dusk answers a browser that opens it under that name, and its other settings are as they were

#### Scenario: An address on the network while Dusk listens only here
- **WHEN** they name the server's own port at this computer's address on the network, and Dusk listens only on 127.0.0.1
- **THEN** the address is saved, and the command says that no other device can open it and which page says how to change that

#### Scenario: Not an address
- **WHEN** what they typed is no web address
- **THEN** nothing is changed, and one line shows an example

### Requirement: Moving
`move.sh <folder>` SHALL move Dusk with its inbox to another folder on the same computer, let a service that `keep-running.sh` wrote start it from there, and put it back when it does not answer from the new place. To another disk it SHALL copy the folder, and delete the old one only when Dusk answers from the new one. It SHALL refuse, before it changes anything, a folder that exists, one inside the folder that moves, one where the system lets no login service work, and a copy that a service made by hand starts.

#### Scenario: Move
- **WHEN** a person moves Dusk to a folder that does not exist yet, and agrees
- **THEN** Dusk runs from the new folder with the same inbox, and the old folder is gone

#### Scenario: It does not work there
- **WHEN** Dusk does not answer from the new folder
- **THEN** it runs from the old one again, nothing is left in the new place, and the command shows the last lines of the log

### Requirement: Removing Deletes Only What Belongs To Dusk
`remove.sh` SHALL stop Dusk, remove its service and log, and delete its versions, inbox, settings and the files that came with it. Before that it SHALL copy the inbox, the settings, the files the person changed and the older copies to one folder in the home folder, which only they can read, unless they ask for no copy with `--keep-nothing`. Enter at its question SHALL mean no. It SHALL NOT delete a file it does not know, a checkout with work that is not on the remote, or a service it did not write, and SHALL say what it left and what only the person can remove. When something cannot be deleted, it SHALL delete the rest, and name what is left with the reason.

#### Scenario: Remove
- **WHEN** a person removes Dusk from a folder that holds only Dusk
- **THEN** no file, service or process of Dusk is left on the computer except the copy of what is theirs

#### Scenario: Something cannot be deleted
- **WHEN** another user owns a folder in the one that Dusk is removed from
- **THEN** everything else of Dusk is gone, the copy is made, and the command names the files in that folder

#### Scenario: Coming back
- **WHEN** a person installs Dusk again and runs `start-over.sh --with` the folder that the removal made
- **THEN** Dusk runs with the inbox and the settings from before

#### Scenario: Work that is nowhere else
- **WHEN** a checkout holds a commit, a change or a new file that no other computer has
- **THEN** the code stays, everything else of Dusk is gone, and the command names the reason

#### Scenario: The folder holds other files
- **WHEN** the archive was unpacked into a folder with other files
- **THEN** those files are still there and the command names the folder

### Requirement: One Clear Line For A Known Fault
Starting, building and the commands above SHALL answer each of these with one line that says what is wrong and what to do: Node.js missing, too old or not able to start, pnpm too old, packages not installed, no build, a port in use, by Dusk or by another program, an address that needs a token, an unsupported system, no room or no right to write, and no internet. A missing pnpm SHALL not stop a command. T3 missing SHALL not stop Dusk, and the start line SHALL say so.

#### Scenario: Node.js that does not start
- **WHEN** a person types one of the commands, and the Node.js of their terminal is there and ends with an error, as Node.js 26 does on an Ubuntu without `libatomic1`
- **THEN** the command changes nothing, and shows the first line of that error and the one command that helps on that system, or how to tell that Node.js works again

#### Scenario: A command to type again
- **WHEN** a command stops until something is put right, such as Node.js or the internet connection, and a person puts it right and opens a new terminal
- **THEN** the line the command printed, with its folder and the options they typed, does in any folder what they first asked for

#### Scenario: The Node.js of the login service does not start any more
- **WHEN** the Node.js that the login service starts with is gone or no longer starts, and a person types `keep-running.sh status`
- **THEN** it says so and names the command that sets the service up again

#### Scenario: Port taken before an install
- **WHEN** another program has the port and a person runs `install.sh`
- **THEN** it says so before it builds, names a free port, and `--port` keeps that one in the settings

#### Scenario: Installed in another folder
- **WHEN** a person runs `install.sh` in a second folder while the login service starts Dusk from the first
- **THEN** it names the first folder and the command that brings that copy to the version in this one

#### Scenario: Another copy has the port
- **WHEN** Dusk runs from one folder, and a person installs a copy in another folder with the same port, sets up its login service, or moves a copy that has one
- **THEN** it names the first folder and how to stop that copy, and changes nothing

#### Scenario: Port in use by Dusk
- **WHEN** `pnpm start` runs while Dusk already answers on that port
- **THEN** the line says Dusk is already running and at which address

#### Scenario: No build
- **WHEN** `pnpm start` runs before anything was built
- **THEN** the line names the command to run, with no stack trace

### Requirement: Starting In A Terminal
`scripts/start.sh` and `pnpm start` SHALL run the version that install, update or a build by hand put in place last, until the person stops it, and SHALL end with the server's own code. A stop SHALL end the server after ten seconds even when closing never finishes. While an update holds it, the terminal SHALL wait and then go on with the version the update asks for. When the update itself is gone, it SHALL start what is in place.

#### Scenario: The update is cut off
- **WHEN** an update that stopped Dusk in a terminal is killed before it starts the next version
- **THEN** the terminal starts the version in place by itself

#### Scenario: Closing never finishes
- **WHEN** a person presses Ctrl+C and something the server waits for never ends
- **THEN** the server says so and ends after ten seconds, and the inbox is whole

### Requirement: Changes Are Real And Have Names
The install command, the update command and About SHALL say that a version has changes only when a file that came with it is gone or does not hold what it came with, and SHALL name the first three such files and count the others. These SHALL be the files that an update would stop at. A file that was only saved again, moved or copied with the same contents SHALL NOT count, and neither SHALL one that a person added. When the original cannot be fetched, and for a build by hand, which fetches nothing, the time of the files SHALL decide. Where nothing can tell, the commands SHALL say nothing of changes. What is installed SHALL be what the command looked at before it asked.

#### Scenario: Nobody touched it
- **WHEN** a person installs or updates from an archive that nobody changed
- **THEN** neither the command nor About speaks of changes, and the version has its plain name

#### Scenario: A changed file
- **WHEN** a person edits a file that came with the archive and installs that copy
- **THEN** the command and About name that file

#### Scenario: Put back as it came
- **WHEN** a person puts a changed file back as it came, edits another one and installs again
- **THEN** the command and About name only the other one

#### Scenario: Gone from a checkout
- **WHEN** a file that git follows is gone from a checkout, and a person installs it
- **THEN** the command and About name that file, and the next update brings it back, also with the same version

#### Scenario: Saved while the command asks
- **WHEN** a person saves a file after the command has looked at it
- **THEN** the command stops before it builds anything, and says to run it again

#### Scenario: A copy that lost the times of its files
- **WHEN** a person copies the folder in a way that gives every file a new time, edits one of them and installs that copy
- **THEN** the command fetches the original, and names only that file

#### Scenario: Only saved again
- **WHEN** a file has another time and the same contents
- **THEN** it does not count as changed

### Requirement: The Update Says What Is New
Before it asks, `update.sh` SHALL say what changed since the version in place, in at most four lines, the newest first, for a git checkout and for an unpacked archive. The words SHALL be the titles of the changes, without their numbers. When there are more, it SHALL give the address where all of them are listed. When nobody answers there, it SHALL give that address alone and go on.

#### Scenario: A copy from an archive
- **WHEN** a person updates a copy that was unpacked from an archive, and six changes came since
- **THEN** the command shows the four newest and the address of the whole list

#### Scenario: GitHub does not answer
- **WHEN** the list cannot be fetched
- **THEN** the command gives its address, and the update goes on

### Requirement: What A Build Fetches Goes With Dusk
What Dusk fetches for its builds SHALL lie in its own folder: the packages, what the registry says about them, and a pnpm when this computer has none that is new enough. It SHALL stay there when an old version is deleted, so the next update fetches only what changed. A removal SHALL take all of it along, and the install SHALL NOT say that something of it stays outside.

A copy whose packages lie outside already, because an earlier version or a build by hand put them there, SHALL go on with that folder. Its removal SHALL leave it, name it, name the pnpm that npm fetched for that copy too, and say that it cannot tell whether other projects use them. It SHALL give the size of these folders, but not when the builds use a pnpm of the person's own, because most of it can be theirs then. A folder of another program that cannot be read SHALL NOT end a removal.

#### Scenario: A computer without pnpm
- **WHEN** a person without pnpm installs Dusk, updates it and removes it
- **THEN** their home folder holds nothing of pnpm or npm that was not there before, and the removal names no packages

#### Scenario: A computer with pnpm
- **WHEN** a person whose own pnpm is version 10 or newer installs Dusk, updates it and removes it
- **THEN** the folders in which that pnpm keeps things for every project hold no more than before

#### Scenario: An update
- **WHEN** an update or an install deletes the versions that are no longer needed
- **THEN** the packages that were fetched stay for the next build

#### Scenario: A copy from before
- **WHEN** a version in the folder of Dusk was installed from a folder of pnpm outside it
- **THEN** the next build uses that folder too, and the removal names it and says that Dusk cannot tell whether other projects use it

#### Scenario: A copy that moved
- **WHEN** Dusk was moved, and the versions in it still name the packages in its old folder
- **THEN** the next build keeps its packages in the new folder

### Requirement: Removal names the interface in T3
Removal SHALL leave the interface folder alone and name it only when the default folder carries the marker that Dusk wrote.

#### Scenario: Dusk in T3
- **WHEN** the person removes Dusk with that folder in place
- **THEN** the final list tells them to choose View > Restore Bundled Frontend on this computer before deleting the folder
