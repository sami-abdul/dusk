## Why

Text a person typed in an Inbox card is deleted when a newer ask or draft arrives on that card. Main clears it so a reply written for one ask never answers the next one, but deleting the text loses work: text typed with no question involved, text typed while the first request was in flight, and text on a card whose ask changed while it was closed or during a reload. A one-use carry mark kept the text in one case only.

## What Changes

- When a newer ask arrives on a card, the composer keeps its text in every case. Answers, files, lane and the unconfirmed record are still cleared, and kept text is never sent by itself.
- Kept text carries a mark, and while it does the composer shows one short line: "The ask changed. Check your text before you send it." The line goes when the person edits, sends or clears the text. Enter still sends only what the person sees.
- The mark replaces the carry mark that "Go back" set, which kept text across one change of ask only.
- A reply the person kept with "Go back" whose ask changed while the card was closed, or during a reload, puts its text in an empty composer the next time the card opens, with the same line.
- The README names the repository `sami-abdul/dusk`. The service and folder names are unchanged.

## Capabilities

### New Capabilities
- `keep-typed-text-on-newer-ask`: keep the composer's text across a newer ask and say that the ask changed.

### Modified Capabilities

## Impact

- `web/src/components/decision/logic.ts`, `web/src/components/decision/useDecisionDraft.ts`, `web/src/components/composer/useCardReply.ts`, `web/src/components/composer/PromptComposer.tsx`, `web/src/components/inbox/CardDetail.tsx`.
- `README.md`.
