## Context

The decision draft for a card is stored per card with the ask it was written against. On a newer ask the stored draft was thrown away whole, so the composer's text went with the answers. Since the draft question shipped, a one-use carry mark kept text that "Go back" put back, through one change of ask.

## Goals / Non-Goals

**Goals:**
- Never delete text the person typed because the ask changed.
- Make it plain that the text was written for an earlier ask, without blocking the send.

**Non-Goals:**
- Keeping answers, files or lane across an ask.
- Keeping text typed while a reply was in flight when that reply is confirmed under the same ask, which already works.

## Decisions

- **One mark, two values.** A draft read for a newer ask keeps its note and drops rows, reopened items and the questions hash. The note carries `askChanged`: `text` for typed text, `reply` for an unconfirmed reply. Any edit through the composer, sending, and clearing drop it. It replaces `carryNote`. Text added by a restored bubble, a secret answer or dictation keeps the mark.
- **Two lines.** `text` shows "The ask changed. Check your text before you send it." and `reply` shows "The ask changed, and your last reply may already have reached the agent. Check the thread before you send it." Both are compact warning banners above the composer and neither blocks Send.
- **Unconfirmed replies.** When an unconfirmed record is dropped because its ask or question changed, at a refresh, a card switch or a page load, its note goes into an empty composer or stays if the composer holds the same text, marked `reply`. Newer text wins and keeps its own mark. Nothing reads the thread and nothing removes the person's text on a guess, since the record's request ID can no longer tell whether the reply landed.
- **Sent text.** One case only: a reply confirmed sent after its ask moved, in the same open card, leaves the composer when the composer holds exactly that text, untrimmed, and still carries the mark. Any edit drops the mark, so nothing the person typed can match. Other open copies and the stored draft are left alone, and the queue already empties the composer when it takes a reply. A card closed while a send is in flight may show the sent text again on reopening, with the line if the ask moved; that is close to main and has no code of its own.
- **The send guard.** Text moved to a newer ask takes that ask's native question as its own, so a later change of question still blocks the send, also after the card opens again.

## Risks / Trade-offs

- Text kept across an ask can be sent to the newer ask unchanged, and an unconfirmed reply can be sent twice if the person does not check the thread. The lines and the visible text are the guard, as HQ chose, instead of a block or a guess.
