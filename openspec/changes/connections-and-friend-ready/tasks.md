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

## 8. Round 3 review fixes: five rules

- [x] 8.1 Rule 1: decide in `wait()` in `server/src/t3-host/aggregator.ts` alone whether a stream ask of this device shows, with a fixed 15 second bound from first sight; run every read through `runReader` in `server/src/adapters/t3-history.ts`, which kills the reader's process group at its bound and when the server closes; accept only the exact check row; key checks by the reader's identity and content; and delete the held-ask cache and the alert special case, with a matrix test over ten readers and a test that closes the server during a setup preview
- [x] 8.2 Rule 2: bound the reader check at 5 seconds, below the 15 second pairing deadline, and store a pairing over T3's interface with local history off when the check fails, with a matrix test over local and link pairings and sleeping, failing and working readers
- [x] 8.3 Rule 3: make `withoutReader()` in `server/src/onboarding/scanner.ts` the only path to the sample, keep no sample or connecting result in the cache, skip a reader that fails its check, and return the lists that arrived with a note; in `web/src/components/onboarding/OnboardingFlow.tsx`, read again from one effect only while the import screen is open, for one minute of waiting, then say so and offer Scan again, with matrix tests on both sides
- [x] 8.4 Rule 4: make the data folder's environment ID this device's identity in `thisDeviceIdentity()` in `server/src/config.ts`, applied by `loadConfig` and `createApp`, and name the real reason in every refusal for a folder not named `userdata`, through settlement, the pending-request read and the MCP operations, with tests
- [x] 8.5 Rule 5: show a store card as this device's only when the T3 in its thread link is this device or no machine here, in `ownCard()`; never register the `local` placeholder on its own; and mark every disconnect by environment ID, with tests over a profile switch, an unreadable identity and a disconnect that comes back
- [x] 8.6 Look the `t3` command up each time it is used, and start the five-minute limit only when the command ran, with tests that install the command after startup and fix a command that could not start
- [x] 8.7 Ask for no linked-machine names after a refused list once T3 stopped offering peer links, and cut a label made from a long ID to the name limit, with tests
- [x] 8.8 Say in the README when `npm install -g pnpm` needs `sudo` and that npm's install-scripts warning is safe to ignore, and deny `@ui-sdk/core` its agent skills in `pnpm-workspace.yaml` so pnpm 12 lists nothing awaiting approval, checked with pnpm 10, 11 and 12
- [x] 8.9 Lay out a failed pairing in `web/src/components/onboarding/ConnectT3Step.tsx` as one message with Try again and a note under it; hide the subagent count while connecting; follow the server's `thisDevice` flag in the route badge; count only a paired, online device as live on the setup map; read the machine list again while a machine connects; and pair from the step markers too, with tests
- [x] 8.10 Test the upgrade from `main` through a restart: one pairing, one code, one session, one card for an open ask and no new alert

## 9. After round 3

- [x] 9.1 Hold a failed run's placeholder with a stored card for the FAILED report it names when T3 gives nothing to tie that report to the run, so the upgrade from `main` keeps an old failed run one card with no new alert, with a test that restarts
- [x] 9.2 Key each setup scan by the machines paired, and whether each is off, so a read after a pairing or a change in Connections never joins or reuses an older scan, with a test
- [x] 9.3 List a machine turned off in Connections as paired and off, so setup says it is off and never shows the sample for it, with a test
- [x] 9.4 Catch a read whose rows the sync cannot use in `collectFromT3`, so the sync reports the reader as broken and never throws, with a test
- [x] 9.5 Say in the README that one Dusk data folder serves one T3 profile, scope the five rules to that in the design and specs, and list the four profile-switch cases as known limits
- [x] 9.6 Hold a report's card only for the run it was first held for, so a later run that fails before it starts gets its own card and one alert, with tests with and without the first run's start known

## 10. One T3 profile per data folder

- [x] 10.1 Bind the inbox to the T3 profile of this device's first local pairing, kept as `profile` in `t3_environment_settings`, only to an ID T3's folder names, and take it at startup from the machine stored with a local route on an install that has none
- [x] 10.2 Refuse another profile, and a bound one whose ID cannot be read: no reader, no `t3` command, no MCP call, no local discovery, pairing or renewal, and no loopback route, with the bound machine offline and its cards its own
- [x] 10.3 Carry the state on `GET /api/environments` and in Health as `t3:profile`, and show the server's message in Connections and on setup's connect screen
- [x] 10.4 Keep the `local` placeholder and runtime ID adoption for an install with no binding only, and drop a stored placeholder on a bound one
- [x] 10.5 Remove the branch of `ownCard()` the refusal makes unreachable, for a card filed under another paired machine's ID, keep its check for a card filed through the placeholder, and turn the profile-switch tests into refusal tests
- [x] 10.6 Run the four former known limits to the refusal, and keep a fresh install, the upgrade from `main`, a T3 restart on the same profile and the operator's disconnect working, with tests
- [x] 10.7 Replace the README's profile line with the refusal and what to do, state the binding as a requirement, and move the four cases from Known limits to scenarios
- [x] 10.8 Test that the upgrade from `main` keeps the operator's settings and drafts, this device's name, route and local history choice, other machines' removal marks, upkeep settings, the setup draft and a draft reply, through a restart, and adds only the binding

## 11. Small fixes before sharing

- [x] 11.1 Give a failed run's card no summary or body from another run's FAILED report: the run's own report, or an untied one until the store shows another run holds it, else "Run failed", with tests on a paired machine and on the upgrade from `main`
- [x] 11.2 On an install not bound yet, treat the operator's deletion of the placeholder as removing this device, so it never rejoins on its own under the ID T3 writes later, and let the operator's own pairing of this device clear both marks, with a test
- [x] 11.3 Before setup, read quiet hours as setup's default night, 22:00 to 08:00, in the host's own zone instead of 22:00 to 07:00 in Karachi, keeping hours `workspaces.json` names, with a test
- [x] 11.4 Run the server suite with an empty home folder and none of the T3 or inbox variables, so no test reads this host's settings, trackers, kit or T3, and give the source-closure test its reads in process so its pace no longer hangs on starting 45 processes
