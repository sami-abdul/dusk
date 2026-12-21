## Why

Unpacking a new archive over an older Dusk leaves files the new release removed. From 3e752b6, TypeScript still compiles the old connectors.ts and stops the build.

## What Changes

Document an archive update on macOS and Linux that keeps the old folder, carries data forward and verifies the new app before cleanup.

## Capabilities

### New Capabilities

- `archive-updates`: Instructions for updating Dusk from an archive and going back if needed.

## Impact

README.md only. No runtime or database changes.
