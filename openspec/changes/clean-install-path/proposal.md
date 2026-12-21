## Why

The shared archive extracts into the current directory. New users need a safe place to unpack it and a way to keep the server running after Terminal closes.

## What Changes

- Test a copy without Git metadata or optional tools.
- Write the Mac setup steps first and explain what also works on Linux.
- Add a background launch command that reports readiness and explain how to stop the server. Report onboarding gaps separately.

## Capabilities

### Modified Capabilities

- `command-inbox` supports a first run from a source archive.

## Impact

The README, root scripts and server entry point cover the install path. The walkthrough uses disposable data and leaves the host service alone.
