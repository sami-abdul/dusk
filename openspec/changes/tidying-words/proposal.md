## Why

Setup and Settings no longer offer tidying without a plan. The notes and cards around it still speak of it: "only the fixed rules run", "The fixed rules still run". Nobody who reads that was ever told of any fixed rules, so it reads like a second kind of tidying that they could choose or are missing.

## What Changes

- While no plan is picked, Settings and the Needs You card say one sentence: "Tidying waits for you to pick a plan. Nothing is sent to a model until you do."
- While no plan can serve, Settings says "None of your plans can tidy right now", and the Needs You card gives the reason for each plan.
- A run whose plan is no longer picked says that nothing more was sent to a model.
- A run that failed says why in plain words. "The automation provider failed or timed out" becomes "The plan gave no answer in time, or its program stopped with an error". When nothing could be started it says "Tidying could not start this plan. Check it in T3, or pick another plan."
- The words are the ones setup uses, a plan and not a subscription, also in Command-K.
- A run that cannot start because the disk is full or too many programs run says so, and does not send the person to T3.
- What an earlier version stored in the old words is reworded once, when Dusk starts: the note, the list of runs with the reason why one failed, and the two cards. A card that a person closed stays closed.

What tidying does stays as it is.

## Capabilities

### New Capabilities

### Modified Capabilities
- `background-tidying`: what a person reads about tidying names no rules.

## Impact

- `server/src/services/automation.ts`: the notes, the two cards and one reason of a run.
- `server/src/services/automation-llm.ts`, `server/src/comms/summaries.ts`: why a run failed or ended early.
- `server/src/db.ts`: other words for a stored card, with what the person did to it kept.
- `web/src/components/CommandPalette.tsx`: the line under the settings entry.
