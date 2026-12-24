## Why

Two things are wrong on the cards where a person picks the plan for tidying.

- Every plan starts with its smallest model on low effort. Tidying decides what still needs the person, so it should start with a good model.
- A plan is called "Out of room" as soon as one of its limits is used up, also when that limit is the week of a single model that tidying does not use. The same plan shows "55% left" in the reply box.

## What Changes

- Tidying starts with Claude Opus 5.6 on a Claude plan and with GPT-6.3-Astra on a Codex plan, each on medium effort.
- A plan without that model starts with the newest model of the same family. A plan without the family starts with the plan's own default. The card names the model, as it does today.
- A model and a level that the person picked stay as they are.
- The room on a card is the room of the model on that card: what is left of the plan as a whole, and of the week which T3 counts for this model alone. This is T3's own rule.
- While that model has no room and another model of the plan does, the card offers the other one instead of a plan that is out of room.
- "Change model" shows the room of the model picked there. A model without room says "This model is out of room", and when it has room again.
- Health goes by the same limits, for the plan picked for tidying and for its list of plans.
- An answer may take three minutes instead of 45 seconds, because a larger model thinks longer. What it says of a health check counts as long as the check still says the same, also when the check was read again meanwhile.

## Capabilities

### New Capabilities

### Modified Capabilities
- `background-tidying`: the model and level a plan starts with, and what counts as its room.

## Impact

- `server/src/services/maintenance-plans.ts`: which model a plan starts with, and the room of each model.
- `server/src/t3-host/provider-limits.ts`, `server/src/services/provider-catalog.ts`: which limits count for one model, and the model T3 marks as a plan's default.
- `server/src/services/automation.ts`, `server/src/services/automation-llm.ts`: the words for a full model, and how long an answer may take.
- `packages/shared/src/contracts/onboarding.ts`, `packages/shared/src/contracts/onboarding.schema.ts`: a model may have a room of its own.
- `web/src/components/tidying/`: the card shows the room of the model on it.
- `web/src/components/health/`: the words for a full model, and for a plan whose models do not all have the same room.
- `web/src/components/composer/usePlanRooms.ts`: takes those last words from the same place.
- Tests: `server/src/__tests__/maintenance-plans.test.ts`, `server/src/__tests__/onboarding.test.ts`, `server/src/__tests__/t3-own-plans.test.ts`, `server/src/__tests__/automation-and-qa-pr11.test.ts`.
