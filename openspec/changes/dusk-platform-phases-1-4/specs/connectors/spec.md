## Purpose
Brings trackers, mail and chat into the inbox with the operator's explicit consent, the least access each one needs, and a person's confirmation before anything reaches someone outside.

## ADDED Requirements

### Requirement: Consent Before Any Access
A connector SHALL start only after the operator selects it and agrees to the access it lists. The server SHALL NOT search the disk, browser profiles, shell settings or other applications' files for accounts or credentials, and SHALL NOT probe a connector that has no stored credential.

#### Scenario: Opening the connectors screen
- **WHEN** the operator opens the connectors screen for the first time
- **THEN** it lists connectors T3 already offers and connectors that can be linked, each with the access it asks for, and no file is opened to build that list

#### Scenario: Operator declines
- **WHEN** the operator closes the access prompt without agreeing
- **THEN** nothing is connected, stored or fetched for that connector

### Requirement: Three Ways to Connect
Dusk SHALL offer connections in this order. First, MCP servers that the paired T3 already holds, reused with one confirmation and no second sign-in. Second, accounts linked through the provider's own OAuth page with PKCE: S256 challenges, an exact redirect address, a sign-in state that expires and works once, and no scope beyond the catalog's list. Third, remote MCP servers the operator adds by address or imports from one settings file. Credentials SHALL stay on the server, encrypted at rest in a file only the service user can read, and SHALL NOT appear in API responses, live events or logs.

#### Scenario: Connector already set up in T3
- **WHEN** T3 reports a working MCP server for a service
- **THEN** the operator can reuse it with one confirmation and no second sign-in

#### Scenario: OAuth callback replayed
- **WHEN** an OAuth callback arrives with a state that was already used or has expired
- **THEN** it is refused and no token is stored

#### Scenario: Host without an OAuth client ID
- **WHEN** the operator links an account on a host that has no client ID for that connector
- **THEN** a local demo stand-in is linked that contacts no provider, and Connectors labels it as not linked for as long as it exists

#### Scenario: T3 cannot be reached
- **WHEN** the paired T3's interface does not answer
- **THEN** the list of reusable servers is empty, and the rest of the connectors screen keeps working

### Requirement: Safe Remote MCP Addresses
A remote MCP server SHALL be reachable only over HTTPS at a public address. Private network addresses, cloud metadata endpoints and addresses that carry credentials SHALL be refused. A localhost address SHALL be accepted only when the operator allows it for development.

#### Scenario: Metadata endpoint
- **WHEN** the operator adds a remote MCP server at a cloud metadata address
- **THEN** the server is refused and nothing is stored

### Requirement: Optional Import of an MCP Settings File
The operator MAY choose one MCP settings file to import. Dusk SHALL read only that file, SHALL list the servers it names for the operator to pick from, SHALL require the operator to confirm consent before importing, and SHALL NOT keep, show or log any secret value found in it.

#### Scenario: File contains tokens
- **WHEN** the chosen file has tokens in its environment, header or command settings, or in a server address
- **THEN** the list shows only server names and types with a count of removed secrets, and the operator connects each chosen server through its own sign-in

### Requirement: Least Access per Connector
A fixed catalog SHALL state each connector's scopes and send policy, and the server SHALL request no scope outside it. GitHub, GitLab, Linear, Plane and Jira SHALL be read only. Gmail, Missive, Slack, the WhatsApp bridge and Outlook or Zoho mail SHALL read and prepare drafts, and SHALL send only what a person confirms. Gmail replies SHALL be saved as drafts. Dusk SHALL NOT send a message to another person without that confirmation.

#### Scenario: Read-only connector asked to send
- **WHEN** a send is requested through a read-only connector
- **THEN** it is refused, whatever confirmation it carries

#### Scenario: Gmail reply
- **WHEN** the operator approves an email reply
- **THEN** it is saved as a draft in Gmail and Dusk does not send it

### Requirement: Confirmation Bound to the Exact Message
An outbound send SHALL be accepted only from an explicit human action, never from an agent, a schedule or a background job. It SHALL carry a single-use confirmation issued for that exact recipient, subject and body, which expires after five minutes.

#### Scenario: Missive or WhatsApp reply
- **WHEN** the operator completes the confirm gesture on a reply
- **THEN** exactly that message is sent once, and without the gesture nothing is sent

#### Scenario: Message edited after confirmation started
- **WHEN** the text changes before the confirm gesture completes
- **THEN** the send is refused and the operator confirms the new text

#### Scenario: Confirmation used twice
- **WHEN** a confirmation that has already been used is presented again
- **THEN** the send is refused

### Requirement: One Alert When a Sign-In Expires
When a linked account's token expires or is refused, Settings, Connectors SHALL show one sign-in alert for that connector however many checks fail, and SHALL close it once the account works again or is disconnected. While linked accounts do not feed the inbox, the alert SHALL NOT add a card to the inbox queue.

#### Scenario: Sign-in expires
- **WHEN** a connected account needs to sign in again
- **THEN** one sign-in alert appears for that connector in Connectors, and it closes once the account works again

### Requirement: Suggestions in Context
When an open card mentions a service whose connector is not connected, not reused from T3 and not already reporting health, the card SHALL show a small suggestion to connect it. The suggestion SHALL open Settings, Connectors. Dismissing it SHALL be stored on the server, so that connector is not suggested again.

#### Scenario: Card mentions an unconnected service
- **WHEN** the operator opens a card whose text mentions Gmail and Gmail is not connected
- **THEN** the card offers to connect Gmail, and choosing it opens Settings, Connectors

#### Scenario: Suggestion dismissed
- **WHEN** the operator dismisses the suggestion
- **THEN** it disappears at once, is not shown again after a reload, and returns only if saving the dismissal fails

### Requirement: Clean Disconnection
Disconnecting a connector SHALL delete its stored credential, even when the provider's revoke endpoint cannot be reached, stop its checks and close its open alerts.

#### Scenario: Operator disconnects an account
- **WHEN** the operator disconnects a connector
- **THEN** its credential is deleted, no further request is made to that service, and its sign-in alert closes
