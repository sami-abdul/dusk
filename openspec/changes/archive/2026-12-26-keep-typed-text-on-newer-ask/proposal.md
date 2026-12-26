## Why

Text a person typed in an Inbox card is deleted when a newer ask or draft arrives on that card. Main clears it so a reply written for one ask never answers the next one, but deleting the text loses work: text typed with no question involved, text typed while the first request was in flight, and text on a card whose ask changed while it was closed or during a reload. A one-use carry mark kept the text in one case only.

## What Changes

- When a newer ask arrives on a card, the composer keeps its text in every case. Answers, files, lane and the unconfirmed record are still cleared, and kept text is never sent by itself.
- Kept text carries a mark, and while it does the composer shows one short line: "The ask changed. Check your text before you send it." The line goes when the person edits, sends or clears the text. Enter still sends only what the person sees.
- The mark replaces the carry mark that "Go back" set, which kept text across one change of ask only.
- An unconfirmed reply loses its record, and its guard against a second send, when its ask or question changes. Its text goes into an empty composer, or stays if it is already there, with a stronger line: "The ask changed, and your last reply may already have reached the agent. Check the thread before you send it." Newer text in the composer is left alone. Dusk reads nothing and removes nothing; the person decides.
- A reply confirmed sent after its ask moved leaves the open card's composer while the composer still holds exactly that text with its mark.
- The README and `CLAUDE.md` say the repository is called `dusk`. The service unit, settings folder and database keep `command-inbox`.

## Capabilities

### New Capabilities
- `keep-typed-text-on-newer-ask`: keep the composer's text across a newer ask and say that the ask changed.

### Modified Capabilities

## Impact

- `web/src/components/decision/logic.ts`, `web/src/components/decision/useDecisionDraft.ts`, `web/src/components/composer/useCardReply.ts`, `web/src/components/composer/PromptComposer.tsx`, `web/src/components/inbox/CardDetail.tsx`.
- `README.md`.
