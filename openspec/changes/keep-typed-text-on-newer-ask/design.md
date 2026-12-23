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

- **One mark.** A draft read for a newer ask keeps its note with `askChanged` set and drops rows, reopened items and the questions hash. Any edit of the note through the composer, sending, and clearing drop the mark. It replaces `carryNote`.
- **The line.** The composer shows "The ask changed. Check your text before you send it." while the mark is set and the note is not empty. It is a compact warning `Banner`, like the native question notice, and it does not block Send: the person sees the text and decides. The native question notice does not also show for marked text, since the newer ask already says the question changed.
- **Unconfirmed replies.** An unconfirmed reply dropped at a change of ask or question, a card switch or a page load is stored apart under `ci.keptReply.<cardId>`, since its request ID no longer guards it. When the card opens or its ask or question changes, the card reads the thread. If the first attempt landed, the same text is taken out of the composer so it cannot go twice. If not, a reply kept by "Go back" goes into an empty composer with the mark, and a reply whose text is still in the composer stays there. A failed read, newer text in the composer, or a card closed during the read leaves it stored for the next open. It is never sent by itself.
- **The send guard.** Text moved to a newer ask takes that ask's native question as its own, so a later change of question under the same ask still blocks the send, also after the card opens again.
- **Sent text.** A reply that goes through after the ask moved, or while its card was closed, is taken out of the composer and out of the stored draft, so it does not come back marked as kept text.

## Risks / Trade-offs

- Text kept across an ask can be sent to the newer ask unchanged. The line and the visible text are the guard, as HQ chose, instead of a block.
