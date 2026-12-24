## Why

After an action in the Inbox a person loses their place. Done, Snooze or an answer in the middle of the list opens the top card and leaves the list where it was, so no row looks chosen. A row that leaves keeps its space while it fades, then the rows below slide over each other. The notice bends an old picture of the page and covers the list, Snooze has no Undo, and after an answer sent from the keyboard every key is dead until Esc. Tabs, a reload and Reopen lose the open card. The filter and the search say things that are not true, and rows repeat what their heading says.

## What Changes

- **Which card comes next.** When the open card leaves, the next one below it in the list opens, and the list scrolls to it. Each tab and workspace keeps its open card and its place. Reopen goes to Open with that card open. A reload brings back what was open.
- **Rows that leave** give up their place at once, headings move with the rows, and choosing a row never changes its height. Another tab, workspace, thread or filter shows its list without moving rows.
- **Notices** say what happened and to which card. Done, Snooze, Hide, Reopen and a batch can be undone from the notice and with a key, and Undo opens the card again. They stand in the free space of the sidebar on a computer, and never draw the page. A failed action says what is wrong and what to do.
- **Hide** hides the card at once, on every kind of card, and its notice offers a rule that hides later ones as well. Settings lists each rule as a sentence with the name of its thread, and takes a rule by words.
- **Keys** for Snooze, the tabs, the list filter, Open in T3 and Undo. Every listed key works in every tab, in Select mode and with a filter on, and right after an answer. The list of keys uses the words on the screen.
- **Filter and search.** A filter without a hit says so once, offers the tabs that do have a hit, and Esc clears it. Search finds snoozed and closed cards, says which they are, and always shows something for Enter.
- **Rows** show the thread and the machine apart, a deadline only when there is one, when a snoozed card returns, and when and how a card was closed. An open card says when its thread has a newer question.

## Capabilities

### New Capabilities
- `inbox-list`: which card is open, where the list stands, what a notice says, and the keys of the Inbox.

### Modified Capabilities
- `command-inbox`: rows no longer say "Urgent" under that heading or "No deadline", a notice has Undo for Snooze and a batch in plain words, the list of keys, and a rule comes from the notice after Hide.

## Impact

- `web/src/components/InboxView.tsx`, `web/src/components/inbox/InboxQueue.tsx`, `web/src/components/inbox/CardDetail.tsx`, `web/src/components/CardGlassToaster.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/components/ShortcutsModal.tsx`, `web/src/App.tsx`, `web/src/lib/shortcut-guard.ts`.
- `web/src/components/settings/RulesSection.tsx`, `web/src/lib/rules.ts`.
- `server/src/db.ts`: a card hidden by hand keeps the time it was hidden, and a rule keeps the name of its thread. `server/src/index.ts`: a rule is made by its own request, and no longer together with Hide.
- `DESIGN.md`, `README.md`, `scripts/e2e-smoke.mjs`.
