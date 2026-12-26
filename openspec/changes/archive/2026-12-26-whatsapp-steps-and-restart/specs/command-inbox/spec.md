## ADDED Requirements

### Requirement: Dusk Restarts Itself When Asked
`POST /api/restart` SHALL close the server in order and start it again in the same process with the same command and settings, in a terminal, under launchd and under systemd alike. `GET /api/restart` SHALL give an ID that changes with every start, whether Dusk can restart itself, and the command that starts it by hand. The page SHALL say that Dusk is restarting, SHALL wait for a new ID, and SHALL keep what was on it. When Dusk cannot restart itself or does not come back, the page SHALL give the command. No message on a screen SHALL ask a person to restart Dusk without that button or that command.

#### Scenario: Started in a terminal
- **WHEN** Dusk runs from `pnpm start` and the person presses Restart Dusk
- **THEN** it comes back in the same terminal, Ctrl+C still stops it, and the page carries on where it was

#### Scenario: Run by a service manager
- **WHEN** launchd or systemd runs Dusk and the person presses Restart Dusk
- **THEN** the process ID stays, and the service manager sees no exit

#### Scenario: The start file is gone
- **WHEN** the program that runs Dusk or its start file no longer exists, or a newer build is not finished
- **THEN** nothing is closed, and the page says what to run

#### Scenario: It does not come back
- **WHEN** no new start answers within 30 seconds
- **THEN** the page gives the command, keeps looking, and carries on when Dusk answers

#### Scenario: The press never arrived
- **WHEN** the same start still answers after 30 seconds
- **THEN** the page says that Dusk is still running and nothing was closed, and offers to try again

### Requirement: A Stop Ends Dusk
When Dusk is told to stop, it SHALL close in order and end, also while the system holds a file it was opening.

#### Scenario: macOS holds a file
- **WHEN** a file open is still held and the person presses Ctrl+C
- **THEN** Dusk ends within a few seconds

## MODIFIED Requirements

### Requirement: The Mac service script touches only its own job

`scripts/keep-running.sh` SHALL read which plist launchd loaded its label from before it stops a job, and SHALL refuse when that is not the plist it wrote. When launchd will not stop the job, it SHALL report a failure and keep the plist. After stopping its job it SHALL wait until launchd has let the label go, and when launchd is not ready to load the job it SHALL try again for up to 30 seconds before it reports what launchd said. On macOS and Linux, `install` SHALL NOT say that Dusk runs as the service while this copy still runs in a terminal, and SHALL say how to stop that one.

#### Scenario: Another job holds the label

- **WHEN** a job with the same label was loaded from another plist
- **THEN** install and uninstall leave it running and name its plist

#### Scenario: launchd refuses to stop the job

- **WHEN** uninstall runs and `launchctl bootout` fails
- **THEN** the script exits with an error and the plist stays in place

#### Scenario: Install right after a removal

- **WHEN** install runs while launchd still answers "Input/output error" for the label it just let go
- **THEN** the script tries again until the job is loaded, and exits without an error

#### Scenario: launchd never loads the job

- **WHEN** every try for 30 seconds fails
- **THEN** the script exits with an error, repeats what launchd said, and says to run install again

#### Scenario: Install while Dusk runs in a terminal

- **WHEN** install runs while this copy runs from `pnpm start` in a terminal
- **THEN** the script says that the service starts Dusk at login, and to press Ctrl+C in that terminal so the service takes over now
