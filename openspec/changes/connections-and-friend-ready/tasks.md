## 1. Specification

- [x] 1.1 Write the proposal, design, specs and tasks, and check that `openspec validate connections-and-friend-ready --strict` passes

## 2. This device joins on its own

- [x] 2.1 Add the removal mark to `server/src/t3-host/store.ts`, written with the delete of this device and cleared by an explicit pairing, with tests
- [x] 2.2 Require the history reader for compatibility mode in `server/src/t3-host/adapter.ts` and `server/src/t3-host/routes.ts`, and update the legacy projection test
- [x] 2.3 Add automatic registration with backoff to `server/src/t3-host/routes.ts`, gated by the install state passed from `server/src/index.ts`, and run it again when setup completes
- [x] 2.4 Keep this device's stream from adding asks while the reader runs, in `server/src/t3-host/aggregator.ts`, and test that a self-paired host shows one card and one alert
- [x] 2.5 Renew this device's session through the `t3` command when it is rejected or about to end, at most once every five minutes on its own, with tests
- [x] 2.6 Adopt T3's real environment ID at runtime when the server started with `local`, and list a live run once while this device is not online, with tests
- [x] 2.7 Keep this device's T3 route and session when it is paired again in compatibility mode, with a test
- [x] 2.8 Stop starting a missing history reader in `server/src/collectors/t3.ts`, and clear the coverage record in `server/src/sync.ts` so the inbox shows no partial-coverage banner, with tests

## 3. Machines linked in T3

- [x] 3.1 Add linked environments to `packages/shared/src/contracts/environments.ts` and `packages/shared/src/contracts/environments.schema.ts`, with schema tests
- [x] 3.2 Read `peerLinks.list` and `peerLinks.names` in `server/src/t3-host/rpc-client.ts` only when the descriptor advertises them, ask for `access:read` in this device's pairing, keep the links on the adapter, and expose them in `GET /api/environments`, with tests against the mock T3 server
- [x] 3.3 Show linked environments in `web/src/components/environments/EnvironmentsMapView.tsx` and `web/src/components/environments/EnvironmentsListView.tsx`, with a Pair action that opens `web/src/components/environments/AddEnvironmentModal.tsx` filled in, with render tests

## 4. Running elsewhere

- [x] 4.1 Find T3's data folder and command in `server/src/config.ts`, with tests for each override and the macOS folders
- [x] 4.2 Make `localCredential` in `server/src/t3-host/adapter.ts` explain a data folder it cannot name to the `t3` command and a missing command
- [x] 4.3 Add `server/src/start.ts` with the Node.js version check, point `pnpm start` at it in `package.json`, declare `engines`, and allow `esbuild`'s build in `pnpm-workspace.yaml`
- [x] 4.4 Explain a missing T3 Connect client ID in `web/src/components/onboarding/ConnectT3Step.tsx` and `web/src/components/environments/AddEnvironmentModal.tsx`, and use https address examples
- [x] 4.9 Pair this device when setup continues from the connect screen, through `web/src/components/onboarding/live-sources.ts`, and treat a connected T3 with no threads as empty in `server/src/onboarding/scanner.ts`, with tests
- [x] 4.5 Show times in the viewer's zone in `web/src/lib/api.ts`, `web/src/components/chat/grouping.ts` and `packages/shared/src/sorting.ts`, default quiet hours to the server's zone in `server/src/onboarding/apply.ts`, and update the components and tests that name PKT
- [x] 4.6 Point the e2e harness in `scripts/lib/synthetic-app.mjs` at an empty T3 folder, look for browsers in the macOS application folders, and update `scripts/e2e-smoke.mjs`
- [x] 4.7 Add a clean-room boot test with an empty home folder, no kit tools and a mock local T3 server
- [x] 4.8 Add the quick start to `README.md`

## 5. Checks

- [x] 5.1 Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui`, `openspec validate --all --strict` and `git diff --check`, and check that `web/src/components/liquid-glass/` is unchanged
- [x] 5.2 Check the tree for private names, host names, local paths and secrets, and replace realistic message IDs and addresses in `server/src/__tests__/core.test.ts` and `server/src/__tests__/t3-host.test.ts` with synthetic ones

## 6. Review fixes

- [x] 6.1 Name the folder the server found to the history reader (`--db`) and the `t3` command (`--base-dir`) through `server/src/adapters/t3-history.ts` and `server/src/adapters/t3-cli.ts`, with tests
- [x] 6.2 Keep the provider catalog from opening a T3 session before the install gate holds, in `server/src/services/provider-catalog.ts`, with a test
- [x] 6.3 Count local history readable only after a query through the reader worked, start a new local pairing with `localFallback` on when it has, and leave asks to the stream otherwise, with tests
- [x] 6.4 Cancel the server's own check when the operator disconnects this device, and clear the removal mark only on the operator's pairing, with a restart test
- [x] 6.5 Mint codes at most once every five minutes whatever the outcome, let a pairing for local history move to T3's interface at the next check, pair again when T3 moves to another port, and retry with the usual scopes when T3 refuses `access:read`, with tests
- [x] 6.6 Move a stored placeholder to T3's ID at startup, with tests
- [x] 6.7 Read T3 in setup only after a pairing on the connect screen, and wait briefly in the scan for a machine still connecting, with tests
- [x] 6.8 Keep quiet hours an earlier build committed in Pakistan time, call the fallback server time, make the onboarding tests pass in any zone, and test the web time helpers in other zones
- [x] 6.9 Keep the most informative report of a linked environment, find linked environments in the List search, and send the right expected ID from each tab of the add-machine dialog, with tests

## 7. Round 2 review fixes

- [x] 7.1 Refuse every `t3` command and T3 MCP operation when the data folder is not named `userdata`, in `server/src/adapters/t3-cli.ts`, `server/src/actions/t3-dispatch.ts` and `server/src/services/t3-mcp.ts`, with tests that no command runs, and name the fixture T3 folder `userdata` in the suites that run the command
- [x] 7.2 Decide this device by T3's environment ID in `server/src/t3-host/routes.ts` and `server/src/t3-host/adapter.ts`, send `thisDevice` to the web, and use it in Connections and setup, with a restart test onto another profile
- [x] 7.3 Check the reader against T3's own tables in `server/src/collectors/t3.ts` and accept only the row asked for, with tests on a foreign database, a missing column and readers that answer `[]` or a wrong row
- [x] 7.4 Say a paired machine is still connecting in `server/src/onboarding/scanner.ts` instead of showing the sample, keep no such scan, start a new scan on refresh, and read again from setup until the threads arrive, with tests
- [x] 7.5 Start the five-minute limit only when the `t3` command ran, with a test
- [x] 7.6 Check the reader before a pairing of this device is stored, so local history is on after setup, with a test
- [x] 7.7 Hold the stream's asks for this device until the reader's first check answers, and alert them once when it answers unreadable, with tests
- [x] 7.8 Show one Pair for an environment two machines report, and match a search the same way on the Map and in the List, with tests
- [x] 7.9 Drop a linked-machine answer that arrives after T3 changed its capability, with a test
- [x] 7.10 Install pnpm with npm in the README's Quick Start, checked on Node.js 24 and 26
- [x] 7.11 Offer Try again after a failed pairing, pair again on a later visit, and keep the flow where the operator went when a pairing ends late, with tests
- [x] 7.12 Start a pairing link on the Automatic route in `web/src/components/environments/AddEnvironmentModal.tsx`, with a test
