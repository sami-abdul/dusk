## 1. Specification

- [x] 1.1 Write the proposal, design, spec and tasks, and pass `openspec validate t3-setup-map --strict`

## 2. Server

- [x] 2.1 Add `server/src/adapters/tailscale.ts`, reading online peers from `tailscale status --json`, with tests
- [x] 2.2 Add `server/src/t3-host/setup-map.ts` with route kinds from addresses, the tailnet scan and the map, with tests
- [x] 2.3 Add `setup-map`, `scan-tailnet` and `pair-linked` routes in `server/src/t3-host/routes.ts`, with a test against a fake T3
- [x] 2.4 Add the other paired machines to the snapshot in `server/src/onboarding/scanner.ts`, with a test

## 3. Web

- [x] 3.1 Add `T3SetupMap.tsx` and its API calls, with tests
- [x] 3.2 Show it on step 2 in `ConnectT3Step.tsx`

## 4. Gate

- [x] 4.1 Pass typecheck, tests, build, UI tests and `openspec validate --all --strict`
