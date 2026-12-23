## MODIFIED Requirements

### Requirement: Connect Methods in Order
Each service SHALL offer, in this order, the ways it can be connected on this host: a sign-in through the browser for Linear, Jira, Plane and GitLab, the GitHub CLI's sign-in for GitHub, a key already in Dusk's own settings file for Linear and Plane, an API key the user pastes for GitHub, GitLab, Linear, Plane, Jira, Missive and Slack, and the service's OAuth sign-in only when this install has its client ID. An install that has a client ID for one of the four tools SHALL use it for that tool's one sign-in button. A pasted key SHALL be checked with one read request to the service before it is stored, SHALL be stored encrypted like an OAuth token, and SHALL never be returned, logged or included in an error. A service with no available method SHALL say so plainly. Addresses the user types SHALL use `https`, or `http` on a loopback address.

#### Scenario: Sign-in first
- **WHEN** the person opens the panel of Linear, Jira, Plane or GitLab
- **THEN** the sign-in is the first and main button, and the key form is behind "Use a key instead"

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

#### Scenario: No method on this host
- **WHEN** a service has no key path and this install has no OAuth client ID for it
- **THEN** its row says sign-in is not available yet and offers no action

#### Scenario: Disconnect
- **WHEN** the user disconnects a service connected by key or by the GitHub CLI
- **THEN** the stored key is wiped, nothing is sent to the provider, and the GitHub CLI's own sign-in is left as it was
