## Why

When something in the list is wrong, such as two customers' work in one workstream, a person has to find the menu that puts it right, and do it again for each part. Many never find it. The plan that tidies the list could do it from one sentence, but there is no place to say that sentence.

## What Changes

- A chat with the maintenance agent, which is the plan picked for tidying. The person writes what is wrong or what should change, and the agent does it.
- A button with a speech bubble stands in the row of "Tidy now", on every page, and among the icons at the top of a phone. The key A and an entry in Search open it too.
- It opens at the right, over the page, and stays while the person goes from page to page. The page beside it can still be used. Escape closes it. On a phone it fills the screen.
- The box says what the words are about: the card or the workstream that is open, or what the person pressed. A cross takes that away.
- Each thing that was done is a line with "Undo", and the page behind the chat shows it at once. A question back has buttons. An agent that was started in T3 is a line that leads to its card.
- What is written while Dusk does not answer waits in the conversation and goes out by itself, as a reply to a card does.
- "Tell the maintenance agent" stands at the head of each card, behind More on a phone, and in the menu of each workstream, of each group, and of each repository and project in a panel. It opens the chat with that thing in the box.
- Settings lists, under Tidying, what the person told the agent about their work in general, each with a way to change and to remove it.

What the agent can do, how it asks the plan and what it may never do belongs to the server and has a change of its own. This one is the page.

## Capabilities

### New Capabilities
- `maintenance-chat`: where the person talks to the maintenance agent, what they see of its work, and what it remembers.

### Modified Capabilities

## Impact

- `packages/shared/src/maintenance-examples.ts`, with `packages/shared/src/index.ts`, `packages/shared/package.json` and `packages/shared/README.md`: the three examples, made from the person's own list. The contract, `packages/shared/src/contracts/maintenance.ts`, belongs to the change of the server.
- `web/src/components/maintenance/`: the chat, its button, its box, "Tell the maintenance agent" for a card, and the lines of what was done.
- `web/src/components/settings/RememberedSection.tsx`, `web/src/components/AutomationSettingsView.tsx`: the list under Tidying.
- `web/src/lib/maintenance-api.ts`, `web/src/lib/maintenance-chat.ts`: the requests, and one state for the button, the menus and the chat.
- `web/src/lib/live-events.ts`: the event that says the conversation changed.
- `web/src/lib/sending.ts`: the time between two tries, which words of the chat that wait for Dusk keep as well.
- `web/src/lib/chunk-recovery.ts`: a part of the page that was loaded ahead opens without a placeholder.
- `web/src/App.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/components/ShortcutsModal.tsx`, `docs/shortcuts.md`: the button, the key, the entry in Search, and where a line of an answer leads.
- `docs/features.md`, `README.md`: what the maintenance agent does, where it stands, and what leaves the computer for the picked plan.
- `scripts/e2e-smoke.mjs`: one browser smoke flow through the chat, its Undo and the remembered sentences in Settings.
- `web/src/components/workstreams/WorkMenu.tsx`, `web/src/components/workstreams/WorkstreamsPage.tsx`, `web/src/components/workstreams/useWorkJump.ts`: the entry in the menus, what is open, the way to a group, and the place that the panel shares with the chat.
- `web/src/components/inbox/CardDetail.tsx`, `web/src/components/inbox/AlertCard.tsx`, `web/src/components/inbox/PhoneCardHead.tsx`, `web/src/components/InboxView.tsx`: the same for cards.
- `web/src/components/chat/ChatBubble.tsx`, `web/src/components/chat/ChatThread.tsx`, `web/src/components/chat/OutgoingRows.tsx`: parts that the chat shares with the cards.
- `web/src/components/NewCardNotices.tsx`: a notice of a new card stands next to the open chat, not on it.
- `web/src/lib/key-scope.ts`, `web/src/lib/newest-page.ts`: a key pressed on the page beside the open chat still belongs to the page, and an open chat does not hold back a newer version of the page.
- `web/src/lib/location-links.ts`: the places in Settings by name, for an answer and for Search to lead there.
- The tests of these, in the folder `__tests__` beside each.
