## MODIFIED Requirements

### Requirement: Connect Methods in Order
Each service SHALL offer, in this order, the ways it can be connected on this host: a sign-in through the browser for Linear, Jira, Plane and GitLab, the GitHub CLI's sign-in for GitHub, a key already in Dusk's own settings file for Linear and Plane, an API key the user pastes for GitHub, GitLab, Linear, Plane, Jira, Missive and Slack, and the service's OAuth sign-in only when this install has its client ID. An install that has a client ID for one of the four tools SHALL use it for that tool's one sign-in button. Where a service has a sign-in, it SHALL be the main button of the panel, and the key form SHALL be behind "Use a key instead". A sign-in SHALL NOT be offered, and SHALL be refused, while a workspace picks the tool's issues by something a sign-in does not show: Linear's initiatives and Plane's modules. The panel SHALL then show the key form and say why in one line. A pasted key SHALL be checked with one read request to the service before it is stored, SHALL be stored encrypted like an OAuth token, and SHALL never be returned, logged or included in an error. A service with no way to connect on this install SHALL NOT be listed, unless a connection to it is already stored. A key in Dusk's own settings file SHALL count as a connection while Dusk reads with it. Addresses the user types SHALL use `https`, or `http` on a loopback address.

#### Scenario: Sign-in first
- **WHEN** the person opens the panel of Linear, Jira, Plane or GitLab
- **THEN** the sign-in is the first and main button, and the key form is behind "Use a key instead"

#### Scenario: Sign-in that could bring in nothing
- **WHEN** a workspace picks Linear issues by initiative and the person opens Linear's panel
- **THEN** there is no sign-in, the panel says that Dusk can read initiatives only with a key and shows the key form, and a key that Dusk reads with already stays in use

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

## ADDED Requirements

### Requirement: An Open List of Tools Stays True
While the list of tools is open, in setup or in Settings, its rows SHALL follow what Dusk last checked and read, with no need to load the page again: a sign-in that ran out, a tool that was connected or disconnected on another device, and what waits there. A page that nobody looks at SHALL ask for the list once somebody looks at it. No row SHALL go back to an older answer.

#### Scenario: A sign-in runs out while the list is open
- **WHEN** the list shows Linear as connected and Linear refuses to renew the session
- **THEN** the row says "Sign in again" by itself and no longer counts issues, and it stays in its place

#### Scenario: Connected on another device
- **WHEN** the list is open and the person finishes a sign-in in another browser
- **THEN** the row turns to connected by itself

#### Scenario: Nothing changes
- **WHEN** Dusk has checked nothing new
- **THEN** the page asks for nothing

### Requirement: Health Says What the Row of a Tool Says
While a tool cannot be read and the read has words of its own for that, Health SHALL say what the tool's row says, from the first failed read on. Where those words say to connect the tool with a key, Health SHALL have the button that leads to its row.

#### Scenario: An answer that cannot be read
- **WHEN** a signed-in Jira sends an answer that Dusk cannot read
- **THEN** its row and Health both say so and what to do if it stays, and Health has a button that opens Jira in Settings

### Requirement: Whose Items a Plane Key Brings
With a Plane key in the settings file, Dusk SHALL read the items of the person the settings name, by email or by name. When the settings name nobody, it SHALL ask Plane whose key it is and read that person's items. When the settings name somebody who is not in the Plane workspace, or a name that several people there have, or when they name nobody and Plane does not say whose key it is, the tool's row and Health SHALL say so and SHALL say what to add, in which file. They SHALL NOT say then that Dusk tries again by itself.

#### Scenario: Only a key
- **WHEN** `plane.env` holds a key and `workspaces.json` says nothing about the person
- **THEN** Plane's row counts the items assigned to the person whose key it is

#### Scenario: Nobody fits
- **WHEN** `workspaces.json` names somebody who is not in the Plane workspace
- **THEN** the row and Health say that nobody in Plane has that name or email, and to put the person's Plane email as `operatorEmail` into `workspaces.json` and to start Dusk again

#### Scenario: Plane is down
- **WHEN** the settings name nobody and Plane fails when it is asked whose key it is
- **THEN** the row says that Dusk could not read Plane just now and tries again by itself
