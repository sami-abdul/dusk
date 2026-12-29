# connector-setup Specification

## Purpose
Lets someone who sets Dusk up on their own machine connect their tools during setup, reusing what the machine already has, without registering an app and without Dusk reading a secret from another app.

## Requirements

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

### Requirement: Health of Key and CLI Connections
Health checks and sign-in alerts SHALL cover services connected by key, by the GitHub CLI and by settings file. A refused key, a signed-out GitHub CLI or a GitHub CLI sign-in that GitHub refuses SHALL raise the same single sign-in alert in Needs You as an expired OAuth session. The check of the GitHub CLI SHALL ask GitHub with the account Dusk reads with.

#### Scenario: GitHub CLI signed out
- **WHEN** GitHub was connected through the GitHub CLI, and the CLI is signed out or GitHub refuses its token
- **THEN** one sign-in alert for GitHub appears in Needs You

#### Scenario: The connection is checked
- **WHEN** the person has the connection checked after one of the two happened
- **THEN** the alert says which of them it was and what to do

#### Scenario: GitHub cannot be asked
- **WHEN** that check cannot reach GitHub, or the CLI cannot read its own token
- **THEN** no alert appears and the connection stays as it was

### Requirement: Scan for Tools on This Computer
Dusk SHALL look for tools on the computer it runs on only after the person said yes. The tools step and Settings, Connectors SHALL ask with one button and one line that says what the scan looks at and that nothing leaves the computer. Dusk SHALL keep the yes across restarts and SHALL NOT ask again. After the yes, the scan SHALL run when the person opens the tools step or Settings, Connectors, unless Dusk looked in the last five minutes, and when the person presses "Scan again". It SHALL NOT scan at start-up, in the background or from another screen. The scan SHALL read only the account the GitHub CLI's own settings name and the MCP settings files of Claude Code, Codex, Cursor and Claude Desktop at fixed paths. It SHALL send nothing to any service, SHALL NOT ask T3 which tools the agents use, and SHALL NOT list folders or open any other file. It SHALL keep only names, account logins and the service each entry points at, SHALL NOT read the GitHub CLI's token, and SHALL NOT read, keep, return or log any value from an entry's environment, headers or secret-looking arguments. What it found SHALL be kept in memory only.

#### Scenario: Before the yes
- **WHEN** the person opens the tools step and never said yes to the scan
- **THEN** the list of tools shows, the step asks with one button and says what Dusk would look at, no file of another app is opened, and the GitHub CLI is not run

#### Scenario: The yes
- **WHEN** the person presses the button
- **THEN** the scan runs, and what it found shows by name next to the list and in the rows, with nothing more to confirm

#### Scenario: After the yes
- **WHEN** the person opens the tools step or Settings, Connectors later, also after Dusk restarted
- **THEN** the scan runs by itself, and nothing asks again

#### Scenario: Scan again
- **WHEN** the person presses "Scan again"
- **THEN** the same places are read again and the list shows the new result

#### Scenario: Dusk starts
- **WHEN** Dusk starts and nobody opens the tools step or Settings, Connectors
- **THEN** no file of another app is opened and the GitHub CLI is not run for the scan

#### Scenario: Request before the yes
- **WHEN** the scan is requested without the person's yes, and none is stored
- **THEN** it is refused and nothing is read

#### Scenario: MCP entry with a token
- **WHEN** an agent app's MCP entry for Linear carries a token in its environment
- **THEN** the finding says the app uses Linear, and the token appears nowhere in the response, the logs or the database

#### Scenario: GitHub CLI signed in
- **WHEN** the GitHub CLI's settings name a login for github.com
- **THEN** the finding holds that login and no token, and GitHub was not asked

#### Scenario: GitHub CLI with a token from the environment
- **WHEN** the GitHub CLI takes its token from `GH_TOKEN` or `GITHUB_TOKEN`
- **THEN** the finding says that it is signed in with a token, and the row names the account once it is connected

#### Scenario: Something could not be read
- **WHEN** the GitHub CLI does not answer or an app's settings file is not valid
- **THEN** the step says which one could not be read, and the other findings still show

#### Scenario: Missing tools
- **WHEN** a host has no `gh` command and none of the agent app files
- **THEN** the step says that nothing was found, with no error

#### Scenario: Nothing about T3
- **WHEN** T3 is not paired, is offline or refuses a request
- **THEN** no row of the tools step mentions it

### Requirement: One State for Each Tool
Every listed tool SHALL be in exactly one state, with its own words and one main button. Connected: as whom, what it brings, and a quiet Disconnect. Sign in again: what stopped working, and a button that connects it again. Found: where it was found, and one press that connects it when Dusk can use what it found, or else one line that says what Dusk still needs. Not connected: what the tool brings, and Connect. Setup and Settings SHALL take the state from the same rule. Connected tools SHALL come first, then found ones, then the rest. The order SHALL be set when the first scan ends and when the person presses "Scan again". No row SHALL move at any other time, or while the pointer or the keyboard is in the list.

#### Scenario: GitHub signed in on this computer
- **WHEN** the scan finds the GitHub CLI signed in as `dana-reyes`
- **THEN** GitHub's row says it was found and signed in as `dana-reyes`, and one press connects it with no key and no second screen

#### Scenario: Another account
- **WHEN** the person wants another GitHub account than the one found
- **THEN** the row offers a second, quiet way that opens the key form

#### Scenario: Only an agent uses it
- **WHEN** Linear is in the settings of Claude Code and Dusk has no way in
- **THEN** Linear's row says that Claude Code uses it and that Dusk needs a sign-in or a key of its own

#### Scenario: Connected in place
- **WHEN** the person connects a tool in the middle of the list
- **THEN** that row turns connected where it stands and no other row moves

#### Scenario: A slow first scan
- **WHEN** the first scan takes longer than a moment
- **THEN** the list shows without it, and what the scan finds goes to its place when it ends, unless the person is already at the list

#### Scenario: The sign-in stopped working
- **WHEN** a connected account's sign-in ran out or was refused
- **THEN** its row says so and offers to connect it again, and never shows as connected

#### Scenario: Disconnect
- **WHEN** the person presses Disconnect in a row
- **THEN** the row asks once, and only a second press disconnects

#### Scenario: One press that fails
- **WHEN** the GitHub CLI signed out after the scan, or GitHub no longer takes its sign-in, and the person presses "Use this sign-in"
- **THEN** the row says so and what to do, and stops offering that sign-in until the person presses "Scan again", signs the GitHub CLI in to another account, or starts Dusk again

#### Scenario: GitHub cannot be reached
- **WHEN** the person presses "Use this sign-in" with no internet connection, or the GitHub CLI cannot read its own token, as with a locked keychain
- **THEN** the row says that GitHub could not check the sign-in, goes on offering it, and nothing says that it was refused

### Requirement: What Came In After Connecting
Connecting a tool SHALL start a read of it at once. Until a read that began after the connect has stored its items, the row SHALL say that Dusk is reading. Then it SHALL say how much waits on the person there, counted from what the inbox holds, or that nothing waits. A read that failed SHALL say so and SHALL NOT show a count.

#### Scenario: Pull requests wait
- **WHEN** GitHub is connected and four pull requests wait on the person
- **THEN** within one sync pass the row says "4 pull requests wait on you"

#### Scenario: Nothing waits
- **WHEN** a tool is connected and nothing there waits on the person
- **THEN** the row says that nothing waits

#### Scenario: The service does not answer
- **WHEN** the first read fails
- **THEN** the row says that Dusk could not read the tool yet and tries again by itself, with no count

#### Scenario: A read from before the connect
- **WHEN** a pass that began before the connect ends after it
- **THEN** the row still says that Dusk is reading

### Requirement: Tools in Settings
Settings, Connectors SHALL show the list of the tools step: the same scan, rows, states, logos and words. A connected tool whose items go to a workspace the person can choose SHALL say which workspace shows them, and SHALL let the person pick one. A tool whose issues go to a workspace by their team or project, such as Linear and Plane, SHALL offer no such choice. What an account already brought SHALL move with the choice. A chosen workspace that was removed since SHALL count no more, as if it had not been chosen. When the last check or read of an account failed, its row SHALL say so and offer to check it again. The page SHALL offer nothing that Dusk does not use. What an older version stored that nothing reads SHALL be listed apart from the tools, only so that the person can remove it, and nothing SHALL ask for a new sign-in to it. A suggestion in the inbox SHALL name only a tool that can be connected on this computer, and SHALL open the page at that tool.

#### Scenario: Opened from a suggestion
- **WHEN** a card mentions Jira, Jira is not connected, and the person presses the suggestion
- **THEN** the page opens at Jira's row with the way to connect it open

#### Scenario: Where messages go
- **WHEN** Slack is connected, no workspace was chosen for it, and there are two workspaces
- **THEN** its row names the workspace that takes what no other one claims, and lets the person pick the other

#### Scenario: Where pull requests go
- **WHEN** GitHub is connected and no workspace was chosen for it
- **THEN** its row says that they show in the workspace that fits

#### Scenario: A choice that could not be saved
- **WHEN** the person picks a workspace and Dusk does not store it
- **THEN** the row says so and shows the workspace that still counts

#### Scenario: Several choices in a row
- **WHEN** the person picks one workspace and then another before the first one is stored
- **THEN** the row shows the last one, and the last one is what counts

#### Scenario: Another workspace for what is already there
- **WHEN** GitHub brought two review requests to one workspace and the person picks another one for it
- **THEN** both cards move there with one read of GitHub that starts at once, not with the next timed one

#### Scenario: Another workspace for messages
- **WHEN** Slack brought messages to one workspace and the person picks another one for it
- **THEN** every message and card of that account moves there at once, also those a new read does not bring, and what was answered or settled stays so

#### Scenario: Messages that could not move
- **WHEN** the choice is stored and the messages cannot move at that moment
- **THEN** the row shows the new workspace, the messages move there with the next read, and what was answered or settled stays so

#### Scenario: A reply that is typed and not sent
- **WHEN** the person typed a reply to a Slack message, did not send it, and another workspace is picked for Slack, on this page or on another device
- **THEN** the reply still stands in the field of that message

#### Scenario: Several workspaces chosen on an older version
- **WHEN** an account goes to two workspaces and a hidden one
- **THEN** the row names the two, counts the hidden one without naming it, and keeps them until the person picks another

#### Scenario: The chosen workspace is removed
- **WHEN** the workspace chosen for Slack is taken out of Dusk's settings file and Dusk starts again
- **THEN** every message and card of Slack goes to the workspace that takes what no other one claims and stays there, the row names that one, and what was answered or settled stays so

#### Scenario: Last check failed
- **WHEN** Slack did not answer the last check and the person presses "Check again"
- **THEN** the row says so no more when Slack answers, or says that it still does not answer

#### Scenario: Last read failed
- **WHEN** GitHub could not be read and the person presses "Check again"
- **THEN** Dusk asks GitHub, and reads it again at once when it answers

#### Scenario: A read that works after a failed check
- **WHEN** the last check of an account failed and a later read of it works
- **THEN** the row says no more that the check failed, with no press and no reload

#### Scenario: WhatsApp without a Mac
- **WHEN** Dusk runs on a computer that is not a Mac
- **THEN** the page has no row for WhatsApp, and says in one line to run Dusk on the Mac where the person uses it

#### Scenario: An account Dusk does not read
- **WHEN** an older version stored a Gmail account
- **THEN** the page names it apart from the tools, says that Dusk does not read it, and removes it on a press

#### Scenario: Its sign-in runs out
- **WHEN** the sign-in of that Gmail account runs out, or an older version asked for a new one
- **THEN** no card and no alert asks the person to sign in to Gmail

#### Scenario: Servers added on an older version
- **WHEN** the person added or imported a server on an older version
- **THEN** the page names it, says that Dusk does not read it, and removes it on a press

### Requirement: No Connection Without an Account
A tool SHALL show as connected only with an account, a key or a sign-in that Dusk can read with. A sign-in that needs an OAuth client ID of this install SHALL be refused when there is none, with the name of the setting that is missing. The refusal SHALL store nothing, and an account connected before SHALL stay connected. An account that an older version made up for such a tool SHALL be removed when Dusk starts, and the tool SHALL show as not connected.

#### Scenario: Sign-in without a client ID
- **WHEN** a sign-in to Slack starts on an install without its client ID, and Slack is connected with a key
- **THEN** the answer names the missing setting, Slack stays connected with that key, and its cards stay

#### Scenario: An account an older version made up
- **WHEN** Dusk starts and an older version stored a made-up account for Slack and one for Linear, whose key is in `linear.env`
- **THEN** both accounts are gone, Slack shows as not connected, Linear shows as connected with that file, and the cards and chosen workspaces are as they were

#### Scenario: The saved keys cannot be opened
- **WHEN** Dusk starts with such an account and the file with the key to the saved sign-ins is missing
- **THEN** Dusk starts, and the made-up account is gone

### Requirement: Real Logo for Every Tool and Plan
Every tool in the catalog, WhatsApp, and every plan provider Dusk knows SHALL be drawn with the company's own mark wherever it is drawn, readable in light and dark. The source and terms of each mark SHALL be recorded in one file next to them. A test SHALL fail when a tool in the catalog or a plan Dusk knows falls back to letters. The list where a person picks a plan and a model SHALL name each plan in full next to its mark, and SHALL say in words when a plan cannot serve. It SHALL say how much is left in each plan that T3 gives numbers for, whatever program the plan runs, and when a full plan has room again, as T3 last read it. A limit that has reset since then SHALL count as unused. The list SHALL read this again whenever it opens, and each minute while it stays open. A plan SHALL be full where T3 itself calls it full: a limit for some of its models, or for spending beside the plan, does not make it full. When some of its models have less, the list SHALL say so. While T3 does not answer, the list SHALL show no number, neither T3's from before nor one of another reader. Where T3 does not know the room of a plan, the list SHALL say nothing about it, unless Dusk's last check found the plan full. A plan which that check found signed out SHALL say so first, as the line above the reply box does.

#### Scenario: A tool is added without a logo
- **WHEN** a new tool enters the catalog and has no mark
- **THEN** the test names it and fails

#### Scenario: Picking a plan
- **WHEN** the person opens the plan and model list and one plan is signed out
- **THEN** every plan shows its logo and its full name, and the one that is signed out says so

#### Scenario: One plan is full
- **WHEN** the person opens the list, one plan used 37% of its week, and another used all of it until tonight
- **THEN** the first says "63% left", and the second says at what time it has room again
- **AND** "Out of room" stands above the models of the second while the person looks at them

#### Scenario: One model of a plan is used up
- **WHEN** a Claude plan used 30% of its week, and all of the week that Claude gives one of its models
- **THEN** the plan says "Up to 70% left", and is not called out of room

#### Scenario: A limit has reset
- **WHEN** a plan used up its five hours until 14:00, half of its week is left, and the list opens at 14:05 before T3 has read the plan again
- **THEN** the plan says "50% left"

#### Scenario: The only limit has reset
- **WHEN** a plan used up its only limit until 14:00, Dusk's last check found it full at 13:30, and the list opens at 14:05 before T3 has read the plan again
- **THEN** the plan says "100% left", and is not called out of room

#### Scenario: One of two kinds of models has room again
- **WHEN** a plan counts two kinds of models apart, one is used up, and the limit of the other has reset since T3 read it
- **THEN** the plan says "Up to 100% left"

#### Scenario: The list stays open
- **WHEN** the list says that a plan has room again at 14:00, and stays open past that time
- **THEN** within a minute it says how much is left instead

#### Scenario: The room cannot be read
- **WHEN** the list opens while T3 does not answer, and T3 gave numbers an hour ago
- **THEN** the plans can be picked as before, and none shows a number

#### Scenario: T3 answers late
- **WHEN** the list opens again and the numbers come a few seconds later
- **THEN** meanwhile no plan shows its old number or says that it is full, and none moves when the new ones appear

#### Scenario: Two plans of one company in a narrow reply box
- **WHEN** a thread runs on the plan "Claude Work", there is also a plan "Claude Home", and the reply box is narrow
- **THEN** the button of the plan shows the mark and "Work"

### Requirement: Outlook Is Its Own Tool
Outlook SHALL have its own name and logo, and SHALL NOT stand for Zoho Mail, which is a tool of its own beside it. Connections, routes, dismissed hints, rules, messages and cards stored under the former shared entry SHALL keep working as Outlook, and none of them SHALL become Zoho Mail's.

#### Scenario: An older connection
- **WHEN** an install holds a Microsoft connection made as "Outlook / Zoho Mail"
- **THEN** after the upgrade it shows as Outlook, still connected, and its messages are read and answered as before
- **AND** Zoho Mail stands beside it, not connected

#### Scenario: A sign-in card from before the change of name
- **WHEN** the person was done with the card that asks to sign in to "Outlook / Zoho Mail", or gave it a priority
- **THEN** the card stays done and keeps that priority after the update, under the name Outlook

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
