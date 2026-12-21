## Why

Settings, Connections shows `0 of 0 online · No machines linked` on a host that has synced its local T3 for weeks, because only a manual pairing writes `t3_environments`. Machines that a paired T3 server already links to stay invisible too. And the app still assumes the host it was built on: T3 is looked for in one folder, the `t3` command in one path, times read as PKT, and an old Node fails with a raw `node:sqlite` error.

## What Changes

- An existing install, or one whose setup is finished, joins this device to Connections at startup: over T3's own interface when the local server answers, or in compatibility mode when only local history can be read. A fresh install waits for setup, and its provider catalog asks T3 for no session until then. Disconnecting this device is remembered across restarts, the server's own check never undoes it, and only the operator's pairing clears it.
- This device's paired stream adds no card of its own while the local history reader runs, so a self-paired host can never show one ask twice. An expired session on this device is renewed through the local `t3` command, which mints at most one code every five minutes on its own, and this device is paired again when T3 moves to another port.
- When the server started before T3 wrote its environment ID, the first verified local discovery adopts the real ID, so the two readers agree on one identity. A live run is listed once even while this device is not online.
- Compatibility mode needs a query through the history reader that worked, not only its files. Pairing in compatibility mode never replaces this device's T3 route or its stored session.
- Setup pairs this device when the operator continues from the connect screen, reads T3 only after a pairing there, and the import preview treats a connected T3 with no threads as an empty T3, not as a reason to show the sample.
- Without the history reader, the server does not start it on every sync and the inbox shows no partial-coverage banner.
- Each paired machine that advertises peer links reports the environments it links to in T3 (`peerLinks.names`, and `peerLinks.list` when the session may read it). This device's own pairing asks for `access:read` so it can read their addresses. `GET /api/environments` lists the ones not yet paired under their source machine, and the Map and List views offer a one-click Pair.
- T3's folder is found from `T3_DATA_DIR`, `T3CODE_HOME`, `~/.t3/userdata` or the macOS app folders, and the `t3` command from `T3_CLI_BIN`, `PATH` or the usual install folders. Local pairing names a `userdata` folder to the command, and for any other folder name or a missing command says how to pair by link. The history reader and the `t3` command are pointed at the folder the server found.
- `pnpm start` refuses to run on Node older than 24 with a plain message. The root `package.json` declares `engines.node`, and `pnpm-workspace.yaml` allows `esbuild`'s install script so pnpm 10, 11 and later all install cleanly.
- Times in the web app read in the viewer's own time zone instead of PKT. Quiet hours saved without a zone use the server's own zone; ones an earlier build committed keep Pakistan time.
- Direct pairing examples use https addresses, and the UI test harness finds Chrome, Chromium or Edge on macOS too.
- Without a T3 Connect client ID, setup and the add-machine dialog explain that sign-in is off on this server and point to This device and Direct pairing.
- The README opens with a quick start for running Dusk on your own machine, with a sanitized `workspaces.json` example.

## Capabilities

### New Capabilities

- `portable-setup`: running Dusk on another person's macOS or Linux machine: finding T3 and its command, the Node version check, local time, and calm guidance when T3 Connect is not configured.

### Modified Capabilities

- `t3-environments`: this device joins Connections on its own, keeps a self-paired host free of duplicate cards, and machines linked in T3 are offered for pairing. The capability comes from the active change `dusk-platform-phases-1-4`, so these are added requirements.

## Impact

- Server: `server/src/t3-host`, `server/src/config.ts`, `server/src/index.ts`, `server/src/onboarding`, `server/src/adapters/t3-history.ts`, a new `server/src/adapters/t3-cli.ts`, `server/src/actions/t3-dispatch.ts`, `server/src/services/t3-mcp.ts`, `server/src/services/provider-catalog.ts`, `server/src/collectors/t3.ts`, `server/src/sync.ts`, `server/src/db.ts` (one `deleteMeta` method), a new `server/src/start.ts`.
- Shared contracts: `packages/shared/src/contracts/environments.ts` and its schema gain linked environments. `packages/shared/src/sorting.ts` formats due times in a given zone.
- Web: `web/src/components/environments`, `web/src/components/onboarding`, `web/src/App.tsx`, `web/src/lib/environments-api.ts`, the time helpers in `web/src/lib/api.ts` and `web/src/components/chat/grouping.ts` and the components that show times (`web/src/components/inbox`, `web/src/components/chat`, `ActivityDrawer.tsx`, `AutomationSettingsView.tsx`, `CommsView.tsx`, `InboxView.tsx`), and `web/vite.config.ts`, which pins the zone tests run in.
- Docs and harness: `README.md`, root `package.json`, `pnpm-workspace.yaml`, `scripts/lib/synthetic-app.mjs`, `scripts/e2e-smoke.mjs`.
- No database migration beyond one new settings table in the environment store. T3 storage stays read-only. This device's own pairing asks T3 for `access:read`, and only when T3 advertises peer links; pairings of other machines ask for nothing new.
