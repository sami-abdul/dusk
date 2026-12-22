## Why

An independent review of main at 29f8b29 found two holes that block sharing the app. A packaged server trusted the Vite dev server's origins whenever `NODE_ENV` was not `production`, and neither `pnpm start` nor the launchd agent sets it, so any page served on those ports could read conversations and drive the reply confirm flow. On a Mac, `scripts/keep-running.sh` stopped whatever launchd job held its label, even one loaded from another plist, and its uninstall reported success when launchd refused to stop the job.

## What Changes

- The server trusts the dev server's origins only when `pnpm dev` opts in with `COMMAND_INBOX_DEV_ORIGINS=1`. Any other start trusts its own pages alone. The unused port 5173 origins are dropped.
- The server refuses to start on an address beyond this machine without `COMMAND_INBOX_API_TOKEN`, since the Host and Origin checks prove nothing there.
- `keep-running.sh` reads the plist launchd loaded the label from before it stops anything, and refuses when that is not its own plist. A failed stop is reported as a failure and the plist is kept.

## Capabilities

### Modified Capabilities

- `command-inbox` trusts only its own pages when packaged, and its Mac service script touches only the job it created.

## Impact

`server/src/index.ts`, `server/package.json`, `README.md`, `scripts/keep-running.sh` and their tests. `pnpm dev` and `pnpm test:ui` keep working. `vite preview` on port 8475 against a server started any other way is refused, so run the server with `COMMAND_INBOX_DEV_ORIGINS=1` for that.
