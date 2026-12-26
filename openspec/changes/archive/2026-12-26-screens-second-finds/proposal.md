## Why

An open Settings page grows old. Tidying ran at 18:05, and the page says "Last run 7m ago" of the run before. Another window turned tidying off, and this one still shows it on.

Search finds cards, threads and messages, but not the app itself. "Health", "Comms", "dark", "shortcuts", "github" and the name of a machine find nothing. "Quiet hours" finds Settings and leaves the person at its top. After 14 lines the list ends without a word about the rest.

The list of keys shows `⌘` on every computer, and calls things by words from inside: "Stage approval", "Put the caret in the reply", "Defer and keep the ask open".

## What Changes

- Settings follows what happens elsewhere: a run of tidying, a switch in another window, a plan picked on the phone.
- Search finds each screen, each part of Settings, each machine and each tool by name, dark and light mode, and the list of keys. A part of Settings opens at that part.
- Search says how many hits it leaves out.
- The keys show `Ctrl` on a computer that has no `⌘`, also on the buttons that name a key, and the list says in plain words what each does.
- "Open Health" leaves the head of Settings, because Health has its own place in the side bar. The button for the colours says "Switch to dark mode".
- The page name "Automation & Rules" leaves the spec of tidying. It is called Settings.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: Settings stays true while it is open, Search leads to every place in the app, and keys are named as they are on the computer in use.

## Impact

- `server/src/services/automation.ts`, `server/src/sync.ts` and `packages/shared`: the live state names the time tidying last ran or was changed
- `web/src/components/AutomationSettingsView.tsx`, `web/src/App.tsx`, `web/src/lib/location-links.ts`, `web/src/hooks/useBringIntoView.ts`
- `web/src/components/connectors/ConnectorsView.tsx`, `web/src/components/whatsapp/WhatsAppSetupRow.tsx`, `web/src/components/settings/TidyingPlanSection.tsx`: the page itself goes to a tool and to the plans
- `web/src/components/CommandPalette.tsx`, and the names of the tools in `packages/shared`, which a test holds against the server's list
- `web/src/components/ShortcutsModal.tsx`, `web/src/components/decision/DecisionPanel.tsx`, `web/src/lib/keys.ts`, `docs/shortcuts.md`
- `scripts/e2e-smoke.mjs`: the browser check reads the list of keys and opens a part of Settings from Search
- `openspec/changes/tidying-step`: the name of the page in Settings
