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

- **The scan runs by itself.** It starts when the tools step opens, unless Dusk looked in the last five minutes. What it reads is on screen before, during and after. It keeps names only, in memory, as before. A press was the other choice. The step before this one already reads T3's threads by itself, the person came to this step to connect tools, and the button was one more thing to understand. Nothing scans at start-up, in the background or from another screen.
- **No T3 source.** Asking for `providers:manage` to fill one line would give Dusk rights over the person's plans. The files of the agent apps say the same thing.
- **State is a shared pure rule.** `toolState()` in `@dusk/shared` maps a service to `connected`, `sign_in_again`, `found` or `not_connected`. A sign-in added later needs no change there.
- **Found is not connected.** A sign-in Dusk can use as it is, the GitHub CLI's or a key in Dusk's settings file, connects from the row with one press. A tool seen in an agent app's settings belongs to that app, and Dusk does not take its key, so the row says what is still needed.
- **A settings file in use is a connection.** The tracker readers use `linear.env` and `plane.env` from the first sync unless the person pressed Disconnect. The row said "Connect" while the issues came in. It now says connected with that file, and "found" only after a Disconnect.
- **What came in is read from the inbox.** After a connect the server starts a sync. The row says it is reading until a pass that began after the connect has stored its items, then counts what is open in Needs You or in the tracker list for that tool. A read that failed says so. The page asks again every second or two while a row is reading, and stops when none is.
- **Rows do not move under the person.** The order is set when the first scan ends, and again only when the person presses "Scan again" or opens the screen again. If the first scan takes longer than a moment, the list shows without it. When it ends, what it found goes to its place, unless the pointer or the keyboard is in the list by then. In that case the rows fill in where they are.
- **The name of the computer.** The page can be open on another device than the one Dusk runs on. "This Mac" or "this computer" shows only when the page is opened on the same computer. Anywhere else the screen uses the computer's name.
- **Outlook keeps the old id.** `outlook-zoho` only ever signed in to Microsoft and only reads Microsoft Graph. Everything stored under it is Outlook, so the id stays and the name changes. Zoho Mail has no reader and no sign-in, so it is not in the catalog.

## Risks / Trade-offs

- The scan opens files that hold other apps' keys without a press. It always skipped every value, and the tests that look for a leaked secret stay.
- `gh auth status` can take up to ten seconds without a network. The list does not wait for it.
- The first count can take as long as a full sync pass. The row says that Dusk is reading.
