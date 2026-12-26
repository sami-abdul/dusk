## Why

The reply field of every card has a "Lane" button with "min lane" and "max lane". A lane is a word of the `wattson-t3` kit: its hooks read it from a message and hold the agent to a budget. An agent on a computer without that kit does not know the word. There the button offers something that does nothing, and a person who presses it sends their agent a line it cannot understand.

## What Changes

- The "Lane" button shows only on a computer that has the kit. Everywhere else the reply field ends with the plan and the model.
- Without the kit no message to an agent carries a lane, also when a page that was open before the update still sends one, or a person chose one before the kit went.
- Dusk finds the kit the way it finds every tool that only some computers have: through an adapter that looks for one folder. A kit that is installed later shows the button without a restart.
- `GET /api/health` lists `lanes` with the other optional tools, and `docs/settings.md` names it in their table.
- The picture in the README shows the reply field as a newcomer sees it.

On a computer with the kit nothing changes. That holds for cards of another, linked computer too: T3 does not say what is installed there, so they go by the computer Dusk runs on. The change `one-kind-of-card` takes the lane off those cards.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: the reply field offers a lane, and an answer carries one, only where the agents know lanes.

## Impact

- `server/src/adapters/lanes.ts` (new), `types.ts`, `registry.ts`: the adapter.
- `packages/shared/src/types.ts`, `schemas.ts`: the name `lanes` among the optional tools, and `lanes` in the state of the page.
- `server/src/sync.ts`, `server/src/index.ts`: the state says whether there are lanes, and an answer goes without one where there are none.
- `web/src/components/composer/PromptComposer.tsx`: one condition. `useCardReply.ts` and `web/src/components/inbox/CardDetail.tsx`: a lane that was chosen before stays behind.
- `scripts/readme-picture.mjs`, `docs/inbox.webp`, `docs/settings.md`.
