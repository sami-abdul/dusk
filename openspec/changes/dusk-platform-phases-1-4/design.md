## Context

The repository is a pnpm workspace with two packages. `server` is compiled by `tsc` and runs as plain Node ESM from `server/dist`. `web` is a Vite app that the server serves from `web/dist`. The live service runs on one host and must keep its settings, database and stored hashes.

Constraints that shape the design:

- The web app already imports two pure modules from `server/src` by relative path, so the split between the packages is not clean today.
- `server/src/types.ts` and `web/src/lib/types.ts` describe the same API and have drifted apart.
- The health collector reads host files directly. It treats a missing file as "no news", so an alert raised earlier is never cleared by a file that disappears. That behaviour has to survive.
- `/api/health` is open even when the host requires a token.
- Three later phases will be built in parallel on top of this one.

## Goals / Non-Goals

**Goals:**

- Change the product name by editing one file.
- Give the server and the web app one definition of each shared type and rule.
- Run cleanly on a host that has only T3.
- Let Phases 2, 3 and 4 merge without touching the same files.
- Show tracked work with its reviews, and let the operator set an area of work aside without stopping it.

**Non-Goals:**

- Renaming internal identifiers, the repository, the service unit or the database.
- Replacing the T3 reader. Phase 2 owns it.
- New visual design. The current palette already matches the approved concept.

## Decisions

### 1. `@dusk/shared` is a compiled package

`packages/shared` compiles to `dist` with type declarations, and both packages resolve it through its `exports`. A `prepare` script builds it on `pnpm install`, and the root `typecheck`, `test` and `build` scripts build it first.

*Considered:* exporting TypeScript sources. The server runs compiled JavaScript under plain Node, and its `rootDir` rejects sources from outside, so this would need a bundler or a loader in production. *Considered:* path aliases. The compiler, Vite, Vitest and Node would each need the same alias, and Node would still fail at run time.

### 2. Schemas have their own entry point

`@dusk/shared` exports types, constants and pure functions. `@dusk/shared/schemas` holds the Zod schemas. The browser bundle stays free of Zod unless a module imports that path. The compiler checks each schema against its type, so the two cannot drift.

*Considered:* one entry point with `sideEffects: false`. It depends on the bundler dropping Zod every time, and one careless import would add it to every page load.

### 3. Each later phase gets its own contract file

`packages/shared/src/contracts/` has one file pair per phase: `environments`, `onboarding` and `connectors`. The two features have `workstreams` and `contexts`. `types.ts` and `schemas.ts` re-export them. A phase edits only its own pair, so parallel branches do not meet in one file.

When the phases merged, each draft contract was replaced by the shapes its phase built, and the server and web modules that had their own copies now import them. `connectors` keeps types only: the browser never parses a connector record, and the server checks its own requests with schemas that stay in `server/src/connectors`. The same applies to request shapes that only one side reads.

### 4. The build fills in the brand

`packages/shared/src/brand.ts` holds the name, tagline, links, colours and logo geometry. A small Vite plugin fills the placeholders in `index.html` and the service worker, and writes `manifest.json` and `icon.svg` from the same module, in development and in the build. The 192 px and 512 px PNG icons are the exception: they contain no text, and `scripts/render-brand-icons.mjs` draws them again when the logo changes.

*Considered:* committing generated files and testing that they are current. A rename would then need a second command, which is the step people forget.

### 5. One logo function draws every version

SVG has no conic gradient, so the logo is drawn as thin wedges under a mask that cuts the disc and its opening. The wedges are not smoothed against each other, so every pixel takes one colour, as in a real conic gradient. Measured against the approved CSS mark at six sizes from 16 px to 96 px, the ring differs by at most 7 of 255 in any colour channel. The React component, the tab icon and the PNG script share that function. The opening is a real hole, so the mark works on any background.

*Considered:* a CSS conic gradient. It cannot be used in a tab icon or a manifest icon, and two drawings of one logo would drift. *Considered:* smoothed wedges. Where they are narrower than a pixel the background shines through as a moire pattern, and wedges that share one edge leave a dark seam.

Each PNG icon records a hash of the drawing it came from, and a test fails when the logo has changed and the icons have not.

### 6. Adapters say "absent" and "broken" in different ways

An adapter method returns `null` when its tool is absent and throws when the tool is present but unreadable. The collector keeps its present handling: absent means no check and no alert, broken means a degraded check, and neither one clears an earlier alert. `isAvailable()` looks only at the adapter's own paths and never throws.

The collector and the sync engine take the adapters as an optional last argument, so existing callers and tests keep working.

Dictation counts as present when its worker is installed. The worker reads a recording with libraries of its own and needs no `ffmpeg` program. The upload endpoint answers 503 and names the capability when it is absent, so a client can tell "not set up" from "failed".

*Considered:* separate no-op classes for absent tools. Choosing a class at start-up would miss a tool installed later, and every method would exist twice.

### 7. The default vault folder has to identify itself

A vault folder named in the settings is read as before. The default `~/vault` is used only when it contains `_index/source-sync-state.json`, the file the vault updater writes. Otherwise the server has no vault: it reads nothing there and does not serve media from it.

*Considered:* dropping the default. A host that relies on it would lose its messages without a word.

### 8. Capabilities are booleans, checked on request

`/api/health` reports four booleans. It is open without a token, so it carries no paths, versions or account names. The check is a few file lookups, so it runs on each request, and a tool installed later shows up without a restart.

### 9. Settings lookup is per file, oldest folder first

Each settings file is looked up in `~/.config/command-inbox`, then in `~/.config/dusk`. The first folder wins, so an existing host never changes behaviour because a second folder appears. `COMMAND_INBOX_CONFIG` still overrides both. The folder list sits in the brand module, so a later rename adds a folder instead of dropping one.

### 10. Phases 2 to 4 as built

- **Environments:** T3's own environment ID is the identity, and routes hang off it in a fixed order: Local, LAN, Tailscale, T3 Connect, with a route the operator prefers tried first. Moving away from a failed route is immediate. Moving back needs three good checks in a row and 15 seconds since the last switch. Each check gives up after 3.5 seconds. T3 Connect uses a device code, and the browser holds only a short-lived handle to the sign-in. Route credentials are sealed with AES-256-GCM, bound to the environment, route and address, under a key file next to the database. Threads, runs and requests arrive over T3's authenticated WebSocket stream, so a host without `t3-history` still fills the inbox.
- **Onboarding:** progress is stored on the server, so a phone and a desktop see the same state. Choices stay a draft until the last screen commits them, and every write carries the version it read. The sample inbox is fixed data in the browser with no call to the server, and its voice answer is a rehearsal that records nothing.
- **Connectors:** a fixed catalog states each connector's scopes and send policy. Trackers and code hosts are read only. Mail and chat may send only what a person confirmed, through a single-use token bound to the exact recipient, subject and body. There are three ways to connect: reuse an MCP server T3 already holds, link an account with OAuth and PKCE, or add a remote MCP server by address or from one imported settings file.
- **Credentials:** kept in server-side storage. Connector tokens live in an encrypted vault under the data folder. The shared contracts have no field for them, and the schemas drop unknown fields.

### 11. How the phases meet

- **Setup reads live data.** The connect screen draws the machines from Connections, and the connectors screen lists the MCP servers from Connectors. A first run pairs through the same service as Settings. A replay reads the same live data but pairs nothing, and shows samples only when nothing is linked.
- **Setup choices apply at commit.** T3 servers picked in setup are turned on by the server when the first run is committed, and a failure names the server while the other choices stay saved. Machines left out and routes picked on the map are applied by the browser after the commit. Skip and Escape change nothing. *Considered:* applying them during setup. That would break the rule that leaving setup changes nothing.
- **OAuth picks stay requests.** An account picked in setup is marked "Picked in setup" in Connectors and still waits for its own consent. *Considered:* starting OAuth from setup. Consent belongs on the screen that lists the access.
- **Suggestions sit in the card's dock.** A card that mentions an unconnected service shows a small chip under the conversation, with the role `group`. *Considered:* above the conversation. The UI smoke check and the card's scroll code take the first `region` in the card for the conversation.
- **A fresh host is quiet.** A missing `t3-history` command raises no Health row and no repair card, through a check in `server/src/adapters/t3-history.ts`. An installed reader that fails still raises one urgent alert. An unconfigured Linear or Plane adds no Health row. *Considered:* a new "not configured" health state. It would widen the shared health contract for a case that needs no row at all.
- **One name rule for T3 servers.** Onboarding accepts the same MCP server names as the connectors platform, including `@` and `/`.

### 12. Workstreams come from the trackers

- **Its own reader.** The tab reads Plane, Linear and GitHub itself, every page, with read-only requests. The collector behind Needs you drops finished work, so it cannot serve a board. The rows travel on their own endpoint and not in the snapshot, which goes to every open browser on each change.
- **One reading for everyone.** The server keeps a reading for two minutes, and requests that arrive together share it. When a source fails, its last rows stay and the tab names the source.
- **Settings decide who owns what.** A workspace names its projects, modules, teams, initiatives and repositories. An issue that nobody names goes to the first workspace that uses its tracker and names none, so a host with one workspace needs no lists.
- **Pull requests join by issue key.** The key can be in the title, the branch or the description. Only the resulting labels reach the browser, never descriptions, branches or raw reviews.
- **No threads in the tab.** Needs you holds the threads that wait on the operator, the command palette finds the rest, and T3 shows them all. *Considered:* threads next to the issues. Nothing ties a thread to an issue, so the tab would hold two unrelated lists.

### 13. Contexts

- **A context is a name in the settings.** Workspaces with the same `context` form one, and a workspace without one is its own, so existing settings need no change. `venture` is read as the older name.
- **Hiding happens in one place.** The server leaves hidden contexts out when it builds the snapshot and nowhere earlier. Collectors, sync and automation never ask what is hidden, which is what keeps them running. *Considered:* filtering in the browser. Every view and count would need its own filter, and hidden rows would use up the snapshot's row limits.
- **Workstreams are filtered in the browser.** Their endpoint returns every context, so a hidden one keeps refreshing and comes back without a new reading.
- **Host alerts are not a context's.** A broken connector or a machine to pair again is filed under a workspace only because every card needs one, so it moves to a visible workspace when its own is hidden.
- **Hidden contexts send no push alerts.** Showing one again does not send those it missed. *Considered:* alerts for work the app does not show, and a burst of old ones when it returns.
- **The context of a workstream is a saved choice.** It is stored under the row's ID, which names the workspace, the tracker and the project, and it is added to each response, so a new choice shows without a tracker reading. Picking the default removes it. If the picked context leaves the settings, the row goes back to its workspace's context and the choice waits for its return.
- **A menu picks the context.** *Considered:* the browser's own select. On Linux and Windows, arrow keys change a closed select at once, so stepping past a hidden context would save it and the row would vanish.

## Risks / Trade-offs

- **A stale `packages/shared/dist` hides a change.** The root scripts rebuild it first. Anyone running a single package's script after editing the shared package has to run `pnpm build:shared`.
- **The service now depends on a workspace link.** A host that runs only `pnpm build` after pulling would fail to start. The migration steps say to run `pnpm install` first.
- **Pure JavaScript hashing is slower than Node's.** Measured on the host: a decision takes 9.9 µs instead of 2.3 µs, and a draft of 5,340 characters takes 67 µs instead of 14 µs. By estimate, not by measurement, that adds about 30 ms to a full sync. The server uses the shared functions, and tests compare them with Node's.
- **A snapshot still carries each workspace's routing patterns,** as it did before. Nothing in the browser reads them, and the schema drops them. Taking them out of the response is left to a later change.
- **Linked accounts do not feed the inbox yet.** Connectors link, check and alert on accounts. The inbox and the Workstreams tab still read trackers with the keys in the settings files, and messages come from the local logs. Reading through linked accounts is an open task.
- **Linked replies.** Each chat or mail event names one account generation, source message and destination. Comms and Needs You share that identity. The guard checks the reviewed recipient, subject, text and event before Slack or Missive sends. Outlook saves a draft. A provider failure never triggers an automatic retry.
- **T3 Connect and OAuth need client IDs.** Sign-in through T3 Connect needs `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID`, and each OAuth connector needs its own client ID in the environment. Without the first, the interface says sign-in is not available and offers direct pairing. Without the second, linking an account makes a local demo stand-in that reaches no provider. Connectors labels it "Local demo, not linked" for as long as it exists, so it cannot pass for a real account.
- **Moving a workstream moves nothing else.** Its cards and conversations stay in their workspace's context, because nothing ties them to a tracker project.
- **A context is known by its name.** After a rename in `workspaces.json`, the new name starts visible, and workstreams moved to the old one go back to their workspace's context.
- **Two new key files hold secrets.** `<database>.t3-key` seals route credentials and `connectors/connectors.key` seals connector tokens. Losing either one means pairing machines or linking accounts again.

## Migration Plan

1. Merge, then run `pnpm install` and `pnpm build` in the host's checkout. `pnpm install` is required because the server now loads a workspace package and `ws`.
2. Restart `command-inbox.service`. The settings folder, database, cookies and browser storage keep their names, so no data moves.
3. Check `GET /api/health`: the earlier fields are unchanged and `capabilities` lists what this host has.
4. The existing local cards now belong to the local environment. Check that their count is unchanged, and that onboarding does not open by itself on this install.
5. To roll back, check out the previous commit and repeat step 1. The new tables for environments, onboarding, connectors and contexts are left in place and ignored, and no existing table changes format.
