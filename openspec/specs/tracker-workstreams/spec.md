# tracker-workstreams Specification

## Purpose
Shows the pull requests that wait on the person in the Workstreams tab, also when GitHub is the only tool they have.

## Requirements

### Requirement: A Connected GitHub Account Fills Workstreams
With a GitHub account connected in Connectors, Workstreams SHALL list the open pull requests that wait on the person: those that ask for their review, directly or through a team, and their own that have changes requested, failing checks or a merge conflict, or are approved or ready to merge. One that names a listed issue SHALL appear under that issue. The others SHALL appear in the workstream their repository belongs to, or else in a row for the repository, in the workspace that claims it or in the one the person sends the account's items to. A pull request SHALL be listed once.

The tab SHALL ask the person to connect a tool only when neither a tracker nor a GitHub account is connected. When GitHub is the only connected tool, the rows SHALL start open.

#### Scenario: Only GitHub is connected
- **WHEN** a person without Linear or Plane connects GitHub, and a colleague has asked for their review
- **THEN** Workstreams shows the repository with that pull request and `Review by you`, and offers no tool to connect

#### Scenario: Nothing waits
- **WHEN** GitHub is the only connected tool, and no open pull request waits on the person
- **THEN** the tab says so, and says what would show up there

#### Scenario: It is someone else's turn
- **WHEN** the person's own pull request is a draft, waits only for another person's review, or had changes requested by someone who was asked again since
- **THEN** it is not listed for the GitHub account

#### Scenario: GitHub is disconnected
- **WHEN** the person disconnects GitHub while its pull requests are being read
- **THEN** its pull requests leave open windows at once, and the read that was under way asks GitHub nothing more and brings none back

#### Scenario: GitHub has not worked out yet what can be merged
- **WHEN** GitHub answers for one of the person's own pull requests that it does not know that yet
- **THEN** it is asked again a few seconds later, and one that was listed before does not leave the list meanwhile

### Requirement: Review State of Each Pull Request
An open pull request SHALL appear under each issue whose key is in its title, branch name or description. One that names no listed issue SHALL stand with the workstream its repository belongs to. Labels SHALL say where each pull request stands, and link to it: waiting on the operator's review, on a named reviewer or on a required review, changes requested, checks failing, approved, ready to merge, or only open. A draft SHALL say only that it is a draft. Descriptions, branch names and raw reviews SHALL NOT leave the server.

#### Scenario: Waiting on another reviewer
- **WHEN** a pull request that names an issue waits for a review by Morgan
- **THEN** the issue shows `PR open · Code review blocked on Morgan`

#### Scenario: Waiting on the operator
- **WHEN** a review is requested from the account signed in to `gh`, or from one of the operator's configured names
- **THEN** the pull request shows `PR open · Review by you`

#### Scenario: Two workspaces use the same issue key
- **WHEN** a pull request names a key that exists in two workspaces
- **THEN** it appears only in the workspace its repository belongs to

### Requirement: Workspaces Claim Their Work
A workspace MAY name the Plane projects and modules, the Linear teams, projects and initiatives, and the GitHub repositories and organizations that belong to it. An issue SHALL go to every workspace that names its project, module, team or initiative, and otherwise to the first workspace that uses its tracker and names none. Only trackers that a workspace uses SHALL be read.

#### Scenario: One workspace names a project
- **WHEN** one workspace names a Linear project and another uses Linear and names nothing
- **THEN** that project's issues appear in the first workspace and all other issues in the second

### Requirement: Read-Only and Lightly Cached
The server SHALL read the trackers and GitHub with read-only requests, SHALL keep each reading for two minutes, and SHALL share one reading between requests that arrive together. While a page is open, the server SHALL read them again on its own and SHALL tell the page what changed. A page that nobody looks at SHALL ask again once somebody does. `Check now` SHALL read the trackers at once. The endpoints SHALL be subject to the same access token and origin checks as the rest of the API.

#### Scenario: Several tabs are open
- **WHEN** several browser tabs ask for workstreams within two minutes
- **THEN** the trackers are read once

#### Scenario: Request without the access token
- **WHEN** the host requires a token and a request arrives without it
- **THEN** the request is refused and neither a tracker nor GitHub is contacted

### Requirement: A Failed Source Keeps Its Last Rows
When Plane, Linear or GitHub cannot be read, the tab SHALL keep that source's last results, SHALL name the source, and SHALL say that some results may be out of date. The other sources SHALL update as usual.

#### Scenario: Linear stops answering
- **WHEN** Linear fails after an earlier reading
- **THEN** its rows stay, Plane's rows are current, and a note names Linear

#### Scenario: Nothing is connected
- **WHEN** no workspace uses a tracker or no key is set, and no GitHub account is connected
- **THEN** the tab offers to connect a tool, and nothing is reported as a fault
