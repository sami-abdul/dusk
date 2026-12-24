## Context

A card is made from the last message of a thread that asks for something. `parseClosingBlock` and `plain-ask.ts` read it with rules, and `closing-card.ts` makes the card. Tidying asks the picked plan through `runStructuredLlm`, without tools, with a schema, after the person agreed. The change `answers-read-at-once` adds a way to ask a plan at once. This change uses that one and builds none of its own.

## Decisions

1. **The plan points, code writes.** The answer of the plan holds quotes of the message, numbers of links, and the names of kinds such as "yes". The label of a button, the words for the agent, the text to send and the address of a link come from code. Rejected: words of the plan on a button, because a text inside the message can make it write "Decline" on a button that says yes.
2. **The reading becomes the items of the card.** `items` are what was read, each with its part in `reading`, so stored answers, the list, the search and the alerts work as they are. The fingerprint stays the one of the rules, else each reading would make a new card. Rejected: a second list beside `items`, because every place that shows, counts or answers items would have to choose between two.
3. **A card with an answered item keeps its items.** A reading that comes after the first answer changes nothing on that card. Rejected: moving answers from one split of a message to another, because an answer could land on an item the person did not mean.
4. **The key holds all that was asked**: the thread, each message that went along, the version of the question, the plan and its model. Rejected: the hash of one text, because "Shall I go on?" means another thing in another thread, and a text that the agent has replaced would stay on the card.
5. **An answer goes by the reading that the server holds.** The page sends which answer it was and the `id` of the reading. Rejected: sending the words back from the page, because the extra press would then exist on the page only.
6. **A reading may add, and takes nothing away by itself.** T3's own requests, an ask whose default acts by itself, one with a time and one that goes outside stay in the list and keep their alert. Another one that the plan calls a report may leave the list as tidying does it, with the reason and Undo. Rejected: trusting "nothing waits" from the plan, because one such sentence in a quoted mail would hide an ask.
7. **An effect that either side sees counts.** The press asks once more when the plan or the rules say that an answer goes outside or is final, and when the plan is not sure. The rules look at the agent's own words, and at a default also when it is said to wait. A plain merge takes one press, as today: agents ask for one all day, and another merge takes it back.
8. **What does not hold is thrown away as a whole**, and kept as such, so the same question is not asked again. The card stays as the rules made it.
9. **An answer counts as soon as the program took it.** Claude Code checks what its model hands over, and takes up to a second more to end. Its stream shows both steps, so nobody waits for that second, and the program is asked to end. This holds for every question to Claude Code, and the programs of other plans are read at their end. Rejected: taking the answer before that check, because a caller can read a part of a wrong answer, and killing the program at once, because it may be about to keep a renewed sign-in.

## Risks

- A small model may be too slow for the few seconds in which the buttons wait. The card then shows what the rules know, and the reading serves for the next look.
- Titles and sentences are the plan's words. They are checked for numbers and addresses that the thread does not hold, for links, and for signs that hide or turn text. They can still be wrong in a plain way, so the whole message stays one press away.
