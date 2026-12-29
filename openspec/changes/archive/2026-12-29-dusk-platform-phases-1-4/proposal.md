## Why

Command Inbox works well only on the host it was built on. Its name is written out across the code, the server and the web app keep separate copies of the same types, and every sync reads tools that another T3 user will not have.

The approved concept turns it into Dusk, an inbox any T3 user can connect in a few minutes. Dusk is a working name, so changing it later has to be cheap.

The work has four phases. Phase 1 lays the shared base, so Phases 2, 3 and 4 can be built side by side without editing the same files.

Two features ship with the phases. The Workstreams tab repeated the threads that T3 and Needs you already list, and said nothing about the issues and reviews behind the work. And the app always showed every area of work at once, with no way to set one aside.

## What Changes

**Phase 1: foundation**

- One brand module holds the name, tagline, links, theme colours and sunset-crescent logo. The server, the web app, the install manifest, the service worker and the icons all read it.
- A new workspace package, `@dusk/shared`, holds the types, validation schemas, queue ordering, badge counts and hashing that both sides need. Existing import paths keep working.
- Quota readings, the watch bridge, the local vault and local dictation move behind optional adapters. `GET /api/health` gains a `capabilities` field.
- Settings are also looked up in `~/.config/dusk` when `~/.config/command-inbox` does not have them.

**Phase 2: T3 connectivity**

- Several T3 environments in one inbox, each reachable over Local, Tailscale, LAN or T3 Connect, with automatic failover between routes.
- Pairing through the links T3 holds or with a pairing link, with credentials sealed on the server, and threads read through T3's own stream so the kit's `t3-history` command is optional.
- Settings, Connections shows each machine, its routes and its status.

**Phase 3: onboarding**

- A five-screen first run: sample inbox, connect T3, import preview, connectors, alerts and phone. Progress is stored on the server, and nothing is committed until the last screen.
- Phone pairing by QR code or a short typed code, each used once and valid for ten minutes.

**Phase 4: connectors**

- A catalog of trackers, code hosts, mail and chat, each connected only after the operator agrees, with read-only or confirm-before-send access. Dusk never searches the disk for accounts.
- Two ways to connect: link an account with OAuth, or add a remote MCP server.
- A suggestion to connect a service that an open card mentions.

**Tracker workstreams**

- The Workstreams tab lists the work in Plane and Linear, each issue with its live status and where its GitHub pull requests stand, such as `Review by you` or `Code review blocked on <reviewer>`.
- **BREAKING:** the tab no longer lists T3 threads, so its Settle, model and message controls are gone, and so is its counter. Threads that wait on the operator are in Needs you. The command palette finds every thread.

**Contexts**

- Work is grouped into contexts, and Settings has a switch for each one. A hidden context leaves the app, while sync, trackers and automation keep running for it.
- A workstream can be moved to another context from its row. The choice is kept in the database, and hiding a context hides the workstreams that belong to it.

**Joining the phases**

- Setup reads live machines and tools, connects them as Settings does, and applies its other choices when it is committed.
- A fresh host stays quiet: no alert for a missing `t3-history` command or an unconfigured tracker.

Nothing else here is a breaking change. Storage keys, the database, environment variables, the service unit and the existing settings folder keep their names.

## Capabilities

### New Capabilities

- `product-brand`: one source for the product name, links, colours and logo, and the rule that internal identifiers survive a rename.
- `shared-contracts`: the shared package of types, schemas and pure rules used by the server and the web app.
- `host-adapters`: optional host integrations, how they behave when absent, and how the server reports them.
- `t3-environments`: T3 environments, their routes, failover, sign-in and pairing.
- `onboarding`: the five-screen first run and its saved progress.
- `connectors`: consent, the ways to connect, access limits, confirmation of outbound messages, suggestions and disconnection for outside accounts.
- `tracker-workstreams`: the Workstreams tab, with tracker issues and the review state of their pull requests.
- `contexts`: grouping work into contexts, showing and hiding them, and the context each workstream belongs to.

### Modified Capabilities

- `command-inbox`: health monitoring and dictation now depend on what the host provides, and stay quiet when a tool was never installed. The thread rows of the Workstreams tab are gone, with their actions and counter.

## Impact

- **New code:** `packages/shared/`, `server/src/adapters/`, `web/src/components/DuskLogo.tsx`, and a build step that fills in the brand.
- **Changed code:** `server/src/config.ts`, the health collector, the sync engine, the app shell, and the type and helper modules that now re-export the shared package.
- **Later phases:** `server/src/t3-host/` and `web/src/components/environments/` for Phase 2, `server/src/onboarding/` and `web/src/components/onboarding/` for Phase 3, `server/src/connectors/` and `web/src/components/connectors/` for Phase 4.
- **Both features:** `server/src/workstreams/`, `server/src/contexts/` and `web/src/components/workstreams/`.
- **API:** one added field on `GET /api/health`. `POST /api/voice/transcribe` answers 503 instead of 500 when dictation is not installed. New routes under `/api/environments`, `/api/onboarding`, `/api/connectors`, `/api/workstreams/tracker` and `/api/settings/contexts`. `GET /api/snapshot` gains `contextVisibility` and leaves out the rows of hidden contexts, unless `?includeHidden=1` asks for them.
- **Settings:** a workspace in `workspaces.json` may name a `context`, and the tracker projects, teams and repositories that belong to it. Existing files keep working.
- **Storage:** new tables for environments, onboarding and connectors in the existing database, a key file next to the database for route credentials, and an encrypted vault under the data folder for connector tokens. Contexts add two tables, one for what is hidden and one for the context picked for a workstream.
- **Dependencies:** Phase 2 adds `ws` for T3's WebSocket stream. `@dusk/shared` reuses the `zod` version the server already has.
- **Deployment:** after merging, run `pnpm install` and `pnpm build` before restarting the service, because the server now loads a workspace package and `ws`. Each OAuth connector needs its client ID in the service environment.

## When this was filed away

Filed on 29 December, after many later changes. The texts here were brought up to what the specs said by then, so that filing takes no newer sentence away:

- Left out, because later changes wrote these requirements anew and the specs have the newer text: "Direct T3 Thread Dispatch and Account Switching", "Direct New Workstream Launcher", "Operator-Opened T3 Thread Scope" and "Simplified Queue, Workstreams, and Health Surfaces".
- "Native T3 Runtime Request Collection and Distinct Presentation" stays under its name, because `one-kind-of-card` builds on it.
- Left out, because `workstreams-page` had taken them back already: "Workstreams Come From the Trackers", "Search and Filter Workstreams", "Every Workstream Belongs to a Context" and "Workstreams Follow Their Context".
- "Workspace-Scoped Left-Rail Counters" has the rule of `asks-by-day` that only what is overdue or for today counts.
- Some sentences of `onboarding`, `connectors` and `tracker-workstreams` name the later rule: the scan for tools, Enter as the confirmation in Comms, no import in Settings, alerts that start off, and how the Workstreams page hears of news.
