## Context

The MacBook check (read-only, relayed by HQ on 22 Dec) found:

- T3 on macOS writes a shell shim at `$T3CODE_HOME/bin/t3` (`~/.t3/bin/t3`) that runs the desktop app's bundled server with `ELECTRON_RUN_AS_NODE=1`. There is no `t3` on `PATH` and the app bundle has no separate `t3` binary.
- `server-runtime.json`'s pid on macOS is the desktop app, not a `t3` binary. On Linux it is `~/.t3/runtime/versions/<serverVersion>/t3 serve`, and T3 records its launcher shims in `~/.t3/runtime/launchers`, one path per line.
- `~/Library/Application Support/t3code`, `t3code-v2` and `t3code-backend-recovery` are Electron profiles, not T3's data folder.
- The full environment list with routes is only in the desktop app's encrypted `connection-catalog.json`, which also holds T3's tokens. No RPC method or CLI command serves it. The server shares peer links: `peerLinks.list` (management access) and `peerLinks.names` (thread read).

## Decisions

**Look where T3 itself puts the command.** After `T3_CLI_BIN`, the settings file and `PATH`, the lookup tries `$T3CODE_HOME/bin`, the lines of `$T3CODE_HOME/runtime/launchers`, the usual install folders, T3's `userdata/bin`, then on Linux `$T3CODE_HOME/runtime/versions/<serverVersion>/t3` when `server-runtime.json` names a version. Every path is fixed or written by T3; nothing searches the disk. Rejected: running the macOS app bundle directly, because it needs T3's own environment and arguments and the shim T3 writes already does that.

**Name what is missing, from fixed paths.** A new adapter, `t3-install.ts`, returns `ready`, `not_opened` or `not_installed`: ready when the data folder holds T3's files; not opened when only the command, the `bin` shim, the `runtime/versions` folder or a `T3 Code*.app` in `/Applications` or `~/Applications` exists; not installed otherwise. The onboarding state carries it as `environment.t3`, optional so an older client still parses. Rejected: a pid check on each request, because `ready` plus the pairing result already says whether T3 runs.

**One button, one action.** Scan T3 pairs. When T3 is not found or pairing failed, the same place shows `Continue without pairing`, and Try again checks again. The flow remembers that pairing was skipped and shows a one-line note on steps 3 to 5. The note lives in `OnboardingFlow.tsx`, so W1's step files stay untouched.

**Keep running with the OS's own service manager.** `scripts/keep-running.sh install|uninstall|status` writes `~/Library/LaunchAgents/<label>.plist` or `~/.config/systemd/user/<unit>.service` that runs `node server/dist/start.js` from the checkout with the current `node`, restarts on exit and starts at login. It never needs `sudo`. On Linux it prints the `loginctl enable-linger` command for running without a login session rather than running it. Rejected: a `nohup` line in the README, because it dies with a reboot and leaves no way to stop it.

**The map is a separate change.** Showing every machine T3 knows (item 9) and counting their threads in step 3 (item 19) moved to `feat/t3-setup-map`. The findings above about the connection catalog and peer links are kept for it.

## Risks

- A future T3 may move the shim. The lookup keeps every older path, and the not-found message says to open T3 once, which rewrites the shim.
- The launchd and systemd files pin the `node` path at install time; the script says to run install again after changing Node.

## Corrected at archive, 2026-12-22

Later pull requests changed the code after this change merged. Its spec delta was corrected to match main at 816461b before archiving:

- `t3-setup`: the `runtime/versions` lookup runs on every platform, not only Linux as task 2.1 says, and macOS install detection lists the top of the Applications folders.
- `t3-setup`: `Not paired yet` shows only while no machine is live, touch screens say `Tap Scan T3 to pair this machine`, and the text says list rather than card since one-machine-list.
