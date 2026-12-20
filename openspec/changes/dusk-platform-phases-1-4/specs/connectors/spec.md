## Purpose
Brings trackers, mail and chat into the inbox with the operator's explicit consent, the least access each one needs, and a person's confirmation before anything reaches someone outside.

## ADDED Requirements

### Requirement: Consent Before Any Access
A connector SHALL start only after the operator selects it and agrees to the access it lists. The server SHALL NOT search the disk, browser profiles, shell settings or other applications' files for accounts or credentials.

#### Scenario: Opening the connectors screen
- **WHEN** the operator opens the connectors screen for the first time
- **THEN** it lists connectors T3 already offers and connectors that can be linked, and no file is opened to build that list

#### Scenario: Operator declines
- **WHEN** the operator closes the access prompt without agreeing
- **THEN** nothing is connected, stored or fetched for that connector

### Requirement: Reuse T3 Connections or Link with OAuth
Dusk SHALL offer connections that T3 already holds first, and SHALL otherwise link an account through the provider's own OAuth page. Credentials SHALL stay on the server and SHALL NOT appear in API responses, live events or logs.

#### Scenario: Connector already set up in T3
- **WHEN** T3 reports a working connection for a service
- **THEN** the operator can reuse it with one confirmation and no second sign-in

#### Scenario: Sign-in expires
- **WHEN** a connected account needs to sign in again
- **THEN** one sign-in card appears for that connector, and it closes once the account works again

### Requirement: Optional Import of an MCP Settings File
The operator MAY choose one MCP settings file to import. Dusk SHALL read only that file, SHALL list the servers it names for the operator to pick from, and SHALL NOT keep, show or log any secret value found in it.

#### Scenario: File contains tokens
- **WHEN** the chosen file has tokens in its environment or header settings
- **THEN** the list shows only server names and types, and the operator connects each chosen server through its own sign-in

### Requirement: Least Access per Connector
Each connector SHALL be limited to these actions: Linear and Plane read and triage issues; GitHub reads pull requests; Gmail saves drafts; Missive and WhatsApp send a reply only after the operator confirms that exact message. Dusk SHALL NOT send a message to another person without that confirmation.

#### Scenario: Gmail reply
- **WHEN** the operator approves an email reply
- **THEN** it is saved as a draft in Gmail and Dusk does not send it

#### Scenario: Missive or WhatsApp reply
- **WHEN** the operator completes the confirm gesture on a reply
- **THEN** exactly that message is sent once, and without the gesture nothing is sent

#### Scenario: Message edited after confirmation started
- **WHEN** the text changes before the confirm gesture completes
- **THEN** the send is refused and the operator confirms the new text

### Requirement: Clean Disconnection
Disconnecting a connector SHALL stop its sync, delete its stored credential and close its open alerts.

#### Scenario: Operator disconnects an account
- **WHEN** the operator disconnects a connector
- **THEN** its credential is deleted, no further request is made to that service, and its sign-in and fault cards close
