## Why

T3 can show a plan as signed in while the step that asks for the tidying plan says "No plan to pick yet". Dusk leaves a plan it cannot use out of the list and does not say so. "Check again" then changes nothing on the screen, so nobody can tell whether it looked.

Two plans fail in other ways. One with variables set in T3, such as another address, runs without them, so tidying may use another account than T3 does. One whose program Dusk cannot find has a card to pick, and then every run fails.

## What Changes

- Every plan that is on in T3 is in the list. One that tidying cannot use stands below the cards with its logo, the reason in a few words, and what to do when something helps.
- Without any card, the list also names the Claude and Codex plans that are off in T3 or whose program T3 cannot find.
- A ChatGPT account that only T3 is signed in to is named, with the way to sign in to Codex itself. Dusk never reads T3's own sign-in.
- A run gets the variables that the plan has in T3. A plan is listed with the reason when T3 keeps one of them secret and it is for the account or the address.
- A Claude or Codex plan without a folder of its own uses the program's usual folder, as in T3. Dusk left it out.
- A plan is listed with the reason when Dusk cannot find its program, or when its Codex sends requests to a provider that tidying cannot use.
- "Check again" shows that it looks, then when it looked last and what it found.

## Capabilities

### New Capabilities

### Modified Capabilities
- `background-tidying`: every plan is listed, and a run uses the account that T3 uses.
- `onboarding`: "Check again" shows that it looked.

## Impact

- `server/src/services/provider-catalog.ts`: the folder, program and variables of a plan, or why tidying cannot use it.
- `server/src/services/automation-llm.ts`: how a run starts a plan, and the same check for the list.
- `server/src/services/maintenance-plans.ts`, `server/src/index.ts`, `server/src/onboarding/scanner.ts`: the plans that are left out, with the reason.
- `server/src/services/automation.ts`: what Settings and Needs You say when the picked plan cannot tidy.
- `packages/shared/src/contracts/onboarding.ts`: the plans that are left out.
- `web/src/components/tidying/`, `web/src/components/onboarding/TidyingStep.tsx`, `web/src/components/settings/TidyingPlanSection.tsx`: the rows and the line beside "Check again".
- `scripts/lib/synthetic-app.mjs`: the made-up plans of the browser checks have a program, because a plan is offered only when its program is there.
- Tests beside each of these.
