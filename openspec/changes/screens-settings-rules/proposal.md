## Why

Whoever presses "Remember and hide" on a card finds the rule in Settings as `Suppress`, `Skip items matching "Garden plan"`, `keyword = "Garden plan"`. Nobody can tell what it does, for which workspace, and whether the card comes back without it. The button that turns it off looks like a label, and the bin deletes it at once with no way back.

The page also grows old while it is open. Tidying ran at 18:05, and the page says "Last run 7m ago" of the run before. Another window turned tidying off, and this one still shows it on.

## What Changes

- Each rule is one sentence: "Hide cards that mention “Garden plan”", "Hide cards from Slack", "Show cards of “Checkout redesign” as Urgent", with its workspace where it has one, and the reason the person gave.
- Each rule has the same switch as everything else in Settings. The bin deletes it, and the notice says how many cards came back and has Undo.
- The part is called "Your rules", and says that sign-ins and broken connections are never hidden.
- Settings follows what happens elsewhere: a run of tidying, a switch in another window, a new pick of the plan.
- "Open Health" leaves the head of Settings. It has its own place in the side bar.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: how the rules a person made are shown, switched off and taken back, and that Settings stays true while it is open.

## Impact

- `web/src/components/settings/RulesSection.tsx` with its words in `web/src/lib/rule-words.ts`, `web/src/components/AutomationSettingsView.tsx`, `web/src/lib/api.ts`
- `server/src/index.ts`: `POST /api/rules` takes the workspace, whether the rule is on, and when it was made, so that Undo brings back the same rule
- `server/src/services/automation.ts`, `server/src/sync.ts` and `packages/shared`: a number in the live state that goes up with each change of tidying
- `openspec/changes/tidying-step`: the name of the page in Settings
