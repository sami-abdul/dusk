## Why

Most people who set Dusk up will do it on a Mac, and no test of ours has ever run on one. The Mac parts are built against recorded shapes: launchd, the folders T3 uses there, the Keychain, Full Disk Access. The faults found on a Mac so far were found by hand.

GitHub gives a public repository real Macs for nothing, with a signed-in user and a running launchd. Every run starts from a clean machine.

## What Changes

- A workflow, `.github/workflows/mac.yml`, that runs on GitHub's Macs: by hand on any branch, and by itself when a change to what sets Dusk up on a Mac reaches `main`. Intel Macs are the default, since Apple silicon ones are short.
- Scripts under `scripts/mac-check/` that do on that Mac what a person does: follow the README's blocks word for word, walk through setup in Chrome and in Safari's engine, keep Dusk running with launchd, connect a real T3 for Mac, update and remove.
- Each point is reported on its own. One that fails does not stop the others, the run itself ends green, and the outcome is the commit status `dusk/mac`, a page of results, and pictures and logs to download.
- One command starts the check, waits and prints what broke.
- What breaks on the Mac is fixed here when it is small, or handed to whoever owns it.

## Capabilities

### New Capabilities
- `real-mac-check`: what is checked on a real Mac, and how a person starts it and reads its result.
- `only-what-works-here`: a computer without the optional tools offers nothing that needs them.

### Modified Capabilities
- `command-inbox`: Dusk finds tools that came after its login service, asks Tailscale's Mac app as a command, and `status` says when the service's Node.js is gone.

## Impact

- `.github/workflows/mac.yml`, `scripts/mac-check/`, and small fixes where the Mac shows a fault.
- T3's program for Mac is fetched from its maker's own release during a run. It is never stored in the repository, a cache or a result.
- Results are public, so a run uses no secret, no account and only made-up content.
