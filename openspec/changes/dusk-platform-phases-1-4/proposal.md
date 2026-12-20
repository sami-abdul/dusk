## Why

Command Inbox works well only on the host it was built on. Its name is written out across the code, the server and the web app keep separate copies of the same types, and every sync reads tools that another T3 user will not have.

The approved concept turns it into Dusk, an inbox any T3 user can connect in a few minutes. Dusk is a working name, so changing it later has to be cheap.

The work has four phases. Phase 1 lays the shared base, so Phases 2, 3 and 4 can be built side by side without editing the same files.

## What Changes

**Phase 1: foundation**

- One brand module holds the name, tagline, links, theme colours and sunset-crescent logo. The server, the web app, the install manifest, the service worker and the icons all read it.
- A new workspace package, `@dusk/shared`, holds the types, validation schemas, queue ordering, badge counts and hashing that both sides need. Existing import paths keep working.
- Quota readings, the watch bridge, the local vault and local dictation move behind optional adapters. `GET /api/health` gains a `capabilities` field.
- Settings are also looked up in `~/.config/dusk` when `~/.config/command-inbox` does not have them.

**Phase 2: T3 connectivity**

- Several T3 environments in one inbox, each reachable over Local, LAN, Tailscale or T3 Connect, with automatic failover between routes.
- Pairing by T3 Connect sign-in or directly, with credentials sealed on the server, and threads read through T3's own stream so the kit's `t3-history` command is optional.
- Settings, Connections shows each machine, its routes and its status.

**Phase 3: onboarding**

- A five-screen first run: sample inbox, connect T3, import preview, connectors, alerts and phone. Progress is stored on the server, and nothing is committed until the last screen.
- Phone pairing by QR code or a short typed code, each used once and valid for ten minutes.

**Phase 4: connectors**

- A catalog of trackers, code hosts, mail and chat, each connected only after the operator agrees, with read-only or confirm-before-send access. Dusk never searches the disk for accounts.
- Three ways to connect: reuse an MCP server T3 already holds, link an account with OAuth, or add a remote MCP server.
- A suggestion to connect a service that an open card mentions.

**Joining the phases**

- Setup reads live machines and T3 servers, applies its choices when it is committed, and marks the accounts it picked in Connectors.
- A fresh host stays quiet: no alert for a missing `t3-history` command or an unconfigured tracker.

Nothing here is a breaking change. Storage keys, the database, environment variables, the service unit and the existing settings folder keep their names.

## Capabilities

### New Capabilities

- `product-brand`: one source for the product name, links, colours and logo, and the rule that internal identifiers survive a rename.
- `shared-contracts`: the shared package of types, schemas and pure rules used by the server and the web app.
- `host-adapters`: optional host integrations, how they behave when absent, and how the server reports them.
- `t3-environments`: T3 environments, their routes, failover, sign-in and pairing.
- `onboarding`: the five-screen first run and its saved progress.
- `connectors`: consent, the ways to connect, access limits, confirmation of outbound messages, suggestions and disconnection for outside accounts.

### Modified Capabilities

- `command-inbox`: health monitoring and dictation now depend on what the host provides, and stay quiet when a tool was never installed.

## Impact

- **New code:** `packages/shared/`, `server/src/adapters/`, `web/src/components/DuskLogo.tsx`, and a build step that fills in the brand.
- **Changed code:** `server/src/config.ts`, the health collector, the sync engine, the app shell, and the type and helper modules that now re-export the shared package.
- **Later phases:** `server/src/t3-host/` and `web/src/components/environments/` for Phase 2, `server/src/onboarding/` and `web/src/components/onboarding/` for Phase 3, `server/src/connectors/` and `web/src/components/connectors/` for Phase 4.
- **API:** one added field on `GET /api/health`. `POST /api/voice/transcribe` answers 503 instead of 500 when dictation is not installed. New routes under `/api/environments`, `/api/onboarding` and `/api/connectors`.
- **Storage:** new tables for environments, onboarding and connectors in the existing database, a key file next to the database for route credentials, and an encrypted vault under the data folder for connector tokens.
- **Dependencies:** Phase 2 adds `ws` for T3's WebSocket stream. `@dusk/shared` reuses the `zod` version the server already has.
- **Deployment:** after merging, run `pnpm install` and `pnpm build` before restarting the service, because the server now loads a workspace package and `ws`. T3 Connect sign-in and each OAuth connector need their client IDs in the service environment.
