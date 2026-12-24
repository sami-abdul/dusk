## Context

`GET /api/connectors/setup` lists the tools for setup, and `POST /api/connectors/machine-check` runs a check the person starts. The check has four sources: the GitHub CLI, T3, the settings of four agent apps, and Dusk's own `linear.env` and `plane.env`. T3 answers `tools.agentMcpServers` only for a session with `providers:manage`. Dusk pairs without it, so the call is refused on every real computer.

Three other pull requests build on the rows: one-press sign-in for more tools, the WhatsApp row, and faster reading of connected accounts.

## Goals / Non-Goals

**Goals:**
- At a glance: which tools are connected, which were found, and what to press.
- No state on screen that is not true, also when a read is slow or fails.
- One place that decides a tool's state, used by setup and Settings.

**Non-Goals:**
- New ways to sign in to a tool.
- The WhatsApp panel and its steps.
- How the readers of connected accounts work.

## Decisions

- **The scan asks once.** Before the person's yes, Dusk looks at no other app and does not run the GitHub CLI for the scan. The step asks with one button and one line on what Dusk looks at. The yes is stored, so the scan runs by itself from then on when the tools step or Settings, Connectors opens, unless Dusk looked in the last five minutes. The server checks for the yes, so no page can start a scan without it. The first version ran the scan without asking, because the step before this one reads T3's threads by itself. The operator asked for the question. These files belong to other apps, and the person did not come to have them read. Nothing scans at start-up, in the background or from another screen.
- **Nothing leaves the computer during the scan.** `gh auth status` asks GitHub about the token, so the scan does not use it. It reads the account that the CLI's own settings name, with `gh config get user`, which opens no connection. GitHub is asked when the person presses "Use this sign-in", and when that connection is checked later. The CLI's own usage reports and its question for a new version are off while it answers the scan. The cost: a sign-in that GitHub no longer takes shows as found until it is pressed. The row then says so and what to do, and offers it again only when the person presses "Scan again", because the CLI's settings go on naming that account.
- **GitHub itself says whether a sign-in works.** The press and a check of the connection run `gh api user`, with the account the readers use. `gh auth status` calls a token invalid also when GitHub cannot be reached, so an offline computer read as signed out. Only "Bad credentials" counts as a refusal. GitHub answers "Requires authentication" when the CLI sent no token, as with a locked keychain, and that says nothing about the sign-in.
- **No T3 source.** T3 lists the tools of the agents only for a session with `providers:manage`. Asking for it to fill one line would give Dusk rights over the person's plans. The files of the agent apps say the same thing. The list in Settings asked an address that no T3 answers, so it was empty for everybody and is gone as well. Rows an older version stored for it stay in the database, and nothing reads them.
- **State is a shared pure rule.** `toolState()` in `@dusk/shared` maps a service to `connected`, `sign_in_again`, `found` or `not_connected`. A sign-in added later needs no change there.
- **Found is not connected.** A sign-in Dusk can use as it is, the GitHub CLI's or a key in Dusk's settings file, connects from the row with one press. A tool seen in an agent app's settings belongs to that app, and Dusk does not take its key, so the row says what is still needed.
- **A settings file in use is a connection.** The tracker readers use `linear.env` and `plane.env` from the first sync unless the person pressed Disconnect. The row said "Connect" while the issues came in. It now says connected with that file, and "found" only after a Disconnect.
- **What came in is read from the inbox.** After a connect the server starts a sync. The row says it is reading until a pass that began after the connect has stored its items, then counts what is open in Needs You or in the tracker list for that tool. A read that failed says so. The page asks again every second or two while a row is reading, and stops when none is.
- **Rows do not move under the person.** The order is set when the first scan ends, and again only when the person presses "Scan again" or opens the screen again. If the first scan takes longer than a moment, the list shows without it. When it ends, what it found goes to its place, unless the pointer or the keyboard is in the list by then. In that case the rows fill in where they are.
- **The name of the computer.** The page can be open on another device than the one Dusk runs on. "This Mac" or "this computer" shows only when the page is opened on the same computer. Anywhere else the screen uses the computer's name.
- **Settings is the same list.** The page was a second telling of the same thing: its own rows, states and words, a table of T3's servers, and two dialogs to add servers. Nothing in Dusk reads those servers, so the page leaves them out and only lists what somebody added before, to remove it. The routes that add or import a remote server stay for now, and nothing in the app calls them.
- **One workspace for each account.** The old page let the person tick several. For messages only the first one ever counted, and Linear and Plane go by team and project whatever is ticked. So a row offers one choice, only where it does something, and shows several from before until the person picks one.
- **A chosen workspace moves the messages that are here.** A read of Slack brings only the newest messages, so older ones would stay behind in the workspace they came to. The choice files everything stored of that account under the new workspace at once, and each read does the same, so a message that could not move is not left behind. What was answered or settled there stays so. Pull requests and tickets each go where they fit, so they move with the read that starts at once.
- **A removed workspace counts no more.** Dusk files what stands in a removed workspace under one that is left. An account that still named the removed one put its messages back with every read, so they went to and fro. Now such a choice is passed over, by the reads and by the row. It stays stored, so it counts again if the workspace comes back.
- **"Check again" also reads.** A row can say that a check failed or that a read failed, and a person sees one problem. So one button asks the tool, and when it answers Dusk reads the account again. A read that works also ends a failed check, as both ask the same tool with the same account.
- **No made-up account.** Without a client ID for a tool, its sign-in used to store a stand-in that read nothing and showed as connected. A sign-in like that is now refused, and it cannot take the place of an account that works. Stand-ins of older versions are removed when Dusk starts, with a sign-in alert if one is open for them. Cards, workspaces and the key files stay. The store of saved sign-ins leaves a stand-in out whenever it is opened, so the start never has to open it.
- **An account Dusk does not read is not a tool.** Gmail could be connected once, and nothing ever read it. A row for it would need words of its own in every state, and its sign-in alert asked for something that helps nobody. So the server marks such an account, the page lists it with the servers from older versions, and the alert is taken back.
- **The plan list reads the room when it opens.** It asks an address of its own, `GET /api/providers/room`, for the room in every plan T3 names. The way to count it and the words are those of the tidying cards, and the server reuses T3's answer for a minute for both. The list behind those cards does not serve here: it leaves out the plans tidying cannot run on, and while T3 is silent it goes on with older numbers and says so above the cards. A row in this list has no place to say that, so only T3's own answer counts. The catalog of plans goes to every open page whenever it changes, so numbers that change with every run do not belong in it.
- **Outlook keeps the old id.** `outlook-zoho` only ever signed in to Microsoft and only reads Microsoft Graph. Everything stored under it is Outlook, so the id stays and the name changes. Zoho Mail has no reader and no sign-in, so it is not in the catalog.

## Risks / Trade-offs

- After the yes, the scan opens files that hold other apps' keys. It always skipped every value, and the tests that look for a leaked secret stay.
- With a token in `GH_TOKEN` or `GITHUB_TOKEN`, only GitHub knows the account. The row says that the CLI is signed in, and names the account once it is connected.
- The first count can take as long as a full sync pass. The row says that Dusk is reading.
