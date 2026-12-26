## Why

To let Dusk read WhatsApp on a Mac, a person gets a short list of text that ends with "Restart Dusk" and "press Try again". They run a small program and see only its page, so "restart" means nothing to them, and on a Mac where the permission was on the chats came without one. The list names "Node.js", which macOS shows as `node`. It also does not fit macOS 27.3, where the settings link no longer opens the right page and the permission takes more presses.

Two faults sit behind the same screen. While macOS shows its own question about WhatsApp's folder, the read holds the whole server and every page stops. And installing the login service right after removing it can fail, because launchd is still letting go of the old copy.

## What Changes

**Restart (first pull request)**

- Dusk can restart itself from the page, in the same process, whether it runs in a terminal, under launchd or under systemd. The page says so, waits, and carries on where it was. When Dusk cannot do it, the page gives the exact command.
- The setup message that promised something "on the next restart" gets that button.
- Stopping Dusk works while macOS holds a file open.
- `scripts/keep-running.sh` waits for launchd to let go of the old copy and tries again when it is not ready.

**WhatsApp (second pull request)**

- One numbered list of steps. The current step is an open card with one action and its button, and the others are one line each. The program carries the name macOS lists, with a drawing of its row. The steps fit the version of macOS.
- No restart step. Dusk looks every few seconds while the panel is open and when the person comes back to the window, and moves on by itself. "Restart Dusk" shows only when the person has switched the permission on and reading still fails.
- Every other state says what is wrong and has one next step: not installed, not signed in to, no chats, busy, a newer format, permission taken away, and macOS asking.
- The chat list has select all, search, select all in a search and clear, keeps unsaved picks, and stays quick with thousands of chats.

## Capabilities

### New Capabilities

### Modified Capabilities
- `whatsapp-mac`: the permission steps, the states, the checks and the chat list.
- `command-inbox`: restart from the page, stopping, and the Mac service script.

## Impact

- `packages/shared/src/restart.ts`, `server/src/restart.ts`, `server/src/index.ts`, `server/src/onboarding/routes.ts`, `scripts/keep-running.sh` with `server/src/__tests__/keep-running.test.ts`, `web/src/components/restart/`, `web/src/components/onboarding/useOnboardingController.ts`.
- `packages/shared/src/whatsapp.ts`, `packages/shared/src/comms-people.ts`, `server/src/adapters/whatsapp-mac.ts`, `server/src/adapters/macos.ts`, `server/src/adapters/guarded-open.ts`, `server/src/whatsapp/`, `server/src/sync.ts`, `web/src/components/whatsapp/`, `web/src/lib/whatsapp-api.ts`, `web/src/lib/restart-api.ts`, `web/src/components/rich/CopyAction.tsx`.
- Setup, where the steps open in a row: `web/src/components/onboarding/ConnectorsStep.tsx`, `web/src/components/onboarding/OnboardingFlow.tsx`, `web/src/components/onboarding/flow-state.ts`.
- `web/src/components/access/SignInPage.tsx`, which asked for a restart, and `scripts/lib/made-up-whatsapp.mjs`, which puts a made-up WhatsApp on a throwaway Mac.
- macOS itself cannot be run here. Its parts are tested against recorded answers and fakes, and a prompt for a check on a real Mac covers the rest.
