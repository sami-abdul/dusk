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

### Requirement: Linked chat and mail
Dusk SHALL show recent Slack direct messages and mentions, Missive inbox email and unread Outlook mail that need a reply in Comms and Needs You. Both views SHALL point to the same inbound event. An incomplete read SHALL leave unseen conversations alone.

#### Scenario: An unanswered message appears twice
- **WHEN** two reads return the same message
- **THEN** one Comms row and one Needs You card point to it and the card opens that conversation

#### Scenario: Several Slack asks share a channel
- **WHEN** a newer mention or an unrelated post arrives
- **THEN** each unanswered mention stays open until the operator replies in its thread or directly to that person later in their one-to-one chat
- **AND** an unread part of a history page cannot clear a card

#### Scenario: A linked account responds slowly
- **WHEN** a linked reader is still waiting for a service
- **THEN** the fast T3 watcher can publish new asks
- **AND** a single deadline covers the account's reads and preserves its cards on timeout
- **AND** Slack reads use bounded concurrency and respect the service's retry delay

#### Scenario: Slack histories finish at different times
- **WHEN** one history stalls or a sender lookup hits a rate limit
- **THEN** Dusk keeps completed results and visits later conversations before retrying slow ones
- **AND** incomplete reads cannot settle unseen messages

#### Scenario: Slack asks and answers span several pages
- **WHEN** a mention or a direct answer falls behind newer posts
- **THEN** Dusk reads back to the previous visit in bounded batches and resumes unfinished pages
- **AND** a thread answer stays effective for earlier asks while later mentions in that thread remain open
- **AND** an edit that removes a mention clears its card

#### Scenario: Slack allows one history per window
- **WHEN** Slack rate limits some concurrent history requests
- **THEN** Dusk retries those conversations after the delay before starting untouched ones
- **AND** completed conversations wait until the next lap

#### Scenario: The next history page hits a rate limit
- **WHEN** Slack allows one history page per window and more messages remain
- **THEN** Dusk alternates the newest page with the next unread page after each retry delay
- **AND** reading older messages alone cannot clear an unseen ask or extend the initial three-page import

#### Scenario: A public thread mentions the operator only in a reply
- **WHEN** a post in a joined public channel has replies but the post does not mention the operator
- **THEN** Dusk checks the thread within its existing reply budget and shows unanswered mentions
- **AND** it uses the existing history permissions without searching the workspace
- **AND** fresh direct mentions and channels with tracked asks take priority over background checks
- **AND** Dusk revisits recent posts outside the current history page and checks open replies for edits and deletions

#### Scenario: Busy DMs use every Slack reply call
- **WHEN** a public channel has waited two visits for a background thread check
- **THEN** Dusk reserves one of the four reply calls for the longest waiting channel
- **AND** other calls keep checking direct mentions and tracked conversations

#### Scenario: Confirmed reply
- **WHEN** the user reviews a linked reply and completes the confirmation gesture
- **THEN** Slack posts a thread reply, Missive sends an email reply or Outlook saves a draft without sending it
- **AND** a successful send clears the ask in both views, while a saved Outlook draft keeps the ask open and prevents a duplicate draft

#### Scenario: The linked account or the message changes
- **WHEN** a user confirms a reply to a superseded message or a previous sign-in
- **THEN** Dusk refuses delivery and the user must review the current message again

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
When a linked account's token expires or is refused, Settings, Connectors SHALL show one sign-in alert for that connector however many checks fail, and Needs You SHALL show one sign-in card for it. Both SHALL close once the account works again or is disconnected.

#### Scenario: Sign-in expires
- **WHEN** a connected account needs to sign in again
- **THEN** one sign-in alert appears for that connector in Connectors and one sign-in card in Needs You, and both close once the account works again

#### Scenario: Service refuses the account during a read
- **WHEN** a linked service answers a read with 401 or 403
- **THEN** that account's existing cards stay as they were, the sign-in alert and card appear, and the account is not read again until it is connected again

#### Scenario: Account disconnected while its sign-in card is open
- **WHEN** the operator disconnects an account that is waiting for a new sign-in
- **THEN** its sign-in card closes on the next sync

### Requirement: Linked Accounts Feed Needs You
On each sync Dusk SHALL read every linked GitHub, GitLab, Linear, Plane and Jira account and SHALL show each item that waits on the operator as one Needs You card: review requests and assigned work on GitHub, pending to-dos on GitLab, and assigned issues that are due soon or high priority in Jira. Linear and Plane SHALL be read by the tracker collectors, which SHALL prefer a key in Dusk's settings files over a linked account. A GitHub account connected through the GitHub CLI SHALL be read through the CLI, so Dusk never holds its token. A card SHALL close when its item is gone from the service or the account is disconnected, and SHALL stay as it was when a read fails. A local demo connection SHALL NOT be read.

#### Scenario: Review requested on GitHub
- **WHEN** a linked GitHub account has a pull request waiting on the operator's review
- **THEN** one Needs You card names it and links to it, and the card closes once the request is gone

#### Scenario: Settings file present
- **WHEN** the host has a Linear key in its settings file and Linear is also linked in Connectors
- **THEN** the tracker collector reads with the settings-file key, and Linear's items are not read twice

#### Scenario: Plane linked on a new install
- **WHEN** a Plane key is linked in Connectors and no operator name or email is set
- **THEN** Dusk finds the user as the key's owner and reads that user's work items, while a key from a settings file keeps matching the configured operator

#### Scenario: Workstreams on a new install
- **WHEN** Linear or Plane is linked in Connectors and no settings file holds a key
- **THEN** Workstreams reads with the linked key, and a settings-file key still wins where one exists

#### Scenario: More items than one card list
- **WHEN** a linked account has more waiting items than Needs You shows
- **THEN** Dusk reads up to 300 of them for each list it searches, and a card closes only when its item is missing from that whole read

#### Scenario: GitHub CLI signed out
- **WHEN** the GitHub CLI behind a linked GitHub account is installed but signed out
- **THEN** the account asks for a new sign-in, not a repair of a server error

#### Scenario: Account changed during a read
- **WHEN** the operator disconnects a linked account, or links another, while a sync is reading the old one
- **THEN** nothing that read returned is kept: no card, message, health row or sign-in alert, and the new account is never marked as needing a sign-in because the old one was refused

#### Scenario: Account swapped in Workstreams
- **WHEN** a Linear or Plane account is disconnected, or another is linked, while Workstreams is reading the old one
- **THEN** Workstreams neither keeps nor returns the old account's rows, even to a request already waiting or when the new account's first read fails

#### Scenario: Key check overtaken
- **WHEN** a key check or GitHub CLI sign-in finishes after the operator disconnected the service or connected another account
- **THEN** the check saves nothing, and the account connected now keeps its key and name

#### Scenario: Settings-file read overtaken
- **WHEN** the operator disconnects a tracker read from its settings file while a sync is reading it
- **THEN** that read publishes no issue and no card

#### Scenario: T3 asks during slow account reads
- **WHEN** a full sync is waiting on a slow Linear, Plane or linked account read
- **THEN** a new T3 ask still reaches Needs You and sends its phone alert without waiting for that read

#### Scenario: Old tracker alert after an upgrade
- **WHEN** an older version left a Linear or Plane alert open for a refused linked key, and the linked account now has its sign-in card
- **THEN** the older alert closes, unless the tracker itself is broken in that pass

#### Scenario: Switching sites and back
- **WHEN** the operator closes a Jira or GitLab card on one site, reads another site in full, and switches back
- **THEN** the closed card stays closed

#### Scenario: Malformed tracker issue
- **WHEN** Linear returns an issue without a field the inbox stores, such as its last update time
- **THEN** that issue is skipped and the sync keeps the others, and an issue stored from an earlier read keeps its row and its card
- **AND** Health shows Linear as degraded while it keeps that row

#### Scenario: Malformed tracker issue without an id
- **WHEN** Linear returns an issue with no usable id
- **THEN** the read counts as incomplete, every stored row it does not replace keeps its row and its card, and Health shows Linear as degraded
- **AND** the next complete read settles the rows, so an issue that closed meanwhile closes and Health shows Linear as working
- **AND** when the answers stay incomplete past the failure window, the rows settle anyway, and a failed read in between does not restart that window

#### Scenario: Linked tracker key refused
- **WHEN** Linear or Plane refuses a key linked in Settings, Connectors
- **THEN** one sign-in card opens for that account, across every later pass, and it closes when a new key works

#### Scenario: Same key on two sites
- **WHEN** a Jira issue or GitLab to-do has the same key or id as one on another site
- **THEN** each has its own card, and a card the operator closed before this change stays closed for its own site only

#### Scenario: Read fails
- **WHEN** a linked service cannot be reached or answers with an error other than 401 or 403
- **THEN** its cards stay as they were and Health shows the account as degraded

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
