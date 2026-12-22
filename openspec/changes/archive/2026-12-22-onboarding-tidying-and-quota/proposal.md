## Why

Dusk is meant to be cloned and set up by anyone who runs T3. Testing setup on a second Mac showed that screens 1 and 3 assume knowledge a newcomer lacks, and that screen 3 reads its numbers from the Wattson kit, which a newcomer does not have. On a Mac with healthy accounts it said "No subscription has healthy quota right now", showed "Quota unknown" on every plan, turned on a rules-only switch and called 855 agent-started threads "subagents".

## What Changes

- Screen 1 explains what the inbox is: Dusk reads T3 threads, pulls out each ask that needs the operator and keeps it until they answer. The line "Open a card to try it; nothing here gets sent." is removed.
- Screen 3 drops the "Read-only until you send" pill, labels the threads it leaves out as threads agents started, and explains background tidying in plain words.
- **BREAKING** The rules-only option for background tidying is removed from the screen, the contracts and the server. A maintenance choice is always a subscription. A stored rules-only choice reads as no choice. Fixed rules still run first on every pass; the subscription takes only the unclear cases.
- Every subscription is listed, with no "more plans" fold, each with its provider's own logo.
- Quota comes from T3: each provider in the paired local T3's `server.getConfig` carries `usageLimits` windows with `usedPercent`. The kit's usage readings are used only when T3 gives no numbers. When T3 says why it has none, the plan says why in plain words.
- Health follows T3's provider status and sign-in state. A plan whose numbers Dusk cannot see is never called out of room.
- Tidying picks the plan with the most room, moves to the next plan with room when the chosen one runs out, and raises one Needs You card when none can serve. An install with no plan set, the live one included, gets that pick on upgrade, and Settings says which plan was picked and why.

## Capabilities

### New Capabilities

- `background-tidying`: which T3 subscription runs Dusk's background tidying, how its quota and health are read from T3, and what happens when it runs out.

### Modified Capabilities

- `onboarding`: screens 1 and 3 copy and the subscription list. The capability comes from the active change `dusk-platform-phases-1-4`, so these are added requirements; the requirement there that offers "rules alone" is replaced by `background-tidying`.

## Impact

- `packages/shared/src/contracts/onboarding.ts` and its schema: `MaintenanceModelConfig` loses `rulesOnly`; `smartDefault` may be null; candidates gain a quota source and note.
- `packages/shared/src/types.ts`: automation settings gain `providerNote`.
- Server: `onboarding/scanner.ts`, `onboarding/apply.ts`, `onboarding/types.ts`, `onboarding/store.ts`, `services/automation.ts`, a new `services/maintenance-plans.ts`, and a `providerLimits` read on the paired T3 RPC client.
- Web: onboarding screens 1 and 3, `import-plan.ts`, a new provider logo file, and the Settings automation block.
