## ADDED Requirements

### Requirement: The command that starts Dusk works in every state
Where a page gives a command that starts Dusk, that command SHALL start it whether Dusk is only stopped, was taken out of the login, or was never put in, on Linux and on a Mac, from any folder. For a service that `scripts/keep-running.sh` wrote it SHALL be `keep-running.sh start` of that copy, with the name of the service when it has one of its own. For a Dusk that ran in a terminal it SHALL be `start.sh` of that copy. A service that somebody set up by hand SHALL keep the command of its service manager. A path in the home folder SHALL begin with `~`, and a path with a space or a quote SHALL work as it is shown.

#### Scenario: Stopped and taken out of the login
- **WHEN** a person stops Dusk with `keep-running.sh stop` and types the command that the open page then shows
- **THEN** Dusk runs again, starts at every login again, and the page goes on

#### Scenario: Never put in
- **WHEN** Dusk ran in a terminal, the terminal was closed, and the person types the command that the open page then shows
- **THEN** Dusk runs in that terminal, and the page goes on

#### Scenario: A service set up by hand
- **WHEN** the service that runs Dusk was not written by `keep-running.sh`
- **THEN** the page shows the restart command of systemd or launchd for that service, and nothing writes over its file

#### Scenario: Update from the page
- **WHEN** About or the WhatsApp page shows how to update Dusk
- **THEN** the command is `sh ~/dusk/scripts/update.sh` for a copy in that folder, and works in any folder
