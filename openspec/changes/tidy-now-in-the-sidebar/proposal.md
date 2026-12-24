## Why

"Tidy now" stands only at the top of Settings, two presses away from the list that it clears. What it did is said in three sentences about the work of each part, so a person has to count for themselves how many cards went, and nothing brings them back. A press in a second window starts a second run next to the first one.

## What Changes

- "Tidy now" also stands in the sidebar, over its full width, above the four icons at the bottom. On a phone it is an icon among those at the top.
- Both buttons are one: the same run, the same words, the same notice. While tidying runs, in this window, in another one or by itself, both say "Tidying…" and start nothing.
- The notice says what came of the press: "3 cards closed" with "Undo", what else was done, or "Nothing to tidy". A card that comes back with "Undo" stays, as one does that a person reopens.
- Without a plan, or with tidying off or paused, what needs no plan runs as before. The notice then says what is missing, and a button opens Settings at the place that changes it.
- When one part fails, what the others closed is still named and can be undone.
- The server takes one run of everything at a time.

What tidying does, and how often it runs by itself, stays as it is.

## Capabilities

### New Capabilities

### Modified Capabilities
- `background-tidying`: where a person starts it by hand, what they hear of it, and one run at a time.

## Impact

- `server/src/services/automation.ts`, `server/src/services/card-dedup.ts`, `server/src/comms/summaries.ts`: one run at a time, and what a run did.
- `server/src/sync.ts`, `server/src/index.ts`, `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`: the state of the page says that tidying runs.
- `server/src/db.ts`, `web/src/lib/api.ts`: both read how a card stood from the shared package.
- `web/src/lib/tidy-now.ts`, `web/src/components/tidying/TidyNowButton.tsx`: the run, its words and the button.
- `web/src/lib/pr11-api.ts`, `web/src/lib/pr11-types.ts`: read the answer to a run.
- `web/src/App.tsx`, `web/src/components/AutomationSettingsView.tsx`: the two places of the button.
- `web/src/components/settings/TidyingPlanSection.tsx`: says when the plans are read, so Settings can go to what stands below them.
- `web/src/lib/card-moves.ts`: takes back what tidying closed.
- `server/src/__tests__/tidy-now.test.ts`, `server/src/__tests__/comms-summaries.test.ts`, `web/src/lib/__tests__/tidy-now.test.tsx`, `web/src/lib/__tests__/settings-race.test.tsx`: the tests.
