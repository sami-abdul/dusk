## Why

A person whose plan in T3 is Antigravity cannot let Dusk tidy. The list names their plan and says that tidying runs on Claude and Codex plans only.

Tidying sends messages that other people wrote, so a plan may join only when a run on it can do nothing but answer. Claude Code and Codex have options for that. Antigravity has none that switches the person's own set-up off: their instructions, skills, hooks and tool servers load on every start.

## What Changes

- An Antigravity plan that signs in with a Google account can tidy. It starts with Gemini 4 Neon on medium effort.
- A run gets a home folder of its own, so nothing of the person's set-up is there to load. In it are an agent without tools and rules that refuse everything.
- Antigravity says in its first line which agent and which rules it runs with. Dusk gives it the question only when both are right, and stops it otherwise.
- The run uses the sign-in that T3 holds for the plan, through a link. Dusk does not read or copy it.
- Dusk stops a run whose answer is still not in the form asked for after a few tries, since Antigravity would go on for ever.
- Antigravity cuts a question of more than about 190 KB without saying so. Dusk sends it none that long, and puts no more conversations into one question than fit.
- The room on its card is that of the model on it: Antigravity counts its Gemini models apart from the others.
- An Antigravity plan that tidying cannot use is listed with the reason, as the others are. So is one whose program is too old. Dusk asks the program for its version before it lists the plan.

## Capabilities

### New Capabilities

### Modified Capabilities
- `background-tidying`: Antigravity plans can tidy, and a long question goes out in parts.

## Impact

- `server/src/services/antigravity.ts`: new, what a run on Antigravity needs.
- `server/src/services/automation-llm.ts`: starts it, and holds the question back until it may go.
- `server/src/services/provider-catalog.ts`, `server/src/services/maintenance-plans.ts`, `server/src/t3-host/provider-limits.ts`: which of its plans can tidy, the first model and the room.
- `server/src/services/automation.ts`: how many conversations go into one question.
- `server/src/comms/summaries.ts`: somebody whose messages are too long for the plan holds up nobody else.
- `server/src/config.ts`: where T3 keeps the programs it installed itself.
- `server/src/index.ts`: lets the list of plans ask the program.
- `packages/shared/src/contracts/onboarding.ts`: a comment that named only Claude and Codex.
- `web/src/components/tidying/NoPlans.tsx`: the words.
- `server/src/__tests__/`, `server/src/workstreams/found/ask-plan.test.ts`, `web/src/components/tidying/__tests__/`: tests of all of this, with a made-up Antigravity.
- `openspec/changes/every-plan-in-the-list/specs/background-tidying/spec.md`, `openspec/changes/tidying-step/specs/onboarding/spec.md`: words that named only Claude and Codex.
