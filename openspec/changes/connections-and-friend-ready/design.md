## Context

`registerEnvironmentRoutes` in `server/src/t3-host/routes.ts` restores the stored environments and nothing else, so `t3_environments` stays empty until someone pairs by hand. The aggregator already merges a self-paired device: its own store wins ask by ask through `heldLocally`, and push alerts share one key. That rule still lets the paired stream show an ask the store has not read yet, and a failed run's placeholder that the local reader never files.

T3 0.1.17 serves `peerLinks.names` (scope `orchestration:read`, `{ links: { environmentId, label }[] }`) and `peerLinks.list` (it needs `access:read`, which Dusk's sessions did not hold before this change, and adds `urls` and a `status` of `reachable`, `unreachable` or `expired`). T3's default folder is `~/.t3`, with runtime state under `userdata`, and `T3CODE_HOME` or `--base-dir` move it.

## Goals / Non-Goals

Goals: an existing host shows this device in Connections without a click; a fresh install asks first; no ask shows twice; another person can clone, build and start the app on macOS or Linux.

Non-goals: asking remote machines for wider scopes, renewing sessions through T3's renewal protocol, pairing a discovered machine without its own pairing code, and changing how agents' own deadline text is parsed.

## Decisions

### This device joins on its own

- Gate: the install is `existing`, or setup was completed, and no stored environment has a `local` route, and the operator has not removed this device. A fresh install that is not finished, or was skipped, never pairs on its own.
- The removal mark lives in a new `t3_environment_settings` table that `EnvironmentStore` owns. `DELETE /api/environments/:id` writes it in the same savepoint that deletes this device. Any explicit pairing of this device clears it.
- Order: T3's interface first (`discoverLocal`, then `localCredential`). When that fails, compatibility mode, but only when local history can really be read: the `t3-history` reader exists and T3's database files are there. Otherwise nothing is stored and the attempt is retried.
- A device paired this way keeps `localFallback` on when local history is readable, so a dropped socket falls back to the reader and the command line, as before the change.
- Name: the label T3 reports, else the host name, else `This device`.
- Timing: once at startup, again when setup is completed, then on the 15 second refresh with backoff up to five minutes while the gate holds and nothing is stored. It also renews this device's session through the command line when the session is rejected or ends within ten minutes. After a pairing through the command, the automatic check waits five minutes before the next; after a pairing for local history it looks for T3 again in 30 seconds. Startup and a completed setup check at once.
- The install gate is a function passed in from `server/src/index.ts`, so `server/src/t3-host` does not import onboarding.

### One identity for this device

- `loadConfig` reads `environment-id` from the resolved data folder, not from `~/.t3/userdata`.
- When the ID is still `local` because T3 had not written it yet, the first verified local discovery adopts the real ID on the shared runtime config object, so the collector, the aggregator and the routes agree from then on. A stored compatibility-only host named `local` is removed, and the next registration pairs the real ID.
- `merge()` drops a live run's scoped key for a thread the local store holds whatever this device's status is. Only the live overlay waits for `online`.

### No ask twice

- While the local reader can read this device's history, the aggregator drops every ask the paired stream raises for this device: no card, no push, no reply target. The store's cards are the only cards for this device, exactly as before it was paired. Live run state, models and the reply route still come from the stream.
- Without the reader, nothing changes: the stream is the only source and keeps its asks, with `heldLocally` as today.
- Compatibility mode now requires the reader too, because without it nothing reads local history and the status would claim a working route.
- A compatibility pairing over an existing local RPC route keeps that route and its session and only turns `localFallback` on. Before, a stopped T3 plus a leftover database file replaced the route and deleted the session.
- Without the reader, `runT3Sql` returns an error at once instead of starting a missing program, and sync clears `t3_coverage`, so the inbox shows no partial-coverage banner. It still reports an error, so sync never reads the absence as every thread settled.

### Linked environments

- The adapter calls peer links only when the descriptor's `capabilities.peerLinks` is true. T3 answers an unknown request tag with a `Defect` frame, which closes Dusk's socket, so an older T3 is never asked.
- `RpcClient.peerLinks()` asks `peerLinks.list` first and remembers a refusal for the life of the socket, then falls back to `peerLinks.names`. `peerLinks.list` needs `access:read`, which this device's own pairing now asks for; remote pairings keep their scopes. A refusal of both leaves the list empty.
- Each link is parsed at the wire: `environmentId`, `label`, `status`, and each URL reduced to its origin and classified with the route rules of `transport.ts`. Anything that fails the checks is dropped. Access mode, link dates and errors are not read.
- The adapter refreshes links on connect and then at most once a minute. `GET /api/environments` shows, under each machine, the links whose ID is neither paired here nor this device, and `summary.discovered` counts distinct IDs.
- Pair opens the add-machine dialog on Direct pair with the expected environment ID and name, and with the first route hint as the address. The server already refuses a pairing whose machine answers with another ID.

### Running elsewhere

- `t3DataDir`: `T3_DATA_DIR`, then `t3DataDir` in `workspaces.json`, then the first of `$T3CODE_HOME/userdata`, `~/.t3/userdata`, and on macOS `~/Library/Application Support/T3 Code/userdata`, `.../t3-code/userdata` and `.../t3code/userdata` that holds `environment-id`, `server-runtime.json` or `statev2.sqlite`. This is a fixed list, not a disk search. With no match it stays `~/.t3/userdata`.
- `t3CliBin`: `T3_CLI_BIN`, then `t3CliBin` in `workspaces.json`, then `t3` on `PATH`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.t3/userdata/bin` and the found data folder's `bin`, the first executable file.
- `localCredential` passes `--base-dir` only for a folder named `userdata`, because the option names the folder above `userdata`. For any other name it does not run the command and says to pair with a link from T3. A missing command says the same.
- Setup pairs this device when the operator presses continue on the connect screen in a first run and this device is not paired yet. A failure stays on the screen with the reason, and a second press continues. The import preview treats a connected machine with no threads as an empty T3.
- `server/src/start.ts` checks `process.versions.node` before it imports the server, because a static import of `node:sqlite` fails before any check can run. `pnpm start` runs it. `node server/dist/index.js` still works for service units that call it.
- Time: the web app formats through helpers that take a time zone, defaulting to the viewer's own. Due chips, chat days, snooze times and activity times drop the fixed `PKT` label. Quiet hours without a zone use the server's zone. The push gate's internal PKT hours and the parsing of agents' deadlines stay as they are.
- `pnpm-workspace.yaml` lists `esbuild` in `onlyBuiltDependencies`, so pnpm 11 does not stop on an ignored build script.
- The e2e harness points `t3DataDir` at an empty temporary folder, so it never reads the operator's own T3 folder, and it looks for Chrome, Chromium and Edge in their macOS application folders too.

## Risks / Trade-offs

- New asks on a self-paired host with the reader appear on the reader's next sync rather than at once. This keeps the host as it was before it was paired.
- Renewing this device's session mints a pairing token through the command line, which adds a client in T3's Sharing & access list each time. Renewal runs only when the session is rejected or about to end, and the automatic check runs it at most once every five minutes.
- Route hints exist only when the session may read `peerLinks.list`. Without them, Pair asks for a pairing link.
- Due chips lose the explicit `PKT` suffix. On a host set to Pakistan time the clock reads the same.
