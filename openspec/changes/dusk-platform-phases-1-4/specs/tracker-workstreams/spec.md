## Purpose
Shows the work the operator's issue trackers hold, with each issue's live status and the review state of its pull requests, so the Workstreams tab says what is moving and who it waits on.

## ADDED Requirements

### Requirement: Workstreams Come From the Trackers
The Workstreams tab SHALL list the work in Plane and Linear, with the open GitHub pull requests that go with it. A workstream SHALL be one Plane project or module, or one Linear project, team or initiative, or one repository whose pull requests wait on the operator (`openspec/changes/real-mac-check`). Its row SHALL show its name, its tracker, its context, how many issues it has in each status, and a summary of the reviews its pull requests wait for. The tab SHALL NOT read, count or link T3 threads.

#### Scenario: Operator opens the tab
- **WHEN** the operator opens Workstreams on a host that has Plane and Linear set up
- **THEN** each project or module is one row with its tracker, context and issue statuses, and no T3 thread appears

#### Scenario: Operator expands a row
- **WHEN** the operator presses a row
- **THEN** its issues appear with their key, title, priority, status in the tracker's own words and colour, assignee and last change, and each one links to its page in the tracker

#### Scenario: Pull requests with no clear workstream
- **WHEN** open pull requests belong to a workspace and cannot be matched to one of its workstreams
- **THEN** they appear together in that workspace's `Repository reviews` row

### Requirement: Review State of Each Pull Request
An open pull request SHALL appear under each issue whose key is in its title, branch name or description. One that names no listed issue SHALL appear under `Open PRs` in the workstream its repository belongs to. Labels SHALL say where each pull request stands, and link to it: waiting on the operator's review, on a named reviewer or on a required review, changes requested, checks failing, approved, ready to merge, or only open. A draft SHALL say only that it is a draft. Descriptions, branch names and raw reviews SHALL NOT leave the server.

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
The server SHALL read the trackers and GitHub with read-only requests, SHALL keep each reading for two minutes, and SHALL share one reading between requests that arrive together. The browser SHALL ask again every two minutes while the tab is in view, and when the operator comes back to the page. `Refresh` SHALL read the trackers at once. The endpoints SHALL be subject to the same access token and origin checks as the rest of the API.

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

### Requirement: Search and Filter Workstreams
The operator SHALL be able to search by workstream, context, issue, person, label, status and pull request, and to narrow the list to one tracker, to pull requests that wait for their review, or to ones that wait for someone else's. Finished issues SHALL be left out unless the operator includes them or one still has an open pull request.

#### Scenario: Issue closed before its pull request
- **WHEN** an issue is done in the tracker and its pull request is still open
- **THEN** the issue stays in the list with its review state

#### Scenario: Nothing matches
- **WHEN** a search or filter leaves no workstream
- **THEN** the tab says that none match and offers to clear the filters
