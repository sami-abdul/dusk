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
- **Kept replies.** An unconfirmed reply marked by "Go back" that is dropped because its ask is older, whether at the change of ask, at a card switch or at a page load, puts its note in the composer when the composer is empty, with the mark. It is not sent.

## Risks / Trade-offs

- Text kept across an ask can be sent to the newer ask unchanged. The line and the visible text are the guard, as HQ chose, instead of a block.
