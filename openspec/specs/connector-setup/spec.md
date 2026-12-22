# connector-setup Specification

## Purpose
Lets someone who sets Dusk up on their own machine connect their tools during setup, reusing what the machine already has, without registering an app and without Dusk reading a secret from another app.

## Requirements

### Requirement: Machine Check the User Starts
Dusk SHALL look for existing sign-ins only when the user starts the check, and SHALL show what the check reads before it runs. The check SHALL read only: the GitHub CLI's sign-in status, the MCP servers this device's paired T3 lists from the user's agent apps, the MCP settings files of Claude Code, Codex, Cursor and Claude Desktop at fixed paths, and whether Dusk's own Linear and Plane settings files hold a key. It SHALL NOT list folders or open any other file. It SHALL keep only names, account logins and the service each entry points at, SHALL NOT read the GitHub CLI's token, and SHALL NOT read, keep, return or log any value from an MCP entry's environment, headers or secret-looking arguments. The result SHALL be kept in memory only.

#### Scenario: Request without consent
- **WHEN** the check is requested without the user's consent flag
- **THEN** it is refused and nothing is read

#### Scenario: Plan before the check
- **WHEN** step 4 opens
- **THEN** it lists what the check would read, and no file is opened and no command is run

#### Scenario: MCP entry with a token
- **WHEN** an agent app's MCP entry for Linear carries a token in its environment
- **THEN** the finding says the agent uses Linear, and the token appears nowhere in the response, the logs or the database

#### Scenario: GitHub CLI signed in
- **WHEN** `gh auth status` shows a login
- **THEN** the finding holds that login and no token

#### Scenario: Dusk cannot ask T3
- **WHEN** this device is not paired with T3 or T3 is offline
- **THEN** the check says Dusk could not ask T3 and why, and the other sources still run

#### Scenario: Missing tools
- **WHEN** a host has no `gh` command and none of the agent app files
- **THEN** those sources report nothing found, with no error

### Requirement: Connect Methods in Order
Each service SHALL offer, in this order, the ways it can be connected on this host: the GitHub CLI's sign-in for GitHub, a key already in Dusk's own settings file for Linear and Plane, an API key the user pastes for GitHub, GitLab, Linear, Plane, Jira, Missive and Slack, and the service's OAuth sign-in only when this install has its client ID. A pasted key SHALL be checked with one read request to the service before it is stored, SHALL be stored encrypted like an OAuth token, and SHALL never be returned, logged or included in an error. A service with no available method SHALL say so plainly. Addresses the user types SHALL use `https`, or `http` on a loopback address.

#### Scenario: Reuse the GitHub CLI
- **WHEN** the user connects GitHub with the GitHub CLI's sign-in
- **THEN** GitHub shows as connected with the CLI's login, and no token is stored

#### Scenario: Wrong key
- **WHEN** the service refuses a pasted key
- **THEN** nothing is stored, the service stays disconnected, and the message names the service without echoing the key

#### Scenario: Good key
- **WHEN** the service accepts a pasted key
- **THEN** the key is stored encrypted, the service shows as connected with the account the service reported, and health checks use the key from then on

#### Scenario: No method on this host
- **WHEN** a service has no key path and this install has no OAuth client ID for it
- **THEN** its row says sign-in is not available yet and offers no action

#### Scenario: Disconnect
- **WHEN** the user disconnects a service connected by key or by the GitHub CLI
- **THEN** the stored key is wiped, nothing is sent to the provider, and the GitHub CLI's own sign-in is left as it was

### Requirement: Health of Key and CLI Connections
Health checks and sign-in alerts SHALL cover services connected by key, by the GitHub CLI and by settings file. A refused key or a signed-out GitHub CLI SHALL raise the same single sign-in alert in Needs You as an expired OAuth session.

#### Scenario: GitHub CLI signed out
- **WHEN** GitHub was connected through the GitHub CLI and `gh auth status` no longer shows a login
- **THEN** one sign-in alert for GitHub appears in Needs You
