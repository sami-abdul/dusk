## Why

On a phone an open card leaves no room to read what the agent asks. Of 844 pixels the conversation gets 129 with four decisions and 117 for a sign-in; at 360 by 740 it gets 28. The product name, the workspace filter, the warning strip, two rows of card head, the decisions, the reply field and the tab bar stay around it. A phone turned on its side has the reply field outside the screen, in the middle of a sentence too. The four card actions are bare icons of 38 by 28 pixels, and a round arrow lies on the text. On an iPhone the keyboard covers the page instead of making it smaller.

## What Changes

- On a phone, upright or turned, an open card covers the whole screen. The top bar, the workspace filter, the warning strip and the tab bar wait behind it and are there again with the list.
- The card is as tall as the part of the screen that can be seen. The reply field stays above the keyboard, and the lines that stood right above it stay in view when the keyboard opens.
- The card's head is one row: back, the title on up to two lines, Done in words, and More. More opens a sheet from below with Snooze, Priority, the other cards of the thread, Open in T3 and Hide.
- The decisions, the bar of a message to a person and the suggestion to connect a tool stand in the conversation, after the question they belong to, at the size of a thumb. The foot of the screen keeps the reply field, the answers that are ready to send, and notices.
- While something waits below the screen, a label says what it is, such as "4 decisions", and a press goes there. The round arrow is for a card with nothing to answer below. The text fades out under both.
- A computer and a tablet keep their layout.

## Capabilities

### New Capabilities
- `phone-card`: how an open card is laid out on a phone.

### Modified Capabilities

## Impact

- `web/src/components/InboxView.tsx`, `web/src/components/inbox/CardDetail.tsx`, `web/src/components/decision/DecisionPanel.tsx`, `web/src/components/decision/DecisionRow.tsx`, `web/src/components/chat/JumpToLatest.tsx`, `web/src/App.tsx`.
- New: `web/src/hooks/usePhoneLayout.ts`, `web/src/hooks/useVisualViewport.ts`, `web/src/components/PhoneSheet.tsx`, `web/src/components/inbox/PhoneCardHead.tsx`.
- `scripts/e2e-smoke.mjs`, `DESIGN.md`.
