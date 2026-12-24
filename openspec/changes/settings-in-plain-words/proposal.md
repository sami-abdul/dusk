## Why

Someone who is new opens Settings in the first ten minutes. The first page speaks to a programmer: "Automated maintenance", "Reconcile open cards", "Triage degraded health checks", "Close superseded asks". Setup asked the same person a minute earlier to "Let Dusk tidy up". An area of work is a "Workspace" in the menu and a "Context" in Settings, so one thing looks like two.

## What Changes

- An area of work is a workspace everywhere: in the menu, in Settings, in Workstreams, on the screen that says all of them are hidden, and in the docs.
- Settings calls it tidying, as setup does. The four things that tidying does each say what happens: "Clear old asks", "Clear answered conversations", "Watch tools and sign-ins", "Summarize who waits".
- A run says what it did in the same words: "Cleared 2 old asks." in place of "Closed 2 superseded or resolved cards." What an earlier version stored is shown in today's words.
- The first tab of Settings is called "General". It holds alerts and workspaces too, which "Automation & Rules" did not say.
- Command-K offers "Settings" with what is in it, and "Open recent activity" says what that shows. "Check everything now" replaces "Sync all connectors & threads now" there and "Sync now" in the side bar, as Health and Connections already say "Check now".
- With every workspace hidden the filter by workspace says "None visible", no longer "All visible".
- Two sentences that were not true: a press on "Tidy now" while tidying runs already said that it failed, and with tidying turned off the summaries asked for a plan that was picked.

What tidying does, what hiding a workspace does, and the setting `context` in `workspaces.json` stay as they are.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: the words on Settings' first page and in Command-K.

## Impact

- `web/src/components/AutomationSettingsView.tsx`, `settings/ContextsSection.tsx`, `settings/AllContextsHidden.tsx`, `workstreams/ContextPicker.tsx`, `WorkstreamsView.tsx`, `CommandPalette.tsx`, `App.tsx`: words.
- `web/src/lib/pr11-api.ts`: a second copy of the old task names goes.
- `server/src/services/automation.ts`: the names, the results of a run, and stored words.
- `server/src/contexts/`: one message.
- `packages/shared/src/contracts/onboarding.ts`: the name of the tab, which a card in Needs You also says.
- `docs/`, `PRODUCT.md`: workspaces in place of contexts.
