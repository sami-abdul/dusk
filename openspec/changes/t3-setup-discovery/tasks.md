## 1. Specification

- [x] 1.1 Write the proposal, design, specs and tasks, and check that `openspec validate t3-setup-discovery --strict` passes

## 2. Find T3, keep Dusk running, step 2 wording

- [x] 2.1 Look for `t3` in `$T3CODE_HOME/bin`, T3's `runtime/launchers` and, on Linux, the running server's version folder in `server/src/config.ts`, and drop the `t3code` Electron profile from the macOS data-folder list, with tests
- [x] 2.2 Add `server/src/adapters/t3-install.ts` that returns `ready`, `not_opened` or `not_installed`, carry it in the onboarding state as `environment.t3`, and use it for plain pairing messages in `server/src/t3-host/adapter.ts` and `routes.ts`, with tests
- [x] 2.3 Add `scripts/keep-running.sh` for launchd and systemd user services and a README section, tested in a scratch HOME
- [x] 2.4 Change step 2's line, remove the T3 Connect sign-in-off note from step 2 and `AddEnvironmentModal.tsx`, and show `Not paired yet` and `Press Scan T3 to pair this machine` until pairing, with render tests
- [x] 2.5 Show `Continue without pairing` after a failed pairing or when T3 is not found, add Try again that reads the state again, and show the unpaired note on steps 3 to 5, with tests
- [x] 2.6 Run the gate: typecheck, test, build, test:ui and `openspec validate --all --strict`
