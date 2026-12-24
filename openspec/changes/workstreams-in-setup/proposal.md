## Why

Setup shows a person how many threads came from each of their machines. It does not show what they work on. Someone with work on ten things sees one number and the names of their computers, and learns nothing about what Dusk will do for them.

A plan the person already has can sort that work and give it names a person would use. But setup asks for the plan only after it has shown the threads, so the plan can never help with that screen.

## What Changes

- Setup asks for the plan right after T3 is connected, and shows the work last, before the alerts: sample, T3, plan, tools, work, alerts. The plan can sort while the person connects their tools, and the projects of those tools are known by then.
- Each screen keeps the number it is saved under, whatever its place. A setup that somebody left half done, or a window that the build before left open, comes back on a screen that makes sense, and never past the plan without an answer to it.
- The screen of threads becomes the Workstreams step: the areas of the person's work, each with its workstreams and how many threads, pull requests and tasks they have. No row is a machine, a repository's address or "No project".
- The person can rename, merge and move right there, dismiss a workstream that is out of date, a duplicate or wrong, and write what one is about.
- Without a plan the step says that Dusk can only sort by T3 project, and has a button that goes back to the plan.
- The plan step says what sorting sends: names, titles, numbers and the person's own context, never a message. An agreement from before says nothing about that, so it does not count for it.

## Capabilities

### New Capabilities

### Modified Capabilities
- `onboarding`: the order of the screens, how a setup from the old order continues, and the Workstreams step in place of the screen of threads.
- `background-tidying`: an agreement to a plan says whether that plan may also sort the person's work.

## Impact

- `packages/shared/src/contracts/onboarding.ts`: the order, the saved numbers and the sentence on what is sent
- `server/src/onboarding`: the saved numbers
- `server/src/services/automation.ts`, `sorting-plan.ts`: the agreement kept with the picked plan, and which plan may sort
- `web/src/components/settings/TidyingPlanSection.tsx`: the same sentence, and one press for the plan in use
- `web/src/components/onboarding`: the flow, the Workstreams step in place of `ImportPreviewStep.tsx`
- `scripts/check-plan-enter.mjs`, `scripts/capture-screens.mjs`, `README.md`
- Finding and naming the work on the server is the change `find-workstreams`.
