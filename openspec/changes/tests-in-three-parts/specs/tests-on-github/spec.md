## MODIFIED Requirements

### Requirement: Every Push Is Tested On GitHub
While the repository is public, each push to a branch, except one that would only repeat tests, SHALL run the type check, every test, the build, a start of the built app and the look at it in a browser on GitHub's Linux machines, with Node and pnpm versions the README names, and SHALL publish one commit status named `dusk/tests` on exactly the pushed commit. The server's tests SHALL run in three shares on machines of their own, and every test file SHALL be in exactly one of them.

#### Scenario: Everything passes
- **WHEN** a push passes the type check, every test, the build, the start and the look at the app in a browser
- **THEN** its commit has a green `dusk/tests` status within ten minutes of a machine being free

#### Scenario: A test fails
- **WHEN** a test fails twice, the second time with its file running alone
- **THEN** the commit has a red `dusk/tests` status, and the names of the failing tests are in a file a script can read

#### Scenario: The app fails in the browser
- **WHEN** the look at the built app in a browser fails twice
- **THEN** the commit has a red `dusk/tests` status that names the flow that failed, and a picture of the page at that moment is with the run's results

#### Scenario: The app does not start
- **WHEN** `pnpm start` ends by itself, does not answer within a minute or does not end with Ctrl+C
- **THEN** the commit has a red `dusk/tests` status that says which of them it was

#### Scenario: A screen is still loading
- **WHEN** the look at the app comes to a button that is not there yet
- **THEN** it waits for the button up to eight seconds, as a person would, before it counts as missing

#### Scenario: Something loads late above a button
- **WHEN** a part of the page that loads late moves a button while the look aims at it
- **THEN** it presses the button where it stands still, and nothing else

#### Scenario: A test passes on the second try
- **WHEN** a test file fails and then passes when it runs alone
- **THEN** the status is green and the answer names the tests that needed a second try

#### Scenario: A part never answers
- **WHEN** a machine is lost, a time limit is reached or a part writes no result
- **THEN** the status is red and says which part did not finish, and where other shares of a package have answered, which share is missing

#### Scenario: Some test files are slow
- **WHEN** a few test files take far longer than their size says
- **THEN** they are dealt out by the seconds they took on GitHub's machines, and the three slowest are in three different shares

#### Scenario: Only the failed job runs again
- **WHEN** somebody runs only the failed job of a run again, and it passes
- **THEN** the answer keeps the results of the other jobs from earlier attempts, uses only the newest attempt of the re-run job, and turns green
- **AND** when a re-run job writes fewer results, fails before writing any, or is cancelled, older results of that job never make the answer green

#### Scenario: A newer push
- **WHEN** a branch gets another push while its tests run
- **THEN** the older run is cancelled and publishes no pass
