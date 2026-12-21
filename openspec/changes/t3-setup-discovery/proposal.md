## Why

Dusk is meant to be shared: anyone gets the code and sets it up on their own machine with their own T3. The operator's first try on a MacBook showed four places where a newcomer gets stuck on the Connect your T3 screen:

- Dusk did not find T3's `t3` command, because T3 on macOS keeps it at `~/.t3/bin/t3`, a folder Dusk never looked in, and the screen told the newcomer to set `T3_CLI_BIN`.
- Dusk stopped once the agent that started it closed, and the README gives no way to keep it running.
- When pairing failed, the same Scan T3 button went on to the next screen without pairing, and nothing later said this device was not paired.
- The screen says T3 Connect sign-in is off, while the newcomer's T3 has T3 Connect on, and it shows only this device, not the machines their T3 knows.

## What Changes

- The `t3` command is also found where T3 itself puts it: `$T3CODE_HOME/bin` (`~/.t3/bin`), the launcher paths T3 lists in `$T3CODE_HOME/runtime/launchers`, and, on Linux, the binary of the T3 server that `server-runtime.json` names. The old macOS Electron profile folder `t3code` is no longer a data-folder candidate.
- Dusk tells T3 not installed, installed but never opened, not running and command missing apart, and each says in plain words what to do: install T3, open T3 once, or start T3, then try again. Only a `T3_CLI_BIN` path the user set and got wrong is named back to them.
- A new `scripts/keep-running.sh` installs and removes a launchd agent on macOS or a systemd user unit on Linux that runs the built Dusk and restarts it, with a README section.
- Step 2 copy: the line says what pairing does; the T3 Connect sign-in-off note is gone from step 2 and from the add-machine dialog; the card says `Not paired yet` and `Press Scan T3 to pair this machine` until this device is paired.
- After a failed pairing, or when T3 is not found, the main button reads `Continue without pairing` and does that, and steps 3 to 5 say plainly that this device is not paired and replies cannot reach its T3.
- Out of scope here: showing the whole T3 setup on step 2's map and counting every paired machine in step 3's snapshot (items 9 and 19). A separate change on `feat/t3-setup-map` carries them.

## Capabilities

### New Capabilities

- `t3-setup`: finding a newcomer's T3 and its command, telling them plainly what is missing, keeping Dusk running, and what the connect screen says before and after pairing.

### Modified Capabilities

None in `openspec/specs`. The `portable-setup` requirement "Guidance Without T3 Connect" from the active change `connections-and-friend-ready` is superseded by "No T3 Connect Sign-In Note" here.

## Impact

- Server: `server/src/config.ts`, a new `server/src/adapters/t3-install.ts`, `server/src/t3-host/adapter.ts`, `server/src/t3-host/routes.ts`, `server/src/onboarding/routes.ts`.
- Shared: `packages/shared/src/contracts/onboarding.ts` and its schema gain one optional field, `environment.t3`.
- Web: `web/src/components/onboarding/ConnectT3Step.tsx`, `OnboardingFlow.tsx` (connect logic and the unpaired note), `onboarding.css`, `web/src/components/environments/AddEnvironmentModal.tsx`.
- Scripts and docs: a new `scripts/keep-running.sh`, `README.md`.
- No database change. T3 stays read-only; Dusk never reads T3's connection catalog or the Keychain.
