## 1. Specification

- [x] 1.1 Write the proposal, design, specs and tasks, and check that `openspec validate connect-tools-in-setup --strict` passes

## 2. Server

- [x] 2.1 Add the setup list, the check's plan and result, the connect request and the `api_key`, `gh_cli` and `settings_file` auth modes to `packages/shared/src/contracts/connectors.ts`, with schema tests where the package has them
- [x] 2.2 Add `server/src/adapters/gh-cli.ts` (`gh auth status`, login only) and `server/src/adapters/agent-mcp-files.ts` (fixed paths, names and service matches only), with tests on temporary folders
- [x] 2.3 Read `tools.agentMcpServers` on this device's paired session in `server/src/t3-host/rpc-client.ts`, `adapter.ts` and `routes.ts`, keeping names, transport, host and agent names only, with a test against the mock T3 server
- [x] 2.4 Add `server/src/connectors/api-keys.ts` (per-service key settings, request building, setup order) and `server/src/connectors/machine-check.ts` (plan, consent, matching, in-memory result), with tests that no secret value survives
- [x] 2.5 Add `GET /api/connectors/setup`, `POST /api/connectors/machine-check` and `POST /api/connectors/:id/connect` in `server/src/connectors/routes.ts`, and make the health monitor, public items and revoke handle key, CLI and settings-file connections, with route tests
- [x] 2.6 Remove connector intents from the onboarding contract, store, schema and commit, keeping old stored preferences loadable, with tests

## 3. Web

- [x] 3.1 Add `web/src/components/connectors/service-logos.tsx` with Simple Icons paths and a neutral tile for services it lacks
- [x] 3.2 Rebuild `web/src/components/onboarding/ConnectorsStep.tsx`: new line under the title, no disk-sweep line, the check with its plan, every service with an inline Connect, honest T3 wording; drop the intents from `OnboardingFlow.tsx`, `App.tsx` and `live-sources.ts`
- [x] 3.3 Show the connect method and remove setup picks in `web/src/components/connectors/ConnectorsView.tsx`, and say Dusk could not ask T3 when the bridge is unavailable
- [x] 3.4 Update the onboarding and connectors tests, and the UI test harness where it reads step 4

## 4. Checks

- [x] 4.1 `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui` and `openspec validate --all --strict` pass
- [x] 4.2 Capture before and after screenshots of step 4 and Settings, Connectors with `scripts/capture-screens.mjs`
