## Why

Somebody who has no T3 yet can go on without it on step 2 of setup. The next screen then asks for a plan and says "Your plans could not be read", because every plan comes from T3 on that computer. From there on a yellow bar says on each screen that this device is not connected. After setup the page Workstreams tells them to choose a plan, and there is none to choose.

None of that is a fault, and nothing they can press helps. They only want to look at their tools.

## What Changes

- While there is no T3 on this computer, setup leaves out the screen for the plan. The count of steps, the marks, Back and the place where setup goes on after a reload go by the screens that are left.
- The yellow bar stays away then. A T3 that is there and closed is another matter: its plans are known, so the screen and the bar are there as before.
- As soon as T3 is on this computer the screen for the plan is back, also while setup is open.
- The Workstreams step says nothing of a plan or of T3 to somebody who has no T3. The page Workstreams and the notice after "Tidy now" say nothing of a plan either, and that page, while it is empty, asks for no thread in T3.
- Settings says why there is no plan: plans come from T3 on this computer, and a plan on another computer cannot tidy here.

A linked computer has plans too, but tidying starts the program of a plan on the computer that Dusk runs on, with the sign-in of T3 there. So its plans do not help, and the screen is left out with a linked computer as well.

## Capabilities

### New Capabilities

### Modified Capabilities
- `onboarding`: which screens setup has without T3, and what the Workstreams step says then.
- `background-tidying`: what Settings and the page Workstreams say while no T3 is there to have a plan.

## Impact

- `packages/shared/src/contracts`: the list of machines says how far T3 is set up here, and the list of plans that there is no T3
- `server/src/adapters/t3-install.ts`, `t3-host/setup-map.ts`, `services/maintenance-plans.ts`, `services/sorting-plan.ts`, `services/automation.ts`, `workstreams/found/ask-plan.ts`
- `web/src/components/onboarding`: `OnboardingFlow.tsx`, `flow-state.ts`, `WorkstreamsStep.tsx`, `work-step.ts`
- `web/src/components/tidying/plans.ts`, `NoPlans.tsx`, `web/src/components/settings/TidyingPlanSection.tsx`, `web/src/components/workstreams/WorkNotes.tsx`, `WorkstreamsPage.tsx`
- `scripts/lib/synthetic-app.mjs`: the made-up app stands for a computer that has T3
- The screen for somebody without T3, the watch for a T3 that turns up, and what Health and Connections say are the change `setup-without-t3`.
