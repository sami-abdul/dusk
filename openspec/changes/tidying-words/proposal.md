## Why

Setup and Settings no longer offer tidying without a plan. The notes and cards around it still speak of it: "only the fixed rules run", "The fixed rules still run". Nobody who reads that was ever told of any fixed rules, so it reads like a second kind of tidying that they could choose or are missing.

## What Changes

- While no plan is picked, Settings and the Needs You card say one sentence: "Tidying waits for you to pick a plan. Nothing is sent to a model until you do."
- While no plan can serve, Settings says "None of your plans can tidy right now", and the Needs You card gives the reason for each plan.
- A run without a picked plan says that no model was asked.
- A run that failed says why in plain words. "The automation provider failed or timed out" becomes "The plan gave no answer in time, or its program stopped with an error".
- The words are the ones setup uses: a plan, not a subscription.
- A note that an earlier version saved in the old words is dropped at the start. The next pass writes today's.

What tidying does stays as it is.

## Capabilities

### New Capabilities

### Modified Capabilities
- `background-tidying`: what a person reads about tidying names no rules.

## Impact

- `server/src/services/automation.ts`: the notes, the two cards and one reason of a run.
- `server/src/services/automation-llm.ts`, `server/src/comms/summaries.ts`: why a run failed or ended early.
