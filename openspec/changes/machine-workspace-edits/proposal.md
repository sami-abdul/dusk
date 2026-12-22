## Why

PR 25 gave each paired machine's workspace its own ID and read a choice saved under the old plain ID for the machine, but only when showing the list. Setup's edits compared the saved IDs as they were, so after an upgrade a split left the machines merged and restoring the suggested name brought the old name back. An old machine choice could also move to a project that later turned up with the same name.

## What Changes

- One function, `resolveClusterOverrides`, turns saved choices into the ones that apply to a scan. The list and every edit on setup's step 3 use it.
- When a complete scan holds machines alone, setup saves such a choice under the machine's own ID, so it stays with the machine when a project of that name turns up.

## Capabilities

### New Capabilities
- `machine-workspace-edits`: edits to machine workspaces saved before the upgrade stick, and old machine choices stay with the machine.

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/onboarding.ts`, `web/src/components/onboarding/ImportPreviewStep.tsx`, `onboarding-types.ts` and tests.
- Saved choices are rewritten only by setup's own save, after a complete scan of machines alone, and only to move an old machine ID to the machine's own.
