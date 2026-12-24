## Why

The plan that runs tidying is picked at the bottom of the import screen, under the threads and workspaces, and one is already picked. A person can press Import without noticing that they chose a plan. The text above the list is long. After a second machine is connected, the import screen does not say whether its threads came in.

## What Changes

- Setup has six steps. The new fourth step, right after import, only asks for the plan that runs tidying: one sentence, one large card per plan, and nothing picked in advance. The main button stays off and says what is missing until a plan is picked, then it names the plan.
- A plan that cannot run now is listed with its reason. Its card does not react to a click or the arrow keys. Its own "Pick it anyway" button picks it.
- When T3 has no plan to list, is not connected, or does not answer, the step says which it is and what to do, and offers "Pick a plan later". Needs You asks once a plan appears.
- The Codex and Claude plans that T3 has by itself, without any settings, are listed and can run tidying. Before, Dusk knew only plans that T3's settings file names, and a T3 nobody changed has no such file.
- A double-click on a setup button moves one screen. Before, the second click could skip the next one.
- The import step says what to do on that screen and nothing about tidying. It lists each machine, with how many threads came from it or why none did.
- The import step no longer lists workspaces to rename, merge or split. Nothing used such a choice after setup, and the app kept its own workspaces. What an earlier build saved of them is dropped when setup is read.
- The import step says that asks are easy to miss when newer messages came after them, where it spoke of buried asks. One line says which threads it leaves out. Without any thread it says that there is nothing to import yet.
- A setup that an earlier build left half done past the import step resumes at the new step, once. A finished or skipped setup stays as it is.
- A plan and the agreement to it are saved, and merged between two windows, as one.
- Settings, Automation & Rules shows the same sentence, cards and button.
- When a change in Automation & Rules could not be saved, the note about it stays in sight with its Retry. Before, it stood above the plan cards, often out of sight for a person who had just pressed the button below them.
- A setup card that holds text for screen readers no longer scrolls on into empty space.
- The scan answer says which plan is in use instead of suggesting one, and "Check again" reads T3 again instead of an answer up to a minute old.

## Capabilities

### New Capabilities

### Modified Capabilities
- `onboarding`: the tidying step, the import step's text and machines, and how earlier setups fit six steps.
- `machine-workspace-edits`: retired, since setup has no workspaces to edit.
- `one-machine-list`: the requirement on machine workspaces goes. The list of machines on step 2 stays.
- `background-tidying`: no plan is picked for the person, consent moves from the import step to the tidying step, and Settings asks the same way.

## Impact

- `packages/shared/src/contracts/onboarding.ts`, `server/src/onboarding`, `server/src/services/maintenance-plans.ts`, `server/src/index.ts`
- `web/src/components/onboarding`, `web/src/components/AutomationSettingsView.tsx`, a shared plan card component
- `scripts/check-plan-enter.mjs`, which was `scripts/check-import-enter.mjs`, and `scripts/capture-screens.mjs`
- The scan answer names each machine and its threads, and no longer sorts threads into workspaces.
