## Why

A card opens at once, and its conversation comes a moment later, over a slow network a few seconds later. When it came, Dusk put all bubbles of the conversation up anew. Someone who had already tapped a field in the question of an agent, or in a draft, lost the caret then, a phone closed its keyboard, and what they typed next was gone. The browser test of T3's questions failed on GitHub by the same fault, now and then, and held back other work.

## What Changes

- The conversation joins above the question without putting up again what already stands there. A field that a person is in keeps the caret and all that is typed.
- That field also stays on the screen, at the same height as long as the conversation is long enough, whatever joins or grows above it: earlier messages, the full text of a long question, a picture. Without anyone in a field the card goes to its question, as before.
- "Load earlier messages" leaves the bubbles below it as they are too, so a long message that was opened stays open. Someone who reads on while they come stays where they are.
- On a phone a field in the conversation no longer jumps to the middle when only the row that sends grows below it.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: a field in an open card keeps the caret and its place while the conversation arrives.

## Impact

- `web/src/components/chat/ChatThread.tsx`, `web/src/components/chat/grouping.ts`, `web/src/components/inbox/CardDetail.tsx`, `web/src/components/inbox/place-keeper.ts`, and their tests.
- `scripts/e2e-smoke.mjs` and `scripts/lib/synthetic-app.mjs`: the conversation comes late there, while a person types into a question, a draft and the reply box, which stands in the card below the conversation. So the test meets the case every time and no longer by chance.
