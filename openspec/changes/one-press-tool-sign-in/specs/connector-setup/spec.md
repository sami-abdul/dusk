## MODIFIED Requirements

### Requirement: Connect Methods in Order
Each service SHALL offer, in this order, the ways it can be connected on this host: a sign-in through the browser for Linear, Jira, Plane and GitLab, the GitHub CLI's sign-in for GitHub, a key already in Dusk's own settings file for Linear and Plane, an API key the user pastes for GitHub, GitLab, Linear, Plane, Jira, Missive and Slack, and the service's OAuth sign-in only when this install has its client ID. An install that has a client ID for one of the four tools SHALL use it for that tool's one sign-in button. Where a service has a sign-in, it SHALL be the main button of the panel, and the key form SHALL be behind "Use a key instead". A sign-in SHALL NOT be offered, and SHALL be refused, while a workspace picks the tool's issues by something a sign-in does not show: Linear's initiatives and Plane's modules. The panel SHALL then show the key form and say why in one line. No local stand-in SHALL be made for a tool that has a sign-in. A pasted key SHALL be checked with one read request to the service before it is stored, SHALL be stored encrypted like an OAuth token, and SHALL never be returned, logged or included in an error. A service with no way to connect on this install SHALL NOT be listed, unless a connection to it is already stored. A key in Dusk's own settings file SHALL count as a connection while Dusk reads with it. Addresses the user types SHALL use `https`, or `http` on a loopback address.

#### Scenario: Sign-in first
- **WHEN** the person opens the panel of Linear, Jira, Plane or GitLab
- **THEN** the sign-in is the first and main button, and the key form is behind "Use a key instead"

#### Scenario: Sign-in that could bring in nothing
- **WHEN** a workspace picks Linear issues by initiative and the person opens Linear's panel
- **THEN** there is no sign-in, the panel says that Dusk can read initiatives only with a key and shows the key form, and a key that Dusk reads with already stays in use

#### Scenario: Older way in
- **WHEN** a page asks for the older sign-in of Linear, Jira, Plane or GitLab on an install that has no client ID for it
- **THEN** the server refuses it and says where the tool is connected, and the account, its alert and its cards stay as they are

#### Scenario: Reuse the GitHub CLI
- **WHEN** the user connects GitHub with the GitHub CLI's sign-in
- **THEN** GitHub shows as connected with the CLI's login, and no token is stored

#### Scenario: Wrong key
- **WHEN** the service refuses a pasted key
- **THEN** nothing is stored, the service stays disconnected, and the message names the service without echoing the key

#### Scenario: Good key
- **WHEN** the service accepts a pasted key
- **THEN** the key is stored encrypted, the service shows as connected with the account the service reported, and health checks use the key from then on

#### Scenario: A key after a sign-in
- **WHEN** the person connects a tool with a key while a sign-in is stored
- **THEN** the key replaces the sign-in, and the old session is ended at the service
- **AND** when the service did not say that it ended it, the tool's row says so for a day and says what to do

#### Scenario: No method on this host
- **WHEN** a service has no sign-in and no key path, this install has no OAuth client ID for it, and no connection to it is stored
- **THEN** it is not on the list, also when an agent app uses it

#### Scenario: Settings file already in use
- **WHEN** `linear.env` holds a key and the person never disconnected Linear
- **THEN** Linear shows as connected with that file, before any scan

#### Scenario: Settings file after a Disconnect
- **WHEN** the person disconnects Linear and `linear.env` still holds a key
- **THEN** Linear shows as found with that file and connects again in one press, and the panel still offers the sign-in

#### Scenario: Another account than the one in the settings file
- **WHEN** `linear.env` holds a key and the person connects Linear with another key or a sign-in
- **THEN** Dusk reads with the account the person connected, the row names it, and the file is left as it was

#### Scenario: Disconnect
- **WHEN** the user disconnects a service connected by key or by the GitHub CLI
- **THEN** the stored key is wiped, nothing is sent to the provider, and the GitHub CLI's own sign-in is left as it was
