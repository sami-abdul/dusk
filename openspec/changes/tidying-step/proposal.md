## Why

The plan that runs tidying is picked at the bottom of the import screen, under the threads and workspaces, and one is already picked. A person can press Import without noticing that they chose a plan. The text above the list is long. After a second machine is connected, the import screen does not say whether its threads came in.

## What Changes

- Setup has six steps. The new fourth step, right after import, only asks for the plan that runs tidying: one sentence, one large card per plan, and nothing picked in advance. The main button stays off and says what is missing until a plan is picked, then it names the plan.
- A plan that cannot run now is listed with its reason. Its card does not react to a click or the arrow keys. Its own "Pick it anyway" button picks it.
- When T3 has no plan to list, or the list cannot be read, the step says what to do and offers "Pick a plan later". Needs You asks once a plan appears.
- The import step says what to do on that screen and nothing about tidying. With more than one machine it lists each one, with how many threads came from it or why none did.
- A setup that an earlier build left half done past the import step resumes at the new step, once. A finished or skipped setup stays as it is.
- A plan and the agreement to it are saved, and merged between two windows, as one.
- Settings, Automation & Rules shows the same sentence, cards and button.
- The scan answer says which plan is in use instead of suggesting one, and "Check again" reads T3 again instead of an answer up to a minute old.

## Capabilities

### New Capabilities

### Modified Capabilities
- `onboarding`: the tidying step, the import step's text and machines, and how earlier setups fit six steps.
- `background-tidying`: no plan is picked for the person, consent moves from the import step to the tidying step, and Settings asks the same way.

## Impact

- `packages/shared/src/contracts/onboarding.ts`, `server/src/onboarding`, `server/src/services/maintenance-plans.ts`, `server/src/index.ts`
- `web/src/components/onboarding`, `web/src/components/AutomationSettingsView.tsx`, a shared plan card component
- `scripts/check-import-enter.mjs`, `scripts/capture-screens.mjs`
- The machine list in the scan answer comes from the separate change `keep-linked-machine-threads`.
