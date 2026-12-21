## Why

The shared archive extracts into the current directory. New users need a safe place to unpack it and a way to install pnpm without administrator access.

## What Changes

- Test a copy without Git metadata or optional tools.
- Write the Mac setup steps first and explain what also works on Linux.
- Explain what users see before they connect T3. Report onboarding gaps separately.

## Capabilities

### Modified Capabilities

- `command-inbox` supports a first run from a source archive.

## Impact

The README covers the install path. The walkthrough uses disposable data and leaves the host service alone. The restart test checks the first alert separately from the first card.
